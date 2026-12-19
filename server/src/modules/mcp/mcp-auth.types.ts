import type {McpLabelMode} from "../../../prisma/generated/enums";

export const MCP_SCOPE_READ = "flowy:read";
export const MCP_SCOPE_WRITE = "flowy:write";
export const MCP_SCOPES = [MCP_SCOPE_READ, MCP_SCOPE_WRITE] as const;

/** What the token verifier attaches to `AuthInfo.extra` for every MCP request. */
export interface McpAuthExtra {
    userId: string;
    actorLabel: string;
    grantId: string;
    clientName: string;
    labelMode: McpLabelMode;
    /** Write tools are served only when the token carries the write scope and the user allows writes. */
    canWrite: boolean;
    /** `null` when every accessible account is exposed. */
    accountIds: string[] | null;
}
