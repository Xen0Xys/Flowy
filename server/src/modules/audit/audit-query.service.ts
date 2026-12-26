import {Injectable} from "@nestjs/common";
import {AuditLogs, Prisma} from "../../../prisma/generated/client";
import {PrismaService} from "../helper/prisma.service";
import {UserEntity} from "../users/user/models/entities/user.entity";
import {AdminListAuditLogsDto, ListAuditLogsDto} from "./models/dto/list-audit-logs.dto";
import {AuditLogEntity, AuditLogPageEntity} from "./models/entities/audit-log.entity";

/** `account.delete` keeps the whole history of the account, megabytes at times: list how many rows it holds. */
function listedMetadata(row: AuditLogs): unknown {
    if (row.action !== "account.delete" || !row.metadata) return row.metadata;
    return Object.fromEntries(
        Object.entries(row.metadata).map(([key, value]) => [key, Array.isArray(value) ? value.length : value]),
    );
}

@Injectable()
export class AuditQueryService {
    constructor(private readonly prisma: PrismaService) {}

    /**
     * What a user may read: their own actions, and every action on the accounts they own or can
     * currently see through a share (including what other members did on them). Who else an account
     * is shared with stays between its owner and them, as in `AccountShareService.listShares`.
     */
    async listForUser(user: UserEntity, filters: ListAuditLogsDto): Promise<AuditLogPageEntity> {
        const shared = await this.prisma.accountShares.findMany({
            where: {shared_with_id: user.id},
            select: {account_id: true},
        });
        const scope: Prisma.AuditLogsWhereInput = {
            OR: [
                {actor_user_id: user.id},
                {account_owner_id: user.id},
                ...(shared.length > 0
                    ? [
                          {
                              account_id: {in: shared.map((s) => s.account_id)},
                              NOT: {action: {startsWith: "share."}},
                          },
                      ]
                    : []),
            ],
        };
        // Their own past actions stay listed once a share ends, without the current name of the account.
        const nameable = {OR: [{user_id: user.id}, {id: {in: shared.map((s) => s.account_id)}}]};
        return this.page({AND: [scope, this.filterWhere(filters)]}, filters, false, nameable);
    }

    async listAll(filters: AdminListAuditLogsDto): Promise<AuditLogPageEntity> {
        const where: Prisma.AuditLogsWhereInput = {
            AND: [this.filterWhere(filters), filters.actorUserId ? {actor_user_id: filters.actorUserId} : {}],
        };
        return this.page(where, filters, true);
    }

    private filterWhere(filters: ListAuditLogsDto): Prisma.AuditLogsWhereInput {
        return {
            ...(filters.accountId ? {account_id: filters.accountId} : {}),
            ...(filters.source ? {source: filters.source} : {}),
            ...(filters.operation ? {operation: filters.operation} : {}),
            ...(filters.action ? {action: {startsWith: filters.action}} : {}),
            ...(filters.from || filters.to
                ? {
                      created_at: {
                          ...(filters.from ? {gte: new Date(filters.from)} : {}),
                          ...(filters.to ? {lte: new Date(filters.to)} : {}),
                      },
                  }
                : {}),
        };
    }

    private async page(
        where: Prisma.AuditLogsWhereInput,
        filters: ListAuditLogsDto,
        includeNetwork: boolean,
        nameable: Prisma.AccountsWhereInput = {},
    ): Promise<AuditLogPageEntity> {
        const [total, rows] = await Promise.all([
            this.prisma.auditLogs.count({where}),
            this.prisma.auditLogs.findMany({
                where,
                orderBy: [{created_at: "desc"}, {id: "desc"}],
                skip: (filters.page - 1) * filters.pageSize,
                take: filters.pageSize,
            }),
        ]);
        const accountIds = Array.from(new Set(rows.map((row) => row.account_id).filter((id): id is string => !!id)));
        const accounts = accountIds.length
            ? await this.prisma.accounts.findMany({
                  where: {AND: [{id: {in: accountIds}}, nameable]},
                  select: {id: true, name: true},
              })
            : [];
        const names = new Map(accounts.map((account) => [account.id, account.name]));
        return new AuditLogPageEntity({
            items: rows.map((row) => this.toEntity(row, names, includeNetwork)),
            total,
            page: filters.page,
            pageSize: filters.pageSize,
            totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
        });
    }

    private toEntity(row: AuditLogs, names: Map<string, string>, includeNetwork: boolean): AuditLogEntity {
        return new AuditLogEntity({
            id: row.id,
            createdAt: row.created_at,
            correlationId: row.correlation_id,
            source: row.source,
            operation: row.operation,
            action: row.action,
            actorUserId: row.actor_user_id,
            actorLabel: row.actor_label,
            oauthClientName: row.oauth_client_name,
            entityType: row.entity_type,
            entityId: row.entity_id,
            accountId: row.account_id,
            accountName: row.account_id ? (names.get(row.account_id) ?? null) : null,
            before: row.before,
            after: row.after,
            metadata: listedMetadata(row),
            ...(includeNetwork ? {ip: row.ip, userAgent: row.user_agent} : {}),
        });
    }
}
