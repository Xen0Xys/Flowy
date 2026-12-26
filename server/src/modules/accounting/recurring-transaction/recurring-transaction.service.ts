import {BadRequestException, Injectable, NotFoundException} from "@nestjs/common";
import {PrismaService, TxClient} from "../../helper/prisma.service";
import {UserEntity} from "../../users/user/models/entities/user.entity";
import {CreateRecurringTransactionDto} from "./models/dto/create-recurring-transaction.dto";
import {UpdateRecurringTransactionDto} from "./models/dto/update-recurring-transaction.dto";
import {ListRecurringTransactionsDto} from "./models/dto/list-recurring-transactions.dto";
import {ListExecutionsDto} from "./models/dto/list-executions.dto";
import {CalendarQueryDto} from "./models/dto/calendar-query.dto";
import {RecurringTransactionEntity} from "./models/entities/recurring-transaction.entity";
import {
    ListExecutionsResultEntity,
    RecurringTransactionExecutionEntity,
} from "./models/entities/recurring-transaction-execution.entity";
import {RecurringCalendarEntity, RecurringCalendarOccurrenceEntity} from "./models/entities/recurring-calendar.entity";
import {MerchantEntity} from "../reference/models/entities/merchant.entity";
import {CategoryEntity} from "../reference/models/entities/category.entity";
import {Prisma, RecurringTransactions} from "../../../../prisma/generated/client";
import {computeNextRunAt, enumerateOccurrencesInMonth, isValidTimezone} from "./recurring-transaction.utils";
import {AccountAccessService} from "../account/account-access.service";
import {AuditEntry, AuditService, withoutRelations} from "../../audit/audit.service";
import {AuditOperation} from "../../../../prisma/generated/enums";

type RecurringWithRelations = Prisma.RecurringTransactionsGetPayload<{
    include: {merchant: true; category: true};
}>;

function recurringAudit(
    operation: AuditOperation,
    action: string,
    before: RecurringTransactions | null,
    after: RecurringTransactions | null,
): AuditEntry {
    const row = (after ?? before)!;
    return {
        operation,
        action,
        entityType: "recurring_transactions",
        entityId: row.id,
        accountId: row.account_id,
        accountOwnerId: row.user_id,
        before: before ? withoutRelations(before, "merchant", "category", "account") : undefined,
        after: after ? withoutRelations(after, "merchant", "category", "account") : undefined,
    };
}

const EXECUTIONS_LOOKUP_MARGIN_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class RecurringTransactionService {
    constructor(
        private readonly prismaService: PrismaService,
        private readonly accountAccess: AccountAccessService,
        private readonly audit: AuditService,
    ) {}

    async list(user: UserEntity, filters: ListRecurringTransactionsDto): Promise<RecurringTransactionEntity[]> {
        const accessibleAccountIds = await this.accountAccess.getAccessibleAccountIds(user, "read");
        const where: Prisma.RecurringTransactionsWhereInput = {
            account_id: {in: accessibleAccountIds},
        };
        if (filters.accountId) {
            if (!accessibleAccountIds.includes(filters.accountId)) where.account_id = {in: []};
            else where.account_id = filters.accountId;
        }
        if (filters.enabled !== undefined) where.is_enabled = filters.enabled === "true";

        const items = await this.prismaService.recurringTransactions.findMany({
            where,
            include: {merchant: true, category: true},
            orderBy: [{next_run_at: "asc"}],
        });

        return items.map((rt) => this.toEntity(rt));
    }

    async getById(user: UserEntity, id: string): Promise<RecurringTransactionEntity> {
        const rt = await this.getAccessibleOrThrow(user, id, "read");
        return this.toEntity(rt);
    }

    async create(
        user: UserEntity,
        accountId: string,
        dto: CreateRecurringTransactionDto,
    ): Promise<RecurringTransactionEntity> {
        const account = await this.accountAccess.assertAccess(user, accountId, "write");
        await this.validateReferencesOwnership(account.user_id, dto.merchantId, dto.categoryId);
        this.validateFrequencyDayCombination(dto);
        this.validateTimezone(dto.timezone);

        const initialAnchor = new Date(Date.now() - 1);
        const nextRunAt = computeNextRunAt(
            {
                frequency: dto.frequency,
                day_of_month: dto.dayOfMonth ?? null,
                day_of_week: dto.dayOfWeek ?? null,
                month_of_year: dto.monthOfYear ?? null,
                timezone: dto.timezone,
            },
            initialAnchor,
        );

        const created = await this.prismaService.$transaction(async (tx) => {
            const row = await tx.recurringTransactions.create({
                data: {
                    // The account owner is the effective user_id so that ownership
                    // stays consistent with the account it targets.
                    user_id: account.user_id,
                    account_id: accountId,
                    name: dto.name,
                    amount: this.toDecimal(dto.amount),
                    merchant_id: dto.merchantId ?? null,
                    category_id: dto.categoryId ?? null,
                    frequency: dto.frequency,
                    day_of_month: dto.dayOfMonth ?? null,
                    day_of_week: dto.dayOfWeek ?? null,
                    month_of_year: dto.monthOfYear ?? null,
                    timezone: dto.timezone,
                    in_budget: dto.inBudget,
                    is_enabled: dto.isEnabled ?? true,
                    next_run_at: nextRunAt,
                },
                include: {merchant: true, category: true},
            });
            await this.audit.record(tx, recurringAudit(AuditOperation.CREATE, "recurring.create", null, row));
            return row;
        });

        return this.toEntity(created);
    }

    async update(user: UserEntity, id: string, dto: UpdateRecurringTransactionDto): Promise<RecurringTransactionEntity> {
        const rt = await this.getAccessibleOrThrow(user, id, "write");
        const currentAccount = await this.prismaService.accounts.findUniqueOrThrow({
            where: {id: rt.account_id},
        });

        const accountChanged = dto.accountId !== undefined && dto.accountId !== rt.account_id;
        const targetAccount = accountChanged
            ? await this.accountAccess.assertAccess(user, dto.accountId!, "write")
            : currentAccount;

        // Refuse moving a recurring transaction across owners. A sharee with
        // WRITE on both sides could otherwise transfer the RT (and its future
        // executions) to another owner without their consent or any audit
        // trail.
        if (accountChanged && targetAccount.user_id !== rt.user_id) {
            throw new BadRequestException("Cannot move a recurring transaction across owners");
        }

        // References must always belong to the target account's owner.
        if (dto.merchantId !== undefined || dto.categoryId !== undefined || accountChanged) {
            await this.validateReferencesOwnership(
                targetAccount.user_id,
                dto.merchantId ?? rt.merchant_id ?? undefined,
                dto.categoryId ?? rt.category_id ?? undefined,
            );
        }
        if (dto.timezone !== undefined) this.validateTimezone(dto.timezone);

        const merged = {
            frequency: dto.frequency ?? rt.frequency,
            day_of_month: dto.dayOfMonth !== undefined ? dto.dayOfMonth : rt.day_of_month,
            day_of_week: dto.dayOfWeek !== undefined ? dto.dayOfWeek : rt.day_of_week,
            month_of_year: dto.monthOfYear !== undefined ? dto.monthOfYear : rt.month_of_year,
            timezone: dto.timezone ?? rt.timezone,
        };
        this.validateFrequencyDayCombination({
            frequency: merged.frequency,
            dayOfMonth: merged.day_of_month ?? undefined,
            dayOfWeek: merged.day_of_week ?? undefined,
            monthOfYear: merged.month_of_year ?? undefined,
        });

        const schedulingChanged =
            dto.frequency !== undefined ||
            dto.dayOfMonth !== undefined ||
            dto.dayOfWeek !== undefined ||
            dto.monthOfYear !== undefined ||
            dto.timezone !== undefined;

        const data: Prisma.RecurringTransactionsUncheckedUpdateInput = {};
        if (accountChanged) {
            data.account_id = dto.accountId;
        }
        if (dto.name !== undefined) data.name = dto.name;
        if (dto.amount !== undefined) data.amount = this.toDecimal(dto.amount);
        if (dto.merchantId !== undefined) data.merchant_id = dto.merchantId;
        if (dto.categoryId !== undefined) data.category_id = dto.categoryId;
        if (dto.frequency !== undefined) data.frequency = dto.frequency;
        if (dto.dayOfMonth !== undefined) data.day_of_month = dto.dayOfMonth;
        if (dto.dayOfWeek !== undefined) data.day_of_week = dto.dayOfWeek;
        if (dto.monthOfYear !== undefined) data.month_of_year = dto.monthOfYear;
        if (dto.timezone !== undefined) data.timezone = dto.timezone;
        if (dto.inBudget !== undefined) data.in_budget = dto.inBudget;
        if (dto.isEnabled !== undefined) data.is_enabled = dto.isEnabled;

        if (schedulingChanged) {
            const anchor = new Date(Date.now() - 1);
            data.next_run_at = computeNextRunAt(
                {
                    frequency: merged.frequency,
                    day_of_month: merged.day_of_month,
                    day_of_week: merged.day_of_week,
                    month_of_year: merged.month_of_year,
                    timezone: merged.timezone,
                },
                anchor,
            );
            data.last_failure_at = null;
        }

        const updated = await this.prismaService.$transaction(async (tx) => {
            const row = await tx.recurringTransactions.update({
                where: {id},
                data,
                include: {merchant: true, category: true},
            });
            await this.audit.record(tx, recurringAudit(AuditOperation.UPDATE, "recurring.update", rt, row));
            return row;
        });

        return this.toEntity(updated);
    }

    async delete(user: UserEntity, id: string): Promise<void> {
        const rt = await this.getAccessibleOrThrow(user, id, "write");
        await this.prismaService.$transaction(async (tx) => {
            await tx.recurringTransactions.delete({where: {id}});
            await this.audit.record(tx, recurringAudit(AuditOperation.DELETE, "recurring.delete", rt, null));
        });
    }

    async toggle(user: UserEntity, id: string, isEnabled: boolean): Promise<RecurringTransactionEntity> {
        const rt = await this.getAccessibleOrThrow(user, id, "write");
        const updated = await this.prismaService.$transaction(async (tx) => {
            const row = await tx.recurringTransactions.update({
                where: {id},
                data: {is_enabled: isEnabled},
                include: {merchant: true, category: true},
            });
            await this.audit.record(tx, recurringAudit(AuditOperation.UPDATE, "recurring.toggle", rt, row));
            return row;
        });
        return this.toEntity(updated);
    }

    async listExecutions(user: UserEntity, id: string, query: ListExecutionsDto): Promise<ListExecutionsResultEntity> {
        await this.getAccessibleOrThrow(user, id, "read");

        const [total, items] = await this.prismaService.$transaction([
            this.prismaService.recurringTransactionExecutions.count({where: {recurring_transaction_id: id}}),
            this.prismaService.recurringTransactionExecutions.findMany({
                where: {recurring_transaction_id: id},
                orderBy: [{executed_at: "desc"}],
                skip: (query.page - 1) * query.pageSize,
                take: query.pageSize,
            }),
        ]);

        return new ListExecutionsResultEntity({
            items: items.map(
                (execution) =>
                    new RecurringTransactionExecutionEntity({
                        id: execution.id,
                        recurringTransactionId: execution.recurring_transaction_id,
                        transactionId: execution.transaction_id,
                        status: execution.status,
                        errorMessage: execution.error_message,
                        scheduledFor: execution.scheduled_for,
                        executedAt: execution.executed_at,
                    }),
            ),
            total,
            page: query.page,
            pageSize: query.pageSize,
            totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
        });
    }

    async getCalendar(user: UserEntity, query: CalendarQueryDto): Promise<RecurringCalendarEntity> {
        const accessibleAccountIds = await this.accountAccess.getAccessibleAccountIds(user, "read");
        const items = await this.prismaService.recurringTransactions.findMany({
            where: {account_id: {in: accessibleAccountIds}},
            include: {merchant: true, category: true},
        });

        const occurrences: RecurringCalendarOccurrenceEntity[] = [];
        for (const rt of items) {
            const dates = enumerateOccurrencesInMonth(
                {
                    frequency: rt.frequency,
                    day_of_month: rt.day_of_month,
                    day_of_week: rt.day_of_week,
                    month_of_year: rt.month_of_year,
                    timezone: rt.timezone,
                },
                query.year,
                query.month,
            );
            for (const date of dates) {
                occurrences.push(
                    new RecurringCalendarOccurrenceEntity({
                        recurringTransactionId: rt.id,
                        scheduledFor: date,
                        localDate: this.formatLocalDate(date, rt.timezone),
                    }),
                );
            }
        }

        return new RecurringCalendarEntity({
            year: query.year,
            month: query.month,
            occurrences,
            recurringTransactions: items.map((rt) => this.toEntity(rt)),
        });
    }

    async getPlannedByCategoryForMonth(
        user: UserEntity,
        year: number,
        month: number,
        scopeAccountIds: string[],
        tx?: TxClient,
    ): Promise<Map<string | null, number>> {
        const prisma = this.prismaService.withTx(tx);

        // Callers always know which accounts scope the planned computation
        // (the budget's own account set). The old fallback filtered on the
        // now-dropped Accounts.in_budget column and would crash at runtime.
        const accountIds = scopeAccountIds;
        if (accountIds.length === 0) return new Map();

        const items = await prisma.recurringTransactions.findMany({
            where: {in_budget: true, is_enabled: true, account_id: {in: accountIds}},
        });
        if (items.length === 0) return new Map();

        const monthStart = new Date(Date.UTC(year, month - 1, 1));
        const monthEndExclusive = new Date(Date.UTC(year, month, 1));
        // Widen the executed-lookup window to cover recurrences whose local
        // occurrence sits in the target month but whose UTC instant falls in the
        // adjacent month (far-east / far-west timezones near month boundaries).
        // Appariement done later via the exact (recurringId, scheduled_for) key.
        const executedFrom = new Date(monthStart.getTime() - EXECUTIONS_LOOKUP_MARGIN_MS);
        const executedTo = new Date(monthEndExclusive.getTime() + EXECUTIONS_LOOKUP_MARGIN_MS);

        const ids = items.map((rt) => rt.id);
        const executed = await prisma.recurringTransactionExecutions.findMany({
            where: {
                recurring_transaction_id: {in: ids},
                scheduled_for: {gte: executedFrom, lt: executedTo},
            },
            select: {recurring_transaction_id: true, scheduled_for: true},
        });
        const executedKey = new Set(
            executed.map(
                (execution) => `${execution.recurring_transaction_id}|${execution.scheduled_for.toISOString()}`,
            ),
        );

        const plannedByCategory = new Map<string | null, number>();
        for (const rt of items) {
            if (rt.amount >= 0) continue;
            const occurrences = enumerateOccurrencesInMonth(
                {
                    frequency: rt.frequency,
                    day_of_month: rt.day_of_month,
                    day_of_week: rt.day_of_week,
                    month_of_year: rt.month_of_year,
                    timezone: rt.timezone,
                },
                year,
                month,
            );
            for (const date of occurrences) {
                const key = `${rt.id}|${date.toISOString()}`;
                if (executedKey.has(key)) continue;
                const amount = Math.abs(rt.amount);
                const catKey = rt.category_id;
                plannedByCategory.set(catKey, this.toDecimal((plannedByCategory.get(catKey) ?? 0) + amount));
            }
        }
        return plannedByCategory;
    }

    private toEntity(rt: RecurringWithRelations): RecurringTransactionEntity {
        // Failing while the latest attempt failed; clears on the next successful run
        // (task resets last_failure_at to null on success).
        const isFailing =
            rt.last_failure_at !== null &&
            (rt.last_run_at === null || rt.last_failure_at.getTime() > rt.last_run_at.getTime());

        return new RecurringTransactionEntity({
            id: rt.id,
            userId: rt.user_id,
            accountId: rt.account_id,
            name: rt.name,
            amount: rt.amount,
            merchant: rt.merchant
                ? new MerchantEntity({
                      id: rt.merchant.id,
                      userId: rt.merchant.user_id,
                      name: rt.merchant.name,
                      keywords: rt.merchant.keywords,
                      primaryKeyword: rt.merchant.primary_keyword,
                      autoCompleteEnabled: rt.merchant.auto_complete_enabled,
                      createdAt: rt.merchant.created_at,
                      updatedAt: rt.merchant.updated_at,
                  })
                : undefined,
            category: rt.category
                ? new CategoryEntity({
                      id: rt.category.id,
                      userId: rt.category.user_id,
                      name: rt.category.name,
                      hexColor: rt.category.hex_color,
                      icon: rt.category.icon,
                      keywords: rt.category.keywords,
                      primaryKeyword: rt.category.primary_keyword,
                      autoCompleteEnabled: rt.category.auto_complete_enabled,
                      createdAt: rt.category.created_at,
                      updatedAt: rt.category.updated_at,
                  })
                : undefined,
            frequency: rt.frequency,
            dayOfMonth: rt.day_of_month,
            dayOfWeek: rt.day_of_week,
            monthOfYear: rt.month_of_year,
            timezone: rt.timezone,
            inBudget: rt.in_budget,
            isEnabled: rt.is_enabled,
            nextRunAt: rt.next_run_at,
            lastRunAt: rt.last_run_at,
            lastFailureAt: rt.last_failure_at,
            isFailing,
            createdAt: rt.created_at,
            updatedAt: rt.updated_at,
        });
    }

    private async getAccessibleOrThrow(
        user: UserEntity,
        id: string,
        min: "read" | "write",
    ): Promise<RecurringWithRelations> {
        const rt = await this.prismaService.recurringTransactions.findUnique({
            where: {id},
            include: {merchant: true, category: true},
        });
        if (!rt) throw new NotFoundException("Recurring transaction not found");
        await this.accountAccess.assertAccess(user, rt.account_id, min);
        return rt;
    }

    private async validateReferencesOwnership(
        ownerUserId: string,
        merchantId?: string | null,
        categoryId?: string | null,
    ): Promise<void> {
        if (merchantId) {
            const merchant = await this.prismaService.userMerchants.findUnique({where: {id: merchantId}});
            if (!merchant || merchant.user_id !== ownerUserId) throw new NotFoundException("Merchant not found");
        }
        if (categoryId) {
            const category = await this.prismaService.userCategories.findUnique({where: {id: categoryId}});
            if (!category || category.user_id !== ownerUserId) throw new NotFoundException("Category not found");
        }
    }

    private validateFrequencyDayCombination(dto: {
        frequency: RecurringTransactions["frequency"];
        dayOfMonth?: number | null;
        dayOfWeek?: number | null;
        monthOfYear?: number | null;
    }): void {
        if (dto.frequency === "WEEKLY") {
            if (dto.dayOfWeek === null || dto.dayOfWeek === undefined) {
                throw new BadRequestException("dayOfWeek is required for WEEKLY frequency");
            }
            return;
        }
        if (dto.dayOfMonth === null || dto.dayOfMonth === undefined) {
            throw new BadRequestException("dayOfMonth is required for monthly-based frequencies");
        }
        if (dto.frequency === "MONTHLY") return;
        if (dto.monthOfYear === null || dto.monthOfYear === undefined) {
            throw new BadRequestException(
                "monthOfYear is required for BIMONTHLY, QUARTERLY, SEMIANNUAL and YEARLY frequencies",
            );
        }
    }

    private validateTimezone(tz: string): void {
        if (!isValidTimezone(tz)) throw new BadRequestException(`Invalid timezone: ${tz}`);
    }

    private toDecimal(nb: number): number {
        return Math.round(nb * 100) / 100;
    }

    private formatLocalDate(date: Date, tz: string): string {
        const dtf = new Intl.DateTimeFormat("en-CA", {
            timeZone: tz,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        });
        return dtf.format(date);
    }
}
