import {toast} from "vue-sonner";
import {useApi} from "~/composables/useApi";
import {i18nT} from "~/utils/i18n";

export type McpLabelMode = "FULL" | "MASKED" | "NONE";
export type McpAccountScope = "ALL" | "SELECTED";
export type OAuthClientKind = "DYNAMIC" | "METADATA_DOCUMENT";

export type McpSettings = {
    instanceEnabled: boolean;
    serverUrl: string;
    enabled: boolean;
    labelMode: McpLabelMode;
    writeEnabled: boolean;
    accountScope: McpAccountScope;
    accountIds: string[];
};

export type McpSettingsUpdate = Partial<
    Pick<McpSettings, "enabled" | "labelMode" | "writeEnabled" | "accountScope" | "accountIds">
>;

export type OAuthGrant = {
    id: string;
    clientId: string;
    clientName: string;
    clientUri: string | null;
    logoUri: string | null;
    clientKind: OAuthClientKind;
    scopes: string[];
    lastUsedAt: string | null;
    createdAt: string;
};

export type OAuthAuthorizationRequest = {
    id: string;
    clientId: string;
    clientName: string;
    clientUri: string | null;
    logoUri: string | null;
    clientKind: OAuthClientKind;
    redirectHost: string;
    scopes: string[];
    expiresAt: string;
    mcpEnabled: boolean;
    writeEnabled: boolean;
};

export const MCP_WRITE_SCOPE = "flowy:write";

/**
 * Host publishing the metadata of a client identified by a URL: the only thing Flowy checked about
 * it. Every client writes its own name, logo and site.
 */
export function verifiedClientHost(client: Pick<OAuthGrant, "clientId" | "clientKind">): string | null {
    if (client.clientKind !== "METADATA_DOCUMENT" || !URL.canParse(client.clientId)) return null;
    return new URL(client.clientId).host;
}

function extractErrorMessage(err: unknown, fallback: string): string {
    const data = (err as {data?: {message?: string}} | null)?.data;
    if (data?.message) return data.message;
    return fallback;
}

/** HTTP status of an `apiFetch` failure, if the server answered. */
export function errorStatus(err: unknown): number | undefined {
    const e = err as {statusCode?: number; status?: number; response?: {status?: number}} | null;
    return e?.statusCode ?? e?.status ?? e?.response?.status;
}

export function useMcp() {
    const {apiFetch} = useApi();

    async function getSettings(): Promise<McpSettings> {
        try {
            return await apiFetch<McpSettings>("/mcp/settings");
        } catch (err) {
            toast.error(extractErrorMessage(err, i18nT("mcp.errors.load")));
            throw err;
        }
    }

    async function updateSettings(payload: McpSettingsUpdate): Promise<McpSettings> {
        try {
            return await apiFetch<McpSettings>("/mcp/settings", {method: "PATCH", body: payload});
        } catch (err) {
            toast.error(extractErrorMessage(err, i18nT("mcp.errors.save")));
            throw err;
        }
    }

    async function listGrants(): Promise<OAuthGrant[]> {
        try {
            return await apiFetch<OAuthGrant[]>("/oauth/grants");
        } catch (err) {
            toast.error(extractErrorMessage(err, i18nT("mcp.errors.loadClients")));
            throw err;
        }
    }

    async function revokeGrant(id: string): Promise<void> {
        try {
            await apiFetch(`/oauth/grants/${encodeURIComponent(id)}`, {method: "DELETE"});
            toast.success(i18nT("mcp.clients.disconnected"));
        } catch (err) {
            toast.error(extractErrorMessage(err, i18nT("mcp.errors.disconnect")));
            throw err;
        }
    }

    /** Errors are rethrown untouched so the consent screen can render them by status. */
    async function getAuthorizationRequest(id: string): Promise<OAuthAuthorizationRequest> {
        return await apiFetch<OAuthAuthorizationRequest>(`/oauth/requests/${encodeURIComponent(id)}`);
    }

    async function decideAuthorizationRequest(id: string, approve: boolean): Promise<{redirectUrl: string}> {
        return await apiFetch<{redirectUrl: string}>(`/oauth/requests/${encodeURIComponent(id)}/decision`, {
            method: "POST",
            body: {approve},
        });
    }

    return {
        getSettings,
        updateSettings,
        listGrants,
        revokeGrant,
        getAuthorizationRequest,
        decideAuthorizationRequest,
    };
}
