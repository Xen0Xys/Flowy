import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    ParseUUIDPipe,
    Patch,
    Post,
    UseGuards,
} from "@nestjs/common";
import {Throttle} from "@nestjs/throttler";
import {JwtAuthGuard} from "../../common/guards/jwt-auth.guard";
import {InstanceOwnerGuard} from "../../common/guards/instance-owner.guard";
import {ApiBearerAuth} from "@nestjs/swagger";
import {User} from "../../common/decorators/user.decorator";
import {UserEntity} from "../users/user/models/entities/user.entity";
import {AdminDeleteUserDto} from "./models/dto/admin-delete-user.dto";
import {AdminResetMfaDto} from "./models/dto/admin-reset-mfa.dto";
import {RegistrationEnabledDto} from "./models/dto/registration-enabled.dto";
import {McpEnabledDto} from "./models/dto/mcp-enabled.dto";
import {UpdateOwnerDto} from "./models/dto/update-owner.dto";
import {InstanceSettingsDto} from "./models/dto/instance-settings.dto";
import {AdminService} from "./admin.service";
import {AdminSetPasswordDto} from "./models/dto/set-password.dto";
import {FamilyEntity} from "../users/family/models/entities/family.entity";
import {FamilyService} from "../users/family/family.service";
import {UserService} from "../users/user/user.service";
import {AccountService} from "../accounting/account/account.service";
import {SsoConfigService} from "../auth/sso/sso-config.service";
import {SsoAdminProviderEntity} from "../auth/sso/models/entities/sso-admin-provider.entity";

@Controller("admin")
export class AdminController {
    constructor(
        private readonly adminService: AdminService,
        private readonly familyService: FamilyService,
        private readonly usersService: UserService,
        private readonly accountService: AccountService,
        private readonly ssoConfig: SsoConfigService,
    ) {}

    @Get("instance/settings")
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @ApiBearerAuth()
    async getInstanceSettings(): Promise<InstanceSettingsDto> {
        return this.adminService.getInstanceSettings();
    }

    @Patch("instance/registration_enabled")
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @ApiBearerAuth()
    async updateRegistrationEnabled(@User() user: UserEntity, @Body() body: RegistrationEnabledDto) {
        return this.adminService.updateRegistrationEnabled(body.registrationEnabled);
    }

    @Patch("instance/mcp_enabled")
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @ApiBearerAuth()
    async updateMcpEnabled(@Body() body: McpEnabledDto): Promise<void> {
        return this.adminService.updateMcpEnabled(body.mcpEnabled);
    }

    @Get("users")
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @ApiBearerAuth()
    async listUsers(): Promise<UserEntity[]> {
        return this.usersService.listUsers();
    }

    @Get("family/:family_id")
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @ApiBearerAuth()
    async getFamily(@Param("family_id", new ParseUUIDPipe({version: "7"})) familyId: string): Promise<FamilyEntity> {
        return this.familyService.getFamilyInfo(familyId);
    }

    @Delete("users/:id")
    @HttpCode(HttpStatus.NO_CONTENT)
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @Throttle({default: {limit: 5, ttl: 60_000}})
    @ApiBearerAuth()
    async deleteUser(
        @Param("id", new ParseUUIDPipe({version: "7"})) id: string,
        @User() user: UserEntity,
        @Body() body: AdminDeleteUserDto,
    ): Promise<void> {
        return this.adminService.deleteUser(id, user, body.currentPassword);
    }

    @Patch("instance/owner")
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @Throttle({default: {limit: 5, ttl: 60_000}})
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiBearerAuth()
    async updateInstanceOwner(@User() user: UserEntity, @Body() body: UpdateOwnerDto): Promise<void> {
        return this.adminService.updateInstanceOwner(user, body.ownerId, body.currentPassword);
    }

    @Patch("users/:id/password")
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @Throttle({default: {limit: 5, ttl: 60_000}})
    @ApiBearerAuth()
    async adminUpdateUserPassword(
        @User() user: UserEntity,
        @Param("id", new ParseUUIDPipe({version: "7"})) id: string,
        @Body() body: AdminSetPasswordDto,
    ) {
        return this.adminService.setUserPassword(user, id, body.password, body.currentPassword);
    }

    @Post("integrity/account")
    @HttpCode(HttpStatus.NO_CONTENT)
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @ApiBearerAuth()
    async runAccountIntegrityCheck(): Promise<void> {
        await this.accountService.checkIntegrity();
    }

    @Delete("users/:id/mfa")
    @HttpCode(HttpStatus.NO_CONTENT)
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @Throttle({default: {limit: 5, ttl: 60_000}})
    @ApiBearerAuth()
    async resetUserMfa(
        @Param("id", new ParseUUIDPipe({version: "7"})) id: string,
        @User() user: UserEntity,
        @Body() body: AdminResetMfaDto,
    ): Promise<void> {
        return this.adminService.resetUserMfa(user, id, body.currentPassword, {
            code: body.code,
            passkeyResponse: body.passkeyResponse,
        });
    }

    @Get("sso/providers")
    @UseGuards(JwtAuthGuard, InstanceOwnerGuard)
    @ApiBearerAuth()
    async listSsoProviders(): Promise<SsoAdminProviderEntity[]> {
        return this.ssoConfig.getEnabledProviders().map(
            (provider) =>
                new SsoAdminProviderEntity({
                    slug: provider.slug,
                    displayName: provider.displayName,
                    icon: provider.icon,
                    kind: provider.kind,
                    scopes: provider.scopes,
                    allowSignup: provider.allowSignup,
                    allowedEmailDomains: provider.allowedEmailDomains,
                    discoveryUrl: provider.discoveryUrl,
                    authorizationUrl: provider.authorizationUrl,
                    tokenUrl: provider.tokenUrl,
                    userinfoUrl: provider.userinfoUrl,
                    emailsUrl: provider.emailsUrl,
                    callbackUrl: this.ssoConfig.callbackUrl(provider.slug),
                }),
        );
    }
}
