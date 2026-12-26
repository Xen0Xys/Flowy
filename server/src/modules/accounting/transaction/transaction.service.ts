import {BadRequestException, Injectable, Logger, NotFoundException} from "@nestjs/common";
import {LONG_TRANSACTION, PrismaService, TxClient} from "../../helper/prisma.service";
import {UserEntity} from "../../users/user/models/entities/user.entity";
import {TransactionEntity} from "./models/entities/transaction.entity";
import {CreateTransactionDto} from "./models/dto/create-transaction.dto";
import {UpdateTransactionDto} from "./models/dto/update-transaction.dto";
import {CategoryEntity} from "../reference/models/entities/category.entity";
import {MerchantEntity} from "../reference/models/entities/merchant.entity";
import {Prisma} from "../../../../prisma/generated/client";
import {BulkAnalysisAccountEntity, BulkAnalysisEntity} from "./models/entities/bulk-analysis.entity";
import {
    SearchTransactionsDto,
    TransactionFiltersDto,
    TransactionSearchRebalance,
    TransactionSearchType,
    TransactionSortBy,
    TransactionSortOrder,
} from "./models/dto/search-transactions.dto";
import {SearchTransactionsResultEntity} from "./models/entities/search-transactions-result.entity";
import {TransactionSummaryEntity} from "./models/entities/transaction-summary.entity";
import {DeleteTransactionQueryDto} from "./models/dto/delete-transaction-query.dto";
import {ReferenceMatcherService, ReferenceSuggestion} from "../reference/reference-matcher.service";
import {AccountAccessService} from "../account/account-access.service";
import {AuditEntry, AuditService, balanceAudit, withoutRelations} from "../../audit/audit.service";
import {AuditOperation} from "../../../../prisma/generated/enums";

const transactionRow = (row: object) =>
    withoutRelations(row, "account", "merchant", "category", "credit_transfer", "debit_transfer");

type TransactionWithRelations = Prisma.TransactionsGetPayload<{
    include: {
        merchant: true;
        category: true;
        credit_transfer: true;
        debit_transfer: true;
    };
}>;

@Injectable()
export class TransactionService {
    private readonly logger = new Logger(TransactionService.name);

    constructor(
        private readonly prismaService: PrismaService,
        private readonly referenceMatcher: ReferenceMatcherService,
        private readonly accountAccess: AccountAccessService,
        private readonly audit: AuditService,
    ) {}

    async suggestReferences(user: UserEntity, description: string, accountId: string): Promise<ReferenceSuggestion> {
        // accountId is required by the DTO: suggestions are always scoped to
        // the account owner's references so a subsequent transaction create
        // never gets rejected as owner-mismatched.
        const account = await this.accountAccess.assertAccess(user, accountId, "read");
        return this.referenceMatcher.suggestForDescriptionByOwner(account.user_id, description);
    }

    async getTransactionById(user: UserEntity, transactionId: string): Promise<TransactionEntity> {
        const transaction = await this.prismaService.transactions.findUnique({
            where: {id: transactionId},
            include: {
                account: true,
                merchant: true,
                category: true,
                credit_transfer: true,
                debit_transfer: true,
            },
        });

        if (!transaction) {
            throw new NotFoundException("Transaction not found");
        }

        await this.accountAccess.assertAccess(user, transaction.account_id, "read");

        return this.toTransactionEntity(transaction);
    }

    async searchTransactions(user: UserEntity, query: SearchTransactionsDto): Promise<SearchTransactionsResultEntity> {
        const accessibleAccountIds = await this.accountAccess.getAccessibleAccountIds(user, "read");
        const where = this.buildSearchWhere(accessibleAccountIds, query);
        const orderBy = this.buildSearchOrderBy(query.sortBy, query.sortOrder);

        const page = query.page;
        const pageSize = query.pageSize;

        const [total, transactions] = await this.prismaService.$transaction([
            this.prismaService.transactions.count({where}),
            this.prismaService.transactions.findMany({
                where,
                include: {
                    merchant: true,
                    category: true,
                    credit_transfer: true,
                    debit_transfer: true,
                },
                orderBy,
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
        ]);

        const items = transactions.map((transaction) => this.toTransactionEntity(transaction));
        const totalPages = Math.ceil(total / pageSize);

        if (totalPages > 0 && page > totalPages) {
            this.logger.warn(`Requested page ${page} exceeds total pages ${totalPages} for user ${user.id}`);
        }

        return new SearchTransactionsResultEntity({
            items,
            total,
            page,
            pageSize,
            totalPages,
        });
    }

    async getTransactionsSummary(user: UserEntity, filters: TransactionFiltersDto): Promise<TransactionSummaryEntity> {
        const accessibleAccountIds = await this.accountAccess.getAccessibleAccountIds(user, "read");
        const where = this.buildSearchWhere(accessibleAccountIds, filters);
        const withFilter = (extra: Prisma.TransactionsWhereInput): Prisma.TransactionsWhereInput => ({
            AND: [where, extra],
        });

        const [nonRebalanceCount, incomeAgg, expenseAgg, rebalanceCount, rebalanceAgg] =
            await this.prismaService.$transaction([
                this.prismaService.transactions.count({where: withFilter({is_rebalance: false})}),
                this.prismaService.transactions.aggregate({
                    where: withFilter({is_rebalance: false, amount: {gt: 0}}),
                    _sum: {amount: true},
                }),
                this.prismaService.transactions.aggregate({
                    where: withFilter({is_rebalance: false, amount: {lt: 0}}),
                    _sum: {amount: true},
                }),
                this.prismaService.transactions.count({where: withFilter({is_rebalance: true})}),
                this.prismaService.transactions.aggregate({
                    where: withFilter({is_rebalance: true}),
                    _sum: {amount: true},
                }),
            ]);

        const income = this.toDecimal(incomeAgg._sum.amount ?? 0);
        const expense = this.toDecimal(expenseAgg._sum.amount ?? 0);
        const rebalanceNet = this.toDecimal(rebalanceAgg._sum.amount ?? 0);

        return new TransactionSummaryEntity({
            count: nonRebalanceCount,
            income,
            expense,
            net: this.toDecimal(income + expense),
            rebalanceCount,
            rebalanceNet,
        });
    }

    async addTransactions(
        user: UserEntity,
        accountId: string,
        createTransactionDto: CreateTransactionDto,
    ): Promise<TransactionEntity> {
        const account = await this.accountAccess.assertAccess(user, accountId, "write");
        await this.validateReferencesOwnership(
            account.user_id,
            createTransactionDto.merchantId,
            createTransactionDto.categoryId,
        );

        const transaction = await this.prismaService.$transaction(async (tx) => {
            const updatedAccount = await tx.accounts.update({
                where: {id: accountId},
                data: {
                    balance: {increment: createTransactionDto.amount},
                },
            });

            const created = await tx.transactions.create({
                data: {
                    account_id: accountId,
                    amount: createTransactionDto.amount,
                    description: createTransactionDto.description,
                    date: this.normalizeTransactionDate(createTransactionDto.date),
                    merchant_id: createTransactionDto.merchantId,
                    category_id: createTransactionDto.categoryId,
                    is_rebalance: createTransactionDto.isRebalance ?? false,
                    in_budget: createTransactionDto.inBudget,
                },
            });
            await this.audit.record(tx, [
                this.transactionAudit(AuditOperation.CREATE, account.user_id, null, created),
                balanceAudit(updatedAccount, createTransactionDto.amount),
            ]);
            return created;
        });

        const createdTransaction = await this.prismaService.transactions.findUniqueOrThrow({
            where: {id: transaction.id},
            include: {
                merchant: true,
                category: true,
                credit_transfer: true,
                debit_transfer: true,
            },
        });

        return this.toTransactionEntity(createdTransaction);
    }

    async testBulkTransactions(
        user: UserEntity,
        accountId: string,
        createTransactionDtos: CreateTransactionDto[],
    ): Promise<{
        wouldInsertCount: number;
        duplicates: CreateTransactionDto[];
    }> {
        const analysis = await this.analyzeBulkTransactionsAgainstDatabase(user, accountId, createTransactionDtos);

        return {
            wouldInsertCount: analysis.toInsert.length,
            duplicates: analysis.duplicates,
        };
    }

    async addBulkTransactions(
        user: UserEntity,
        accountId: string,
        createTransactionDtos: CreateTransactionDto[],
    ): Promise<{
        insertedCount: number;
        duplicates: CreateTransactionDto[];
    }> {
        return this.prismaService.$transaction(async (tx) => {
            const analysis = await this.analyzeBulkTransactionsAgainstDatabase(
                user,
                accountId,
                createTransactionDtos,
                tx,
            );

            if (analysis.toInsert.length === 0) {
                return {
                    insertedCount: 0,
                    duplicates: analysis.duplicates,
                };
            }

            const totalAmount = analysis.toInsert.reduce(
                (sum, transaction) => this.toDecimal(sum + transaction.amount),
                0,
            );

            const created = await tx.transactions.createManyAndReturn({
                data: analysis.toInsert.map((transaction) => ({
                    account_id: accountId,
                    amount: transaction.amount,
                    description: transaction.description,
                    date: this.normalizeTransactionDate(transaction.date),
                    merchant_id: transaction.merchantId,
                    category_id: transaction.categoryId,
                    is_rebalance: transaction.isRebalance ?? false,
                    in_budget: transaction.inBudget,
                })),
            });

            const updatedAccount = await tx.accounts.update({
                where: {id: accountId},
                data: {
                    balance: {increment: totalAmount},
                },
            });
            await this.audit.record(tx, [
                ...created.map((row) =>
                    this.transactionAudit(
                        AuditOperation.CREATE,
                        updatedAccount.user_id,
                        null,
                        row,
                        "transaction.import",
                    ),
                ),
                balanceAudit(updatedAccount, totalAmount),
            ]);

            return {
                insertedCount: analysis.toInsert.length,
                duplicates: analysis.duplicates,
            };
        }, LONG_TRANSACTION);
    }

    async updateTransaction(
        user: UserEntity,
        transactionId: string,
        updateTransactionDto: UpdateTransactionDto,
    ): Promise<TransactionEntity> {
        const transaction = await this.prismaService.transactions.findUnique({
            where: {id: transactionId},
            include: {
                account: true,
                merchant: true,
                category: true,
                credit_transfer: true,
                debit_transfer: true,
            },
        });

        if (!transaction) {
            throw new NotFoundException("Transaction not found");
        }

        await this.accountAccess.assertAccess(user, transaction.account_id, "write");
        await this.validateReferencesOwnership(
            transaction.account.user_id,
            updateTransactionDto.merchantId,
            updateTransactionDto.categoryId,
        );

        const transfer = transaction.debit_transfer ?? transaction.credit_transfer;
        const nextAmount = updateTransactionDto.amount !== undefined ? updateTransactionDto.amount : transaction.amount;
        const delta = this.toDecimal(nextAmount - transaction.amount);
        const nextDate =
            updateTransactionDto.date !== undefined
                ? this.normalizeTransactionDate(updateTransactionDto.date)
                : transaction.date;

        if (transfer && updateTransactionDto.amount !== undefined) {
            const currentAmountSign = Math.sign(transaction.amount);
            const nextAmountSign = Math.sign(updateTransactionDto.amount);

            if (currentAmountSign !== nextAmountSign) {
                throw new BadRequestException("Cannot change sign of a transfer-linked transaction");
            }
        }

        const updatedTransaction = await this.prismaService.$transaction(async (tx) => {
            if (transfer && (updateTransactionDto.amount !== undefined || updateTransactionDto.date !== undefined)) {
                const linkedTransactionId =
                    transfer.debit_transaction_id === transactionId
                        ? transfer.credit_transaction_id
                        : transfer.debit_transaction_id;

                const linkedTransaction = await tx.transactions.findUnique({
                    where: {id: linkedTransactionId},
                    include: {
                        account: true,
                    },
                });

                if (!linkedTransaction) {
                    throw new NotFoundException("Linked transfer transaction not found");
                }

                await this.accountAccess.assertAccess(user, linkedTransaction.account_id, "write", tx);

                // IMPORTANT: When updating a transfer-linked transaction, ONLY `amount` (mirrored as
                // its exact opposite) and `date` are synchronized with the linked counterpart.
                // It is intentional NOT to synchronize `description`, `in_budget`, `category_id`,
                // `merchant_id`, or `is_rebalance`. Each side of the transfer can have its own
                // independent description, categorization, and budget behavior.
                const linkedUpdateData: Prisma.TransactionsUpdateInput =
                    updateTransactionDto.date !== undefined ? {date: nextDate} : {};

                if (updateTransactionDto.amount !== undefined) {
                    const linkedNextAmount = this.toDecimal(-nextAmount);
                    const linkedDelta = this.toDecimal(linkedNextAmount - linkedTransaction.amount);

                    const linkedAccount = await tx.accounts.update({
                        where: {id: linkedTransaction.account_id},
                        data: {
                            balance: {increment: linkedDelta},
                        },
                    });
                    await this.audit.record(tx, balanceAudit(linkedAccount, linkedDelta));

                    linkedUpdateData.amount = linkedNextAmount;
                }

                const linkedUpdated = await tx.transactions.update({
                    where: {id: linkedTransactionId},
                    data: linkedUpdateData,
                });
                await this.audit.record(
                    tx,
                    this.transactionAudit(
                        AuditOperation.UPDATE,
                        linkedTransaction.account.user_id,
                        linkedTransaction,
                        linkedUpdated,
                    ),
                );
            }

            const updatedAccount = await tx.accounts.update({
                where: {id: transaction.account_id},
                data: {
                    balance: {increment: delta},
                },
            });
            if (delta !== 0) await this.audit.record(tx, balanceAudit(updatedAccount, delta));

            const updated = await tx.transactions.update({
                where: {id: transactionId},
                data: {
                    ...(updateTransactionDto.amount !== undefined ? {amount: updateTransactionDto.amount} : {}),
                    ...(updateTransactionDto.description !== undefined
                        ? {description: updateTransactionDto.description}
                        : {}),
                    ...(updateTransactionDto.date !== undefined ? {date: nextDate} : {}),
                    ...(updateTransactionDto.merchantId !== undefined
                        ? {merchant_id: updateTransactionDto.merchantId}
                        : {}),
                    ...(updateTransactionDto.categoryId !== undefined
                        ? {category_id: updateTransactionDto.categoryId}
                        : {}),
                    ...(updateTransactionDto.isRebalance !== undefined
                        ? {is_rebalance: updateTransactionDto.isRebalance}
                        : {}),
                    ...(updateTransactionDto.inBudget !== undefined ? {in_budget: updateTransactionDto.inBudget} : {}),
                },
            });
            await this.audit.record(
                tx,
                this.transactionAudit(AuditOperation.UPDATE, transaction.account.user_id, transaction, updated),
            );
            return updated;
        });

        const hydratedTransaction = await this.prismaService.transactions.findUniqueOrThrow({
            where: {id: updatedTransaction.id},
            include: {
                merchant: true,
                category: true,
                credit_transfer: true,
                debit_transfer: true,
            },
        });

        return this.toTransactionEntity(hydratedTransaction);
    }

    async deleteTransaction(user: UserEntity, transactionId: string, query: DeleteTransactionQueryDto): Promise<void> {
        const transaction = await this.prismaService.transactions.findUnique({
            where: {id: transactionId},
            include: {
                account: true,
                debit_transfer: true,
                credit_transfer: true,
            },
        });

        if (!transaction) throw new NotFoundException("Transaction not found");
        await this.accountAccess.assertAccess(user, transaction.account_id, "write");

        const transfer = transaction.debit_transfer ?? transaction.credit_transfer;
        const shouldDeleteLinkedTransaction = query.keepLinkedTransaction === "false";

        await this.prismaService.$transaction(async (tx) => {
            await tx.transactions.delete({
                where: {id: transactionId},
            });

            const updatedAccount = await tx.accounts.update({
                where: {
                    id: transaction.account_id,
                },
                data: {
                    balance: {decrement: transaction.amount},
                },
            });
            await this.audit.record(tx, [
                this.transactionAudit(AuditOperation.DELETE, transaction.account.user_id, transaction, null, undefined, {
                    transfer,
                }),
                balanceAudit(updatedAccount, -transaction.amount),
            ]);

            if (!transfer || !shouldDeleteLinkedTransaction) {
                return;
            }

            const linkedTransactionId =
                transfer.debit_transaction_id === transactionId
                    ? transfer.credit_transaction_id
                    : transfer.debit_transaction_id;

            const linkedTransaction = await tx.transactions.findUnique({
                where: {id: linkedTransactionId},
                include: {
                    account: true,
                },
            });

            if (!linkedTransaction) {
                throw new NotFoundException("Transaction not found");
            }

            await this.accountAccess.assertAccess(user, linkedTransaction.account_id, "write", tx);

            await tx.transactions.delete({
                where: {id: linkedTransactionId},
            });

            const linkedAccount = await tx.accounts.update({
                where: {
                    id: linkedTransaction.account_id,
                },
                data: {
                    balance: {decrement: linkedTransaction.amount},
                },
            });
            await this.audit.record(tx, [
                this.transactionAudit(AuditOperation.DELETE, linkedTransaction.account.user_id, linkedTransaction, null),
                balanceAudit(linkedAccount, -linkedTransaction.amount),
            ]);
        });
    }

    private transactionAudit(
        operation: AuditOperation,
        accountOwnerId: string,
        before: Prisma.TransactionsGetPayload<object> | null,
        after: Prisma.TransactionsGetPayload<object> | null,
        action?: string,
        metadata?: Record<string, unknown>,
    ): AuditEntry {
        const row = after ?? before!;
        return {
            operation,
            action: action ?? `transaction.${operation.toLowerCase()}`,
            entityType: "transactions",
            entityId: row.id,
            accountId: row.account_id,
            accountOwnerId,
            before: before ? transactionRow(before) : undefined,
            after: after ? transactionRow(after) : undefined,
            metadata,
        };
    }

    toTransactionEntity(transaction: TransactionWithRelations): TransactionEntity {
        let linkedTransactionId: string | undefined;
        if (transaction.debit_transfer) linkedTransactionId = transaction.debit_transfer.credit_transaction_id;
        else if (transaction.credit_transfer) linkedTransactionId = transaction.credit_transfer.debit_transaction_id;
        return new TransactionEntity({
            id: transaction.id,
            accountId: transaction.account_id,
            amount: transaction.amount,
            description: transaction.description,
            date: transaction.date,
            ...(transaction.merchant
                ? {
                      merchant: new MerchantEntity({
                          id: transaction.merchant.id,
                          userId: transaction.merchant.user_id,
                          name: transaction.merchant.name,
                          createdAt: transaction.merchant.created_at,
                          updatedAt: transaction.merchant.updated_at,
                      }),
                  }
                : {}),
            ...(transaction.category
                ? {
                      category: new CategoryEntity({
                          id: transaction.category.id,
                          userId: transaction.category.user_id,
                          name: transaction.category.name,
                          hexColor: transaction.category.hex_color,
                          icon: transaction.category.icon,
                          createdAt: transaction.category.created_at,
                          updatedAt: transaction.category.updated_at,
                      }),
                  }
                : {}),
            isRebalance: transaction.is_rebalance,
            inBudget: transaction.in_budget,
            linkedTransactionId,
            createdAt: transaction.created_at,
            updatedAt: transaction.updated_at,
        });
    }

    private buildSearchOrderBy(
        sortBy?: TransactionSortBy,
        sortOrder?: TransactionSortOrder,
    ): Prisma.TransactionsOrderByWithRelationInput[] {
        const order: Prisma.SortOrder = sortOrder === TransactionSortOrder.ASC ? "asc" : "desc";
        const tieBreaker: Prisma.TransactionsOrderByWithRelationInput = {created_at: "desc"};

        switch (sortBy) {
            case TransactionSortBy.DESCRIPTION:
                return [{description: order}, tieBreaker];
            case TransactionSortBy.AMOUNT:
                return [{amount: order}, tieBreaker];
            case TransactionSortBy.CATEGORY:
                return [{category: {name: order}}, tieBreaker];
            case TransactionSortBy.ACCOUNT:
                return [{account: {name: order}}, tieBreaker];
            case TransactionSortBy.DATE:
            default:
                return [{date: order}, tieBreaker];
        }
    }

    private buildSearchWhere(
        accessibleAccountIds: string[],
        filters: TransactionFiltersDto,
    ): Prisma.TransactionsWhereInput {
        const where: Prisma.TransactionsWhereInput = {
            account_id: {in: accessibleAccountIds},
        };

        if (filters.accountId) {
            if (!accessibleAccountIds.includes(filters.accountId)) {
                // Force a no-result query without leaking existence.
                where.account_id = {in: []};
            } else {
                where.account_id = filters.accountId;
            }
        }
        if (filters.categoryId === "none") where.category_id = null;
        else if (filters.categoryId) where.category_id = filters.categoryId;
        if (filters.merchantId) where.merchant_id = filters.merchantId;
        if (filters.type === TransactionSearchType.INCOME) where.amount = {gt: 0};
        if (filters.type === TransactionSearchType.EXPENSE) where.amount = {lt: 0};
        if (filters.rebalance === TransactionSearchRebalance.ONLY) where.is_rebalance = true;
        if (filters.rebalance === TransactionSearchRebalance.EXCLUDE) where.is_rebalance = false;

        if (filters.startDate || filters.endDate) {
            const dateRange: Prisma.DateTimeFilter = {};

            if (filters.startDate) dateRange.gte = this.normalizeDateForRangeStart(filters.startDate);
            if (filters.endDate) dateRange.lte = this.normalizeDateForRangeEnd(filters.endDate);
            if (dateRange.gte && dateRange.lte && dateRange.gte > dateRange.lte)
                throw new BadRequestException("startDate must be before or equal to endDate");

            where.date = dateRange;
        }

        const normalizedSearch = filters.search?.trim();
        if (normalizedSearch) {
            where.OR = [
                {
                    description: {
                        contains: normalizedSearch,
                        mode: "insensitive",
                    },
                },
                {
                    merchant: {
                        is: {
                            name: {
                                contains: normalizedSearch,
                                mode: "insensitive",
                            },
                        },
                    },
                },
                {
                    category: {
                        is: {
                            name: {
                                contains: normalizedSearch,
                                mode: "insensitive",
                            },
                        },
                    },
                },
                {
                    account: {
                        is: {
                            name: {
                                contains: normalizedSearch,
                                mode: "insensitive",
                            },
                        },
                    },
                },
            ];
        }

        return where;
    }

    private normalizeTransactionDate(date: string | Date): Date {
        const parsedDate = date instanceof Date ? date : new Date(date);

        if (Number.isNaN(parsedDate.getTime()))
            throw new BadRequestException("Invalid transaction date. Expected ISO-8601 date or datetime");

        return parsedDate;
    }

    private toDecimal(nb: number): number {
        return Math.round(nb * 100) / 100;
    }

    private normalizeDateForRangeStart(date: string): Date {
        const parsedDate = this.normalizeTransactionDate(date);

        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) parsedDate.setUTCHours(0, 0, 0, 0);

        return parsedDate;
    }

    private normalizeDateForRangeEnd(date: string): Date {
        const parsedDate = this.normalizeTransactionDate(date);

        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) parsedDate.setUTCHours(23, 59, 59, 999);

        return parsedDate;
    }

    private async validateReferencesOwnership(
        ownerUserId: string,
        merchantId?: string | null,
        categoryId?: string | null,
        tx?: TxClient,
    ): Promise<void> {
        const prisma = this.prismaService.withTx(tx);

        if (merchantId) {
            const merchant = await prisma.userMerchants.findUnique({
                where: {id: merchantId},
            });

            if (!merchant || merchant.user_id !== ownerUserId) throw new NotFoundException("Merchant not found");
        }

        if (categoryId) {
            const category = await prisma.userCategories.findUnique({
                where: {id: categoryId},
            });

            if (!category || category.user_id !== ownerUserId) {
                throw new NotFoundException("Category not found");
            }
        }
    }

    private async validateBulkReferencesOwnership(
        ownerUserId: string,
        createTransactionDtos: CreateTransactionDto[],
        tx?: TxClient,
    ): Promise<void> {
        const prisma = this.prismaService.withTx(tx);

        const merchantIds = Array.from(
            new Set(
                createTransactionDtos.map((transaction) => transaction.merchantId).filter((id): id is string => !!id),
            ),
        );
        const categoryIds = Array.from(
            new Set(
                createTransactionDtos.map((transaction) => transaction.categoryId).filter((id): id is string => !!id),
            ),
        );

        if (merchantIds.length > 0) {
            const ownedMerchants = await prisma.userMerchants.findMany({
                where: {
                    id: {in: merchantIds},
                    user_id: ownerUserId,
                },
                select: {
                    id: true,
                },
            });

            const ownedMerchantIds = new Set(ownedMerchants.map((merchant) => merchant.id));
            const hasMissingMerchant = merchantIds.some((merchantId) => !ownedMerchantIds.has(merchantId));

            if (hasMissingMerchant) throw new NotFoundException("Merchant not found");
        }

        if (categoryIds.length > 0) {
            const ownedCategories = await prisma.userCategories.findMany({
                where: {
                    id: {in: categoryIds},
                    user_id: ownerUserId,
                },
                select: {
                    id: true,
                },
            });

            const ownedCategoryIds = new Set(ownedCategories.map((category) => category.id));
            const hasMissingCategory = categoryIds.some((categoryId) => !ownedCategoryIds.has(categoryId));

            if (hasMissingCategory) throw new NotFoundException("Category not found");
        }
    }

    private buildTransactionSignature(transaction: {amount: number; description: string; date: string | Date}): string {
        const amount = this.toDecimal(transaction.amount);
        const description = transaction.description;
        const date = this.normalizeTransactionDate(transaction.date).toISOString();

        return JSON.stringify([amount, description, date]);
    }

    private async analyzeBulkTransactionsAgainstDatabase(
        user: UserEntity,
        accountId: string,
        createTransactionDtos: CreateTransactionDto[],
        tx?: TxClient,
    ): Promise<BulkAnalysisEntity> {
        const prisma = this.prismaService.withTx(tx);

        const account = await this.accountAccess.assertAccess(user, accountId, "write", tx);
        await this.validateBulkReferencesOwnership(account.user_id, createTransactionDtos, tx);

        if (createTransactionDtos.length === 0) {
            return new BulkAnalysisEntity({
                account: new BulkAnalysisAccountEntity({
                    id: account.id,
                    balance: account.balance,
                }),
                toInsert: [],
                duplicates: [],
            });
        }

        const [categories, merchants] = await this.referenceMatcher.loadEnabledReferencesForUserId(account.user_id, tx);
        const enrichedDtos = createTransactionDtos.map((transaction) => {
            const needsCategory = !transaction.categoryId;
            const needsMerchant = !transaction.merchantId;
            if (!needsCategory && !needsMerchant) return transaction;
            const matchedCategoryId = needsCategory
                ? this.referenceMatcher.findBestMatch(transaction.description, categories)
                : null;
            const matchedMerchantId = needsMerchant
                ? this.referenceMatcher.findBestMatch(transaction.description, merchants)
                : null;
            return {
                ...transaction,
                categoryId: transaction.categoryId ?? matchedCategoryId ?? undefined,
                merchantId: transaction.merchantId ?? matchedMerchantId ?? undefined,
            };
        });

        const dtoTimestamps = enrichedDtos.map((d) => this.normalizeTransactionDate(d.date).getTime());
        const minDate = new Date(Math.min(...dtoTimestamps));
        const maxDate = new Date(Math.max(...dtoTimestamps));

        const existingTransactions = await prisma.transactions.findMany({
            where: {
                account_id: accountId,
                date: {gte: minDate, lte: maxDate},
            },
            select: {
                amount: true,
                description: true,
                date: true,
            },
        });

        const existingSignatures = new Set(
            existingTransactions.map((transaction) =>
                this.buildTransactionSignature({
                    amount: transaction.amount,
                    description: transaction.description,
                    date: transaction.date,
                }),
            ),
        );

        const toInsert: CreateTransactionDto[] = [];
        const duplicates: CreateTransactionDto[] = [];

        for (const transaction of enrichedDtos) {
            const signature = this.buildTransactionSignature(transaction);

            if (existingSignatures.has(signature)) {
                duplicates.push({...transaction});
                continue;
            }

            toInsert.push(transaction);
        }

        return new BulkAnalysisEntity({
            account: new BulkAnalysisAccountEntity({
                id: account.id,
                balance: account.balance,
            }),
            toInsert,
            duplicates,
        });
    }
}
