import {BadRequestException, Injectable} from "@nestjs/common";
import {AuditOperation, McpAccountScope, McpLabelMode} from "../../../prisma/generated/enums";
import {AccountAccessService} from "../accounting/account/account-access.service";
import {AuditService, withoutRelations} from "../audit/audit.service";
import {McpConfigService} from "../helper/mcp-config.service";
import {PrismaService, TxClient} from "../helper/prisma.service";
import {UserEntity} from "../users/user/models/entities/user.entity";
import {UpdateMcpSettingsDto} from "./models/dto/update-mcp-settings.dto";
import {McpSettingsEntity} from "./models/entities/mcp-settings.entity";

@Injectable()
export class McpSettingsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly mcpConfig: McpConfigService,
        private readonly accountAccess: AccountAccessService,
        private readonly audit: AuditService,
    ) {}

    async get(user: UserEntity): Promise<McpSettingsEntity> {
        const settings = await this.load(user.id);
        // A selected account stays in the selection when its share ends; `update` would refuse it.
        const accessible = new Set(await this.accountAccess.getAccessibleAccountIds(user, "read"));
        return new McpSettingsEntity({
            instanceEnabled: await this.mcpConfig.isEnabled(),
            serverUrl: this.mcpConfig.resource(),
            enabled: settings.mcp_enabled,
            labelMode: settings.mcp_label_mode,
            writeEnabled: settings.mcp_write_enabled,
            accountScope: settings.mcp_account_scope,
            accountIds: settings.mcp_accounts.map((entry) => entry.account_id).filter((id) => accessible.has(id)),
        });
    }

    async update(user: UserEntity, dto: UpdateMcpSettingsDto): Promise<McpSettingsEntity> {
        if (dto.enabled && !(await this.mcpConfig.isEnabled())) {
            throw new BadRequestException("MCP is disabled on this instance");
        }
        let accountIds: string[] | undefined;
        if (dto.accountIds) {
            accountIds = [...new Set(dto.accountIds)];
            const accessible = new Set(await this.accountAccess.getAccessibleAccountIds(user, "read"));
            if (accountIds.some((id) => !accessible.has(id))) {
                throw new BadRequestException("Unknown account");
            }
        }

        await this.prisma.$transaction(async (tx) => {
            const before = await this.load(user.id, tx);
            await tx.userSettings.upsert({
                where: {user_id: user.id},
                create: {
                    user_id: user.id,
                    mcp_enabled: dto.enabled,
                    mcp_label_mode: dto.labelMode,
                    mcp_write_enabled: dto.writeEnabled,
                    mcp_account_scope: dto.accountScope,
                },
                update: {
                    mcp_enabled: dto.enabled,
                    mcp_label_mode: dto.labelMode,
                    mcp_write_enabled: dto.writeEnabled,
                    mcp_account_scope: dto.accountScope,
                },
            });
            if (accountIds) {
                await tx.userMcpAccounts.deleteMany({where: {user_id: user.id}});
                await tx.userMcpAccounts.createMany({
                    data: accountIds.map((accountId) => ({user_id: user.id, account_id: accountId})),
                });
            }
            // Turning MCP off disconnects every client: turning it back on must not revive them.
            if (dto.enabled === false) await tx.oAuthGrants.deleteMany({where: {user_id: user.id}});
            const after = await this.load(user.id, tx);
            await this.audit.record(tx, {
                operation: AuditOperation.UPDATE,
                action: "mcp.settings",
                entityType: "user_settings",
                entityId: user.id,
                accountOwnerId: user.id,
                before: {
                    ...withoutRelations(before, "mcp_accounts"),
                    account_ids: before.mcp_accounts.map((a) => a.account_id),
                },
                after: {
                    ...withoutRelations(after, "mcp_accounts"),
                    account_ids: after.mcp_accounts.map((a) => a.account_id),
                },
            });
        });
        return this.get(user);
    }

    /** The stored settings, or the defaults of the schema for a user who never changed them. */
    private async load(userId: string, tx?: TxClient) {
        const settings = await this.prisma.withTx(tx).userSettings.findUnique({
            where: {user_id: userId},
            include: {mcp_accounts: {select: {account_id: true}}},
        });
        return (
            settings ?? {
                user_id: userId,
                mcp_enabled: false,
                mcp_label_mode: McpLabelMode.MASKED,
                mcp_write_enabled: false,
                mcp_account_scope: McpAccountScope.ALL,
                mcp_accounts: [] as {account_id: string}[],
            }
        );
    }
}
