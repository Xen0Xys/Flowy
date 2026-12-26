import {BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException} from "@nestjs/common";
import {InstanceSettingsEntity} from "./models/entities/instance-settings.entity";
import {AuditOperation, ConfigKey, UserRoles} from "../../../prisma/generated/enums";
import {LONG_TRANSACTION, PrismaService, TxClient} from "../helper/prisma.service";
import {McpConfigService} from "../helper/mcp-config.service";
import {AuditService} from "../audit/audit.service";
import {UserService} from "../users/user/user.service";
import {UserEntity} from "../users/user/models/entities/user.entity";
import {MfaService, SensitiveActionProof} from "../auth/mfa/mfa.service";

@Injectable()
export class AdminService {
    private readonly logger = new Logger(AdminService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly userService: UserService,
        private readonly mfaService: MfaService,
        private readonly mcpConfig: McpConfigService,
        private readonly audit: AuditService,
    ) {}

    async getInstanceSettings(): Promise<InstanceSettingsEntity> {
        const configs = await this.prisma.config.findMany();
        const map: Record<string, string> = {};
        configs.forEach((c) => (map[c.key] = c.value));
        return new InstanceSettingsEntity({
            registrationEnabled: map[ConfigKey.REGISTRATION_ENABLED] === "true",
            instanceOwner: map[ConfigKey.INSTANCE_OWNER],
            mcpEnabled: map[ConfigKey.MCP_ENABLED] === "true",
            mcpAvailable: this.mcpConfig.hasPublicUrls(),
            mcpServerUrl: this.mcpConfig.resource(),
        });
    }

    async updateRegistrationEnabled(value: boolean): Promise<void> {
        await this.prisma.$transaction((tx) =>
            this.setConfig(tx, ConfigKey.REGISTRATION_ENABLED, String(value), "admin.registration_enabled"),
        );
    }

    async updateMcpEnabled(value: boolean): Promise<void> {
        if (value && !this.mcpConfig.hasPublicUrls()) {
            throw new BadRequestException("BACKEND_URL and FRONTEND_URL must be set before enabling MCP");
        }
        await this.prisma.$transaction(async (tx) => {
            await this.setConfig(tx, ConfigKey.MCP_ENABLED, String(value), "admin.mcp_enabled");
            if (!value) await tx.oAuthGrants.deleteMany({});
        });
    }

    private async setConfig(tx: TxClient, key: ConfigKey, value: string, action: string): Promise<void> {
        const before = await tx.config.findUnique({where: {key}});
        const after = await tx.config.upsert({where: {key}, create: {key, value}, update: {value}});
        await this.audit.record(tx, {
            operation: AuditOperation.UPDATE,
            action,
            entityType: "config",
            entityId: key,
            before: before ?? undefined,
            after,
        });
    }

    async deleteUser(id: string, currentUser: UserEntity, currentPassword: string) {
        if (id === currentUser.id) throw new UnauthorizedException("Cannot delete yourself");

        await this.userService.verifyPassword(currentUser, currentPassword);

        const user = await this.prisma.users.findUnique({where: {id}});
        if (!user) throw new NotFoundException("User not found");

        await this.prisma.$transaction(async (tx) => {
            if (user.family_id && user.family_role === UserRoles.ADMIN) {
                const remainingMembers = await tx.users.findMany({
                    where: {
                        family_id: user.family_id,
                        id: {not: user.id},
                    },
                    select: {id: true},
                    orderBy: {created_at: "asc"},
                });

                if (remainingMembers.length === 0) {
                    await tx.familyInvites.deleteMany({
                        where: {family_id: user.family_id},
                    });
                    await tx.users.updateMany({
                        where: {family_id: user.family_id},
                        data: {family_id: null, family_role: null},
                    });
                    const family = await tx.family.delete({where: {id: user.family_id}});
                    await this.audit.record(tx, {
                        operation: AuditOperation.DELETE,
                        action: "family.delete",
                        entityType: "families",
                        entityId: family.id,
                        accountOwnerId: user.id,
                        before: family,
                        metadata: {members: [{id: user.id}]},
                    });
                } else {
                    const successorId = remainingMembers[0].id;
                    await tx.users.update({
                        where: {id: successorId},
                        data: {family_role: UserRoles.ADMIN},
                    });
                    await this.audit.record(tx, {
                        operation: AuditOperation.UPDATE,
                        action: "family.promote_admin",
                        entityType: "users",
                        entityId: successorId,
                        accountOwnerId: successorId,
                        before: {id: successorId, family_role: UserRoles.USER},
                        after: {id: successorId, family_role: UserRoles.ADMIN},
                    });
                }
            }

            await this.audit.recordSharesLost(tx, user.id);
            await tx.users.delete({where: {id: user.id}});
            await this.audit.record(tx, {
                operation: AuditOperation.DELETE,
                action: "admin.delete_user",
                entityType: "users",
                entityId: user.id,
            });
            await this.audit.anonymizeUser(tx, user);
        }, LONG_TRANSACTION);
        this.logger.log(`actor=${currentUser.id} action=admin.deleteUser target=${id}`);
    }

    async updateInstanceOwner(currentUser: UserEntity, newOwnerId: string, currentPassword: string): Promise<void> {
        await this.userService.verifyPassword(currentUser, currentPassword);

        const user = await this.prisma.users.findUnique({
            where: {id: newOwnerId},
        });
        if (!user) throw new NotFoundException("User not found");
        await this.prisma.$transaction((tx) =>
            this.setConfig(tx, ConfigKey.INSTANCE_OWNER, newOwnerId, "admin.instance_owner"),
        );
        this.logger.log(`actor=${currentUser.id} action=admin.updateInstanceOwner target=${newOwnerId}`);
    }

    async setUserPassword(
        currentUser: UserEntity,
        targetUserId: string,
        newPassword: string,
        currentPassword: string,
    ): Promise<void> {
        await this.userService.verifyPassword(currentUser, currentPassword);
        await this.userService.updatePassword(targetUserId, newPassword);
        await this.audit.event("admin.set_password", {entityType: "users", entityId: targetUserId});
        this.logger.log(`actor=${currentUser.id} action=admin.setUserPassword target=${targetUserId}`);
    }

    async resetUserMfa(
        currentUser: UserEntity,
        targetUserId: string,
        currentPassword: string,
        proof: SensitiveActionProof,
    ): Promise<void> {
        // Q4: an admin must not reset their own MFA via the admin endpoint;
        // the self-service /auth/mfa flow (with proof) is the only path.
        if (targetUserId === currentUser.id) {
            throw new UnauthorizedException("Use /auth/mfa endpoints for your own MFA");
        }

        await this.userService.verifyPassword(currentUser, currentPassword);

        // If the admin itself has MFA enabled, require a fresh factor proof so
        // password-only compromise of the admin cannot silently strip other
        // users' MFA.
        if (await this.mfaService.hasMfaEnabled(currentUser.id)) {
            await this.mfaService.verifyAnyFactor(currentUser.id, proof);
        }

        const target = await this.prisma.users.findUnique({where: {id: targetUserId}});
        if (!target) throw new NotFoundException("User not found");
        await this.mfaService.resetForUser(targetUserId);
        await this.audit.event("admin.reset_mfa", {
            entityType: "users",
            entityId: targetUserId,
            accountOwnerId: targetUserId,
        });
        this.logger.log(`actor=${currentUser.id} action=admin.resetUserMfa target=${targetUserId}`);
    }
}
