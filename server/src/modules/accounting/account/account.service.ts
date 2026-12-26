import {LONG_TRANSACTION, PrismaService} from "../../helper/prisma.service";
import {BadRequestException, ForbiddenException, Injectable, Logger, OnModuleInit} from "@nestjs/common";
import {AccountTypes, AuditOperation} from "../../../../prisma/generated/enums";
import {UserEntity} from "../../users/user/models/entities/user.entity";
import {UserService} from "../../users/user/user.service";
import {AccountEntity} from "./models/entities/account.entity";
import {Accounts} from "../../../../prisma/generated/client";
import {UpdateAccountDto} from "./models/dto/update-account.dto";
import {AccessLevel, AccountAccessService} from "./account-access.service";
import {AuditEntry, AuditService} from "../../audit/audit.service";

function accountAudit(
    operation: AuditOperation,
    action: string,
    before: Accounts | null,
    after: Accounts | null,
): AuditEntry {
    const row = (after ?? before)!;
    return {
        operation,
        action,
        entityType: "accounts",
        entityId: row.id,
        accountId: row.id,
        accountOwnerId: row.user_id,
        before: before ?? undefined,
        after: after ?? undefined,
    };
}

function rebalanceAudit(account: Accounts, transaction: {id: string}): AuditEntry {
    return {
        operation: AuditOperation.CREATE,
        action: "transaction.create",
        entityType: "transactions",
        entityId: transaction.id,
        accountId: account.id,
        accountOwnerId: account.user_id,
        after: transaction,
    };
}

@Injectable()
export class AccountService implements OnModuleInit {
    private readonly logger = new Logger("AccountService");

    constructor(
        private readonly prismaService: PrismaService,
        private readonly accountAccess: AccountAccessService,
        private readonly userService: UserService,
        private readonly audit: AuditService,
    ) {}

    async onModuleInit() {
        await this.checkIntegrity();
    }

    toDecimal(nb: number): number {
        // Return the number with 2 decimals
        return Math.round(nb * 100) / 100;
    }

    toAccountEntity(account: Accounts, ownerUsername: string, access: AccessLevel = "owner", sharesCount = 0) {
        return new AccountEntity({
            id: account.id,
            ownerId: account.user_id,
            ownerUsername,
            name: account.name,
            balance: account.balance,
            type: account.type,
            access,
            sharesCount,
            createdAt: account.created_at,
            updatedAt: account.updated_at,
        });
    }

    async checkIntegrity() {
        // For each account, check all transactions for balance mismatch, and fix it.
        const accounts = await this.prismaService.accounts.findMany();
        const transactions = await this.prismaService.transactions.findMany();

        this.logger.log(
            `Starting integrity check for ${accounts.length} account(s) and ${transactions.length} transaction(s)`,
        );

        const expectedBalanceByAccount = new Map<string, number>();
        for (const transaction of transactions) {
            const currentSum = expectedBalanceByAccount.get(transaction.account_id) ?? 0;
            expectedBalanceByAccount.set(transaction.account_id, currentSum + transaction.amount);
        }

        const EPSILON = 0.000001;
        const results: Array<{status: "valid" | "fixed" | "error"}> = [];
        for (const account of accounts) {
            try {
                const expectedBalance = this.toDecimal(expectedBalanceByAccount.get(account.id) ?? 0);
                const hasMismatch = Math.abs(account.balance - expectedBalance) > EPSILON;

                if (!hasMismatch) {
                    results.push({status: "valid"});
                    continue;
                }

                this.logger.warn(
                    `Integrity mismatch on account ${account.id} (${account.name}): current=${account.balance}, expected=${expectedBalance}. Applying fix.`,
                );

                // oxlint-disable-next-line no-await-in-loop
                await this.prismaService.$transaction(async (tx) => {
                    const fixed = await tx.accounts.update({
                        where: {
                            id: account.id,
                        },
                        data: {
                            balance: expectedBalance,
                        },
                    });
                    await this.audit.record(
                        tx,
                        accountAudit(AuditOperation.UPDATE, "account.integrity_fix", account, fixed),
                    );
                });

                this.logger.log(
                    `Integrity fix applied on account ${account.id}: ${account.balance} -> ${expectedBalance}`,
                );
                results.push({status: "fixed"});
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error);
                this.logger.error(`Integrity check failed for account ${account.id}: ${message}`);
                results.push({status: "error"});
            }
        }

        const fixedCount = results.filter((result) => result.status === "fixed").length;
        const validCount = results.filter((result) => result.status === "valid").length;
        const errorCount = results.filter((result) => result.status === "error").length;

        this.logger.log(`Integrity check completed: valid=${validCount}, fixed=${fixedCount}, errors=${errorCount}`);
    }

    async createAccount(
        user: UserEntity,
        name: string,
        accountType: AccountTypes,
        balance?: number,
    ): Promise<AccountEntity> {
        const account: Accounts = await this.prismaService.$transaction(async (tx) => {
            const created = await tx.accounts.create({
                data: {
                    user_id: user.id,
                    name,
                    balance: this.toDecimal(balance || 0),
                    type: accountType,
                },
            });
            const entries: AuditEntry[] = [accountAudit(AuditOperation.CREATE, "account.create", null, created)];
            if (balance) {
                const rebalance = await tx.transactions.create({
                    data: {
                        account_id: created.id,
                        amount: balance,
                        description: "Account rebalance adjustment",
                        is_rebalance: true,
                        in_budget: false,
                    },
                });
                entries.push(rebalanceAudit(created, rebalance));
            }
            await this.audit.record(tx, entries);
            return created;
        });
        return this.toAccountEntity(account, user.username);
    }

    async getAccounts(user: UserEntity): Promise<AccountEntity[]> {
        const [owned, shared] = await Promise.all([
            this.prismaService.accounts.findMany({
                where: {user_id: user.id},
                include: {_count: {select: {shares: true}}},
            }),
            this.prismaService.accountShares.findMany({
                where: {shared_with_id: user.id},
                include: {
                    account: {
                        include: {
                            _count: {select: {shares: true}},
                            user: {select: {username: true}},
                        },
                    },
                },
            }),
        ]);
        const ownedEntities = owned.map(({_count, ...account}) =>
            this.toAccountEntity(account, user.username, "owner", _count.shares),
        );
        const sharedEntities = shared.map(({account, permission}) => {
            const {_count, user: owner, ...rest} = account;
            return this.toAccountEntity(rest, owner.username, permission === "WRITE" ? "write" : "read", _count.shares);
        });
        return this.accountAccess.filterToScope([...ownedEntities, ...sharedEntities], (account) => account.id);
    }

    async getAccount(user: UserEntity, id: string): Promise<AccountEntity> {
        const account = await this.accountAccess.assertAccess(user, id, "read");
        const [level, sharesCount, owner] = await Promise.all([
            this.accountAccess.getAccessLevel(user, id),
            this.prismaService.accountShares.count({where: {account_id: id}}),
            account.user_id === user.id
                ? Promise.resolve({username: user.username})
                : this.prismaService.users.findUniqueOrThrow({
                      where: {id: account.user_id},
                      select: {username: true},
                  }),
        ]);
        return this.toAccountEntity(account, owner.username, level ?? "read", sharesCount);
    }

    async deleteAccount(user: UserEntity, accountId: string, currentPassword: string): Promise<void> {
        // Owner-only: sharing does not grant delete capability.
        const account = await this.accountAccess.assertAccess(user, accountId, "read");
        if (account.user_id !== user.id) {
            throw new ForbiddenException("You do not have permission to delete this account");
        }
        await this.userService.verifyPassword(user, currentPassword);
        await this.prismaService.$transaction(async (tx) => {
            // Everything the cascade removes, so the account can be rebuilt from the audit trail.
            const transactions = await tx.transactions.findMany({where: {account_id: accountId}});
            const transfers = await tx.transfers.findMany({
                where: {
                    OR: [{debit_transaction: {account_id: accountId}}, {credit_transaction: {account_id: accountId}}],
                },
            });
            const shares = await tx.accountShares.findMany({where: {account_id: accountId}});
            const recurring = await tx.recurringTransactions.findMany({where: {account_id: accountId}});
            const executions = await tx.recurringTransactionExecutions.findMany({
                where: {recurring_transaction: {account_id: accountId}},
            });
            const budgetLinks = await tx.budgetAccounts.findMany({where: {account_id: accountId}});
            const deleted = await tx.accounts.delete({where: {id: accountId}});
            // Scope to the caller: only sweep the caller's own budgets that lost
            // their entire account scope. A DB-wide `none: {}` would delete
            // orphan budgets across every tenant.
            const orphanBudgets = await tx.budgets.findMany({
                where: {user_id: user.id, accounts: {none: {}}},
                include: {budgeted_categories: true},
            });
            await tx.budgets.deleteMany({where: {id: {in: orphanBudgets.map((budget) => budget.id)}}});
            await this.audit.record(tx, {
                ...accountAudit(AuditOperation.DELETE, "account.delete", deleted, null),
                metadata: {transactions, transfers, shares, recurring, executions, budgetLinks, orphanBudgets},
            });
        }, LONG_TRANSACTION);
    }

    async updateAccount(user: UserEntity, accountId: string, body: UpdateAccountDto): Promise<AccountEntity> {
        // Owner-only: sharing does not grant edit on the account itself (name/type/balance/in_budget).
        const account = await this.accountAccess.assertAccess(user, accountId, "read");
        if (account.user_id !== user.id) {
            throw new ForbiddenException("You do not have permission to update this account");
        }

        const data: Partial<Pick<Accounts, "name" | "type" | "balance">> = {};
        if (body.name !== undefined) data.name = body.name;
        if (body.type !== undefined) data.type = body.type;

        const hasBalanceUpdate = body.balance !== undefined;
        const targetBalance = hasBalanceUpdate ? this.toDecimal(body.balance as number) : account.balance;
        const rebalanceAmount = this.toDecimal(targetBalance - account.balance);

        if (hasBalanceUpdate) data.balance = targetBalance;

        const updatedAccount = await this.prismaService.$transaction(async (tx) => {
            const updated = await tx.accounts.update({
                where: {
                    id: accountId,
                },
                data,
                include: {_count: {select: {shares: true}}},
            });

            const {_count: _shares, ...updatedRow} = updated;
            const entries: AuditEntry[] = [accountAudit(AuditOperation.UPDATE, "account.update", account, updatedRow)];
            if (hasBalanceUpdate && rebalanceAmount !== 0) {
                const rebalance = await tx.transactions.create({
                    data: {
                        account_id: accountId,
                        amount: rebalanceAmount,
                        description: "Account rebalance adjustment",
                        is_rebalance: true,
                        in_budget: false,
                    },
                });
                entries.push(rebalanceAudit(updatedRow, rebalance));
            }
            await this.audit.record(tx, entries);

            return updated;
        });

        const {_count, ...updated} = updatedAccount;
        return this.toAccountEntity(updated, user.username, "owner", _count.shares);
    }

    async getAccountBalanceEvolution(
        user: UserEntity,
        accountId: string,
        startDate: string,
        endDate: string,
        options?: {
            skipAccessCheck?: boolean;
            resolution?: "day" | "month";
            preloaded?: {
                createdAt: Date;
                transactions: {date: Date; amount: number}[];
                balanceBeforeStart: number;
            };
        },
    ): Promise<Array<{date: Date; balance: number}>> {
        // `preloaded` lets internal callers hand over pre-fetched data so
        // callers doing this per account (e.g. net worth) can batch the
        // underlying queries and avoid an N+1.
        const account = options?.preloaded
            ? {id: accountId, created_at: options.preloaded.createdAt}
            : options?.skipAccessCheck
              ? await this.prismaService.accounts.findUniqueOrThrow({
                    where: {id: accountId},
                    select: {id: true, created_at: true},
                })
              : await this.accountAccess.assertAccess(user, accountId, "read");

        const start = new Date(startDate);
        const end = new Date(endDate);

        if (start > end) {
            throw new BadRequestException("startDate must be before endDate");
        }

        const transactions =
            options?.preloaded?.transactions ??
            (await this.prismaService.transactions.findMany({
                where: {
                    account_id: accountId,
                    date: {
                        gte: start,
                        lte: end,
                    },
                },
                orderBy: {
                    date: "asc",
                },
            }));

        const balanceBeforeStart =
            options?.preloaded !== undefined
                ? options.preloaded.balanceBeforeStart
                : ((
                      await this.prismaService.transactions.aggregate({
                          where: {
                              account_id: accountId,
                              date: {
                                  lt: start,
                              },
                          },
                          _sum: {
                              amount: true,
                          },
                      })
                  )._sum.amount ?? 0);

        let runningBalance = this.toDecimal(balanceBeforeStart);

        const transactionsByDate = new Map<string, number>();
        for (const t of transactions) {
            const dateStr = t.date.toISOString().split("T")[0];
            const currentAmount = transactionsByDate.get(dateStr) || 0;
            transactionsByDate.set(dateStr, currentAmount + t.amount);
        }

        const evolution: Array<{date: Date; balance: number}> = [];

        let actualStart = new Date(start);
        if (actualStart.getFullYear() === 2000) {
            const firstTx = await this.prismaService.transactions.findFirst({
                where: {account_id: accountId},
                orderBy: {date: "asc"},
            });
            const earliestDate = firstTx && firstTx.date < account.created_at ? firstTx.date : account.created_at;

            if (actualStart < earliestDate) {
                actualStart = new Date(earliestDate);
            }
        }

        if (actualStart > end) {
            actualStart = new Date(end);
        }

        const currentDate = new Date(actualStart);
        currentDate.setUTCHours(0, 0, 0, 0);
        const endDay = new Date(end);
        endDay.setUTCHours(0, 0, 0, 0);

        if (currentDate > endDay) {
            evolution.push({
                date: new Date(endDay),
                balance: runningBalance,
            });
            return evolution;
        }

        const monthly = options?.resolution === "month";

        // oxlint-disable-next-line no-unmodified-loop-condition
        while (currentDate <= endDay) {
            const dateStr = currentDate.toISOString().split("T")[0];
            if (transactionsByDate.has(dateStr)) {
                runningBalance = this.toDecimal(runningBalance + transactionsByDate.get(dateStr)!);
            }
            const isLastDayOfMonth =
                currentDate.getUTCMonth() !== new Date(currentDate.getTime() + 24 * 60 * 60 * 1000).getUTCMonth();
            const isLastDayOfRange = currentDate.getTime() === endDay.getTime();
            if (!monthly || isLastDayOfMonth || isLastDayOfRange) {
                evolution.push({
                    date: new Date(currentDate),
                    balance: runningBalance,
                });
            }
            currentDate.setUTCDate(currentDate.getUTCDate() + 1);
        }

        return evolution;
    }
}
