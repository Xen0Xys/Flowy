import {Type} from "class-transformer";
import {AuditOperation, AuditSource} from "../../../../../prisma/generated/enums";

export class AuditLogEntity {
    id!: string;
    createdAt!: Date;
    correlationId!: string;
    source!: AuditSource;
    operation!: AuditOperation;
    action!: string;
    actorUserId!: string | null;
    actorLabel!: string | null;
    oauthClientName!: string | null;
    entityType!: string | null;
    entityId!: string | null;
    accountId!: string | null;
    accountName!: string | null;
    before!: unknown;
    after!: unknown;
    metadata!: unknown;
    /** Instance owner view only. */
    ip?: string | null;
    userAgent?: string | null;

    constructor(partial: Partial<AuditLogEntity>) {
        Object.assign(this, partial);
    }
}

export class AuditLogPageEntity {
    @Type(() => AuditLogEntity)
    items!: AuditLogEntity[];
    total!: number;
    page!: number;
    pageSize!: number;
    totalPages!: number;

    constructor(partial: Partial<AuditLogPageEntity>) {
        Object.assign(this, partial);
    }
}
