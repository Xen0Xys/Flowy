import {
    Body,
    Controller,
    Delete,
    Get,
    Header,
    HttpCode,
    HttpStatus,
    Param,
    ParseUUIDPipe,
    Post,
    Query,
    Res,
    UseGuards,
} from "@nestjs/common";
import {ApiBearerAuth} from "@nestjs/swagger";
import {Throttle} from "@nestjs/throttler";
import type {FastifyReply} from "fastify";
import {JwtAuthGuard} from "../../../common/guards/jwt-auth.guard";
import {User} from "../../../common/decorators/user.decorator";
import {UserEntity} from "../../users/user/models/entities/user.entity";
import {McpConfigService} from "../../helper/mcp-config.service";
import {OAuthService, TokenResponse} from "./oauth.service";
import {OAuthClientService, RegisteredClient} from "./oauth-client.service";
import {OAuthException} from "./oauth.errors";
import {OAuthDecisionDto} from "./models/dto/oauth-decision.dto";
import {OAuthAuthorizationRequestEntity} from "./models/entities/oauth-authorization-request.entity";
import {OAuthGrantEntity} from "./models/entities/oauth-grant.entity";

/** The protocol endpoints take raw parameters: their errors must follow RFC 6749, not the validation pipe. */
@Controller("oauth")
export class OAuthController {
    constructor(
        private readonly oauthService: OAuthService,
        private readonly clientService: OAuthClientService,
        private readonly mcpConfig: McpConfigService,
    ) {}

    @Get("authorize")
    @Throttle({default: {limit: 30, ttl: 60_000}})
    async authorize(@Query() query: Record<string, unknown>, @Res() reply: FastifyReply): Promise<void> {
        reply.redirect(await this.oauthService.authorize(query), HttpStatus.FOUND);
    }

    @Post("token")
    @HttpCode(HttpStatus.OK)
    @Header("Cache-Control", "no-store")
    @Header("Pragma", "no-cache")
    @Throttle({default: {limit: 30, ttl: 60_000}})
    async token(@Body() body: Record<string, unknown>): Promise<TokenResponse> {
        return this.oauthService.token(body ?? {});
    }

    @Post("register")
    @HttpCode(HttpStatus.CREATED)
    @Header("Cache-Control", "no-store")
    @Throttle({default: {limit: 10, ttl: 60_000}})
    async register(@Body() body: Record<string, unknown>): Promise<RegisteredClient> {
        if (!(await this.mcpConfig.isEnabled())) {
            throw new OAuthException("access_denied", "MCP is disabled on this instance", HttpStatus.FORBIDDEN);
        }
        return this.clientService.register(body);
    }

    @Post("revoke")
    @HttpCode(HttpStatus.OK)
    @Throttle({default: {limit: 30, ttl: 60_000}})
    async revoke(@Body() body: Record<string, unknown>): Promise<void> {
        await this.oauthService.revoke(body ?? {});
    }

    @Get("requests/:id")
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    async getRequest(@User() user: UserEntity, @Param("id") id: string): Promise<OAuthAuthorizationRequestEntity> {
        return this.oauthService.getRequest(user, id);
    }

    @Post("requests/:id/decision")
    @UseGuards(JwtAuthGuard)
    @HttpCode(HttpStatus.OK)
    @ApiBearerAuth()
    async decide(
        @User() user: UserEntity,
        @Param("id") id: string,
        @Body() body: OAuthDecisionDto,
    ): Promise<{redirectUrl: string}> {
        return this.oauthService.decide(user, id, body.approve);
    }

    @Get("grants")
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    async listGrants(@User() user: UserEntity): Promise<OAuthGrantEntity[]> {
        return this.oauthService.listGrants(user);
    }

    @Delete("grants/:id")
    @UseGuards(JwtAuthGuard)
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiBearerAuth()
    async revokeGrant(
        @User() user: UserEntity,
        @Param("id", new ParseUUIDPipe({version: "7"})) id: string,
    ): Promise<void> {
        await this.oauthService.revokeGrant(user, id);
    }
}
