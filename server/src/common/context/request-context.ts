import {AsyncLocalStorage} from "node:async_hooks";
import crypto from "crypto";
import {AuditSource} from "../../../prisma/generated/enums";

export interface RequestContextStore {
    /** Groups every audit entry written while serving one request, MCP call or job run. */
    correlationId: string;
    source: AuditSource;
    actorUserId?: string;
    actorLabel?: string;
    oauthClientId?: string;
    oauthClientName?: string;
    ip?: string;
    userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestContextStore>();

export const RequestContext = {
    run<T>(store: Partial<RequestContextStore> & Pick<RequestContextStore, "source">, fn: () => T): T {
        return storage.run({correlationId: crypto.randomUUID(), ...store}, fn);
    },

    current(): RequestContextStore | undefined {
        return storage.getStore();
    },
};

export function actorLabel(user: {username: string; email: string}): string {
    return `${user.username} <${user.email}>`.slice(0, 320);
}
