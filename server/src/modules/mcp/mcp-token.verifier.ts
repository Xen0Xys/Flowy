import {Injectable} from "@nestjs/common";
import type {McpTokenVerifier} from "@nestjs/mcp";
import type {AuthInfo} from "@modelcontextprotocol/server";
import {McpAccountScope} from "../../../prisma/generated/enums";
import {actorLabel} from "../../common/context/request-context";
import {McpConfigService} from "../helper/mcp-config.service";
import {PrismaService} from "../helper/prisma.service";
import {OAuthService} from "../auth/oauth/oauth.service";
import {MCP_SCOPE_WRITE, McpAuthExtra} from "./mcp-auth.types";

/** Accepts the access tokens Flowy issued, while MCP stays enabled for the instance and the user. */
@Injectable()
export class FlowyTokenVerifier implements McpTokenVerifier {
    constructor(
        private readonly oauth: OAuthService,
        private readonly prisma: PrismaService,
        private readonly mcpConfig: McpConfigService,
    ) {}

    async verifyAccessToken(token: string): Promise<AuthInfo | null> {
        if (!(await this.mcpConfig.isEnabled())) return null;
        const row = await this.oauth.findActiveAccessToken(token);
        if (!row) return null;
        const user = row.grant.user;
        const settings = await this.prisma.userSettings.findUnique({
            where: {user_id: user.id},
            include: {mcp_accounts: {select: {account_id: true}}},
        });
        if (!settings?.mcp_enabled) return null;

        const extra: McpAuthExtra = {
            userId: user.id,
            actorLabel: actorLabel(user),
            grantId: row.grant_id,
            clientName: row.grant.client.name,
            labelMode: settings.mcp_label_mode,
            canWrite: settings.mcp_write_enabled && row.scopes.includes(MCP_SCOPE_WRITE),
            accountIds:
                settings.mcp_account_scope === McpAccountScope.SELECTED
                    ? settings.mcp_accounts.map((entry) => entry.account_id)
                    : null,
        };
        return {
            token,
            clientId: row.grant.client.client_id,
            scopes: row.scopes,
            expiresAt: Math.floor(row.access_expires_at.getTime() / 1000),
            resource: new URL(row.resource),
            extra: extra as unknown as Record<string, unknown>,
        };
    }
}
