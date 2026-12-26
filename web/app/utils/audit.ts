export type AuditSource = "WEB" | "MCP" | "SYSTEM";
export type AuditOperation = "CREATE" | "UPDATE" | "DELETE" | "READ" | "EVENT";

export const AUDIT_SOURCES: AuditSource[] = ["WEB", "MCP", "SYSTEM"];
export const AUDIT_OPERATIONS: AuditOperation[] = ["CREATE", "UPDATE", "DELETE", "READ", "EVENT"];

export type AuditLog = {
    id: string;
    createdAt: string;
    correlationId: string;
    source: AuditSource;
    operation: AuditOperation;
    action: string;
    actorUserId: string | null;
    actorLabel: string | null;
    oauthClientName: string | null;
    entityType: string | null;
    entityId: string | null;
    accountId: string | null;
    accountName: string | null;
    before: unknown;
    after: unknown;
    metadata: unknown;
    ip?: string | null;
    userAgent?: string | null;
};

export type AuditLogPage = {
    items: AuditLog[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
};

export type AuditChange = {
    key: string;
    before: unknown;
    after: unknown;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Top-level keys whose value differs between two snapshots; empty when either side is not an object. */
export function diffAuditValues(before: unknown, after: unknown): AuditChange[] {
    if (!isPlainObject(before) || !isPlainObject(after)) return [];
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    const changes: AuditChange[] = [];
    for (const key of keys) {
        if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
            changes.push({key, before: before[key], after: after[key]});
        }
    }
    return changes;
}

export function formatAuditValue(value: unknown): string {
    if (value === undefined) return "-";
    if (typeof value === "string") return value;
    return JSON.stringify(value, null, 2);
}

export function hasAuditPayload(value: unknown): boolean {
    if (value === null || value === undefined) return false;
    if (isPlainObject(value)) return Object.keys(value).length > 0;
    return true;
}
