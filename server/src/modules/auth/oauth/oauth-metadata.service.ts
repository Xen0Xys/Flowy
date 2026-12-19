import {Injectable, OnModuleInit} from "@nestjs/common";
import {HttpAdapterHost} from "@nestjs/core";
import {McpConfigService} from "../../helper/mcp-config.service";
import {MCP_SCOPES} from "../../mcp/mcp-auth.types";

const WELL_KNOWN = "/.well-known/oauth-authorization-server";

/**
 * Serves the authorization server metadata (RFC 8414). Clients derive its URL from the issuer by
 * inserting the well-known segment before the issuer path, which lands outside the global prefix:
 * the routes are registered on the HTTP adapter, at the origin's root, like the protected resource
 * metadata of `@nestjs/mcp`. The prefixed copy serves proxies that only forward the API path.
 */
@Injectable()
export class OAuthMetadataService implements OnModuleInit {
    constructor(
        private readonly adapterHost: HttpAdapterHost,
        private readonly mcpConfig: McpConfigService,
    ) {}

    onModuleInit(): void {
        const adapter = this.adapterHost.httpAdapter;
        if (!adapter) return;
        const issuerPath = new URL(this.mcpConfig.issuer()).pathname.replace(/\/+$/, "");
        const paths = new Set([WELL_KNOWN, `${WELL_KNOWN}${issuerPath}`, `${issuerPath}${WELL_KNOWN}`]);
        for (const path of paths) {
            adapter.get(path, async (_request: unknown, response: unknown) => {
                adapter.setHeader(response, "Access-Control-Allow-Origin", "*");
                if (!(await this.mcpConfig.isEnabled())) {
                    adapter.reply(response, {error: "not_found", error_description: "MCP is disabled"}, 404);
                    return;
                }
                adapter.setHeader(response, "Cache-Control", "public, max-age=3600");
                adapter.reply(response, this.metadata(), 200);
            });
        }
    }

    metadata(): Record<string, unknown> {
        const issuer = this.mcpConfig.issuer();
        return {
            issuer,
            authorization_endpoint: `${issuer}/oauth/authorize`,
            token_endpoint: `${issuer}/oauth/token`,
            registration_endpoint: `${issuer}/oauth/register`,
            revocation_endpoint: `${issuer}/oauth/revoke`,
            scopes_supported: [...MCP_SCOPES],
            response_types_supported: ["code"],
            response_modes_supported: ["query"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
            revocation_endpoint_auth_methods_supported: ["none"],
            client_id_metadata_document_supported: true,
            authorization_response_iss_parameter_supported: true,
        };
    }
}
