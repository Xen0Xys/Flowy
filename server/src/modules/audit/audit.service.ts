import {Injectable, Logger} from "@nestjs/common";
import {Cron, CronExpression} from "@nestjs/schedule";
import crypto from "crypto";
import {Prisma, Users} from "../../../prisma/generated/client";
import {AuditOperation, AuditSource} from "../../../prisma/generated/enums";
import {actorLabel, RequestContext} from "../../common/context/request-context";
import {PrismaService, TxClient} from "../helper/prisma.service";

export interface AuditEntry {
    operation: AuditOperation;
    /** `<domain>.<verb>`, e.g. `transaction.update`. */
    action: string;
    /** Table name of the row, so `before`/`after` can be written back by hand. */
    entityType?: string;
    entityId?: string;
    accountId?: string | null;
    accountOwnerId?: string | null;
    before?: unknown;
    after?: unknown;
    metadata?: Record<string, unknown>;
    /** Overrides the request actor, for routes that authenticate the user themselves (login). */
    actorUserId?: string;
    actorLabel?: string;
}

/** Copy of a row loaded with `include`, without the related records, so it maps to its table. */
export function withoutRelations(row: object, ...relations: string[]): Record<string, unknown> {
    const copy: Record<string, unknown> = {...row};
    for (const relation of relations) delete copy[relation];
    return copy;
}

/** User row without its secrets (password hash, token id). */
export function userSnapshot(user: {
    id: string;
    username: string;
    email: string;
    family_id: string | null;
    family_role: string | null;
    mfa_enabled?: boolean;
}): Record<string, unknown> {
    return {
        id: user.id,
        username: user.username,
        email: user.email,
        family_id: user.family_id,
        family_role: user.family_role,
        mfa_enabled: user.mfa_enabled,
    };
}

/** Entry for a new user, who is not signed in yet and so is named as the actor explicitly. */
export function registrationAudit(user: Users, metadata?: Record<string, unknown>): AuditEntry {
    return {
        operation: AuditOperation.CREATE,
        action: "auth.register",
        entityType: "users",
        entityId: user.id,
        accountOwnerId: user.id,
        actorUserId: user.id,
        actorLabel: actorLabel(user),
        after: userSnapshot(user),
        metadata,
    };
}

/** Accounts to journal a transfer link under: one per owner, so each of them sees it once. */
export function onePerOwner<T extends {user_id: string}>(accounts: T[]): T[] {
    return accounts.filter((account, index) => accounts.findIndex((a) => a.user_id === account.user_id) === index);
}

/** Entry for a balance moved by `delta` through `{increment}`, from the row the update returned. */
export function balanceAudit(after: {id: string; user_id: string; balance: number}, delta: number): AuditEntry {
    return {
        operation: AuditOperation.UPDATE,
        action: "account.balance",
        entityType: "accounts",
        entityId: after.id,
        accountId: after.id,
        accountOwnerId: after.user_id,
        before: {...after, balance: Math.round((after.balance - delta) * 100) / 100},
        after,
    };
}

/** Retention of MCP reads, shorter than the one of changes. */
export const AUDIT_READ_RETENTION_DAYS = 183;
export const AUDIT_RETENTION_DAYS = 365;

/** Plain JSON copy of a Prisma row: dates as ISO strings, bigints as strings, bytes dropped. */
export function toAuditJson(value: unknown): Prisma.InputJsonValue | undefined {
    if (value === undefined || value === null) return undefined;
    return JSON.parse(
        JSON.stringify(value, (_key, raw) => {
            if (typeof raw === "bigint") return raw.toString();
            if (raw instanceof Uint8Array) return undefined;
            if (raw && typeof raw === "object" && raw.type === "Buffer" && Array.isArray(raw.data)) return undefined;
            return raw;
        }),
    ) as Prisma.InputJsonValue;
}

@Injectable()
export class AuditService {
    private readonly logger = new Logger(AuditService.name);

    constructor(private readonly prisma: PrismaService) {}

    /**
     * Appends entries attributed to the current request context. Pass the transaction client of the
     * change so the entry is committed (or rolled back) with it.
     */
    async record(tx: TxClient | undefined, entries: AuditEntry | AuditEntry[]): Promise<void> {
        const list = Array.isArray(entries) ? entries : [entries];
        if (list.length === 0) return;
        const context = RequestContext.current();
        const correlationId = context?.correlationId ?? crypto.randomUUID();
        await this.prisma.withTx(tx).auditLogs.createMany({
            data: list.map((entry) => ({
                correlation_id: correlationId,
                source: context?.source ?? AuditSource.SYSTEM,
                operation: entry.operation,
                action: entry.action,
                actor_user_id: entry.actorUserId ?? context?.actorUserId ?? null,
                actor_label: entry.actorLabel ?? context?.actorLabel ?? null,
                oauth_client_id: context?.oauthClientId ?? null,
                oauth_client_name: context?.oauthClientName ?? null,
                entity_type: entry.entityType ?? null,
                entity_id: entry.entityId ?? null,
                account_id: entry.accountId ?? null,
                account_owner_id: entry.accountOwnerId ?? null,
                before: toAuditJson(entry.before),
                after: toAuditJson(entry.after),
                metadata: toAuditJson(entry.metadata),
                ip: context?.ip?.slice(0, 64) ?? null,
                user_agent: context?.userAgent ?? null,
            })),
        });
    }

    /** Security and membership events: what happened, without a row to restore. */
    async event(action: string, fields: Omit<AuditEntry, "operation" | "action"> = {}, tx?: TxClient): Promise<void> {
        await this.record(tx, {operation: AuditOperation.EVENT, action, ...fields});
    }

    /** Journals the shares a user loses with their account, for the owners. Call it before the delete. */
    async recordSharesLost(tx: TxClient, userId: string): Promise<void> {
        const shares = await tx.accountShares.findMany({
            where: {shared_with_id: userId},
            include: {account: {select: {user_id: true}}},
        });
        await this.record(
            tx,
            shares.map(({account, ...share}) => ({
                operation: AuditOperation.DELETE,
                action: "share.revoke_user_deleted",
                entityType: "account_shares",
                entityId: share.id,
                accountId: share.account_id,
                accountOwnerId: account.user_id,
                before: share,
            })),
        );
    }

    /**
     * Strips from the journal what identifies a user being deleted: name, addresses (past ones
     * included), IP and browser. Ids stay, so the entries of other people remain readable.
     */
    async anonymizeUser(tx: TxClient, user: {id: string; email: string}): Promise<void> {
        const own = {entity_type: "users", entity_id: user.id};
        const profiles = await tx.auditLogs.findMany({where: own, select: {before: true, after: true}});
        const emails = new Set([user.email]);
        for (const snapshot of profiles.flatMap((entry) => [entry.before, entry.after])) {
            const email = (snapshot as {email?: unknown} | null)?.email;
            if (typeof email === "string") emails.add(email);
        }

        await tx.auditLogs.updateMany({
            where: {OR: [{actor_user_id: user.id}, {...own, actor_user_id: null}]},
            data: {actor_label: null, ip: null, user_agent: null},
        });
        await tx.auditLogs.updateMany({
            where: own,
            data: {before: Prisma.DbNull, after: Prisma.DbNull, metadata: Prisma.DbNull},
        });
        await tx.auditLogs.updateMany({
            where: {
                operation: AuditOperation.EVENT,
                action: {in: ["family.invite", "family.invite_delete"]},
                OR: [...emails].map((email) => ({metadata: {path: ["email"], equals: email}})),
            },
            data: {metadata: Prisma.DbNull},
        });

        const families = await tx.auditLogs.findMany({
            where: {
                operation: AuditOperation.DELETE,
                action: "family.delete",
                metadata: {path: ["members"], array_contains: [{id: user.id}]},
            },
            select: {id: true, metadata: true},
        });
        for (const entry of families) {
            const metadata = entry.metadata as {members: {id: string}[]};
            const members = metadata.members.map((member) => (member.id === user.id ? {id: user.id} : member));
            // oxlint-disable-next-line no-await-in-loop
            await tx.auditLogs.update({where: {id: entry.id}, data: {metadata: {...metadata, members}}});
        }
    }

    @Cron(CronExpression.EVERY_DAY_AT_3AM)
    async purgeExpired(now: Date = new Date()): Promise<{reads: number; changes: number}> {
        const day = 24 * 60 * 60 * 1000;
        const reads = await this.prisma.auditLogs.deleteMany({
            where: {
                operation: AuditOperation.READ,
                created_at: {lt: new Date(now.getTime() - AUDIT_READ_RETENTION_DAYS * day)},
            },
        });
        const changes = await this.prisma.auditLogs.deleteMany({
            where: {
                operation: {not: AuditOperation.READ},
                created_at: {lt: new Date(now.getTime() - AUDIT_RETENTION_DAYS * day)},
            },
        });
        if (reads.count + changes.count > 0) {
            this.logger.log(`Purged audit entries reads=${reads.count} changes=${changes.count}`);
        }
        return {reads: reads.count, changes: changes.count};
    }
}
