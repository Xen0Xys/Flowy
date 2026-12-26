import {BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException} from "@nestjs/common";
import {PrismaService, TxClient} from "../../helper/prisma.service";
import {UserEntity} from "../../users/user/models/entities/user.entity";
import {UserCategories, UserMerchants} from "../../../../prisma/generated/client";
import {AuditOperation} from "../../../../prisma/generated/enums";
import {AuditEntry, AuditService} from "../../audit/audit.service";
import {CategoryEntity} from "./models/entities/category.entity";
import {MerchantEntity} from "./models/entities/merchant.entity";
import {CreateCategoryDto} from "./models/dto/create-category.dto";
import {UpdateCategoryDto} from "./models/dto/update-category.dto";
import {CreateMerchantDto} from "./models/dto/create-merchant.dto";
import {UpdateMerchantDto} from "./models/dto/update-merchant.dto";
import {AccountAccessService} from "../account/account-access.service";

function referenceAudit(
    operation: AuditOperation,
    kind: "category" | "merchant",
    before: UserCategories | UserMerchants | null,
    after: UserCategories | UserMerchants | null,
): AuditEntry {
    const row = (after ?? before)!;
    return {
        operation,
        action: `${kind}.${operation.toLowerCase()}`,
        entityType: kind === "category" ? "user_categories" : "user_merchants",
        entityId: row.id,
        accountOwnerId: row.user_id,
        before: before ?? undefined,
        after: after ?? undefined,
    };
}

@Injectable()
export class ReferenceService {
    constructor(
        private readonly prismaService: PrismaService,
        private readonly accountAccess: AccountAccessService,
        private readonly audit: AuditService,
    ) {}

    private async getCategoryOrThrow(user: UserEntity, categoryId: string): Promise<UserCategories> {
        const category = await this.prismaService.userCategories.findUnique({
            where: {
                id: categoryId,
            },
        });

        if (!category) {
            throw new NotFoundException("Category not found");
        }

        if (category.user_id !== user.id) {
            throw new ForbiddenException("You do not have permission to access this category");
        }

        return category;
    }

    private async getMerchantOrThrow(user: UserEntity, merchantId: string): Promise<UserMerchants> {
        const merchant = await this.prismaService.userMerchants.findUnique({
            where: {
                id: merchantId,
            },
        });

        if (!merchant) {
            throw new NotFoundException("Merchant not found");
        }

        if (merchant.user_id !== user.id) {
            throw new ForbiddenException("You do not have permission to access this merchant");
        }

        return merchant;
    }

    private normalizeKeywords(keywords: string[] | undefined): string[] {
        if (!keywords) return [];
        const trimmed = keywords.map((keyword) => keyword.trim()).filter((keyword) => keyword.length > 0);
        const seen = new Set<string>();
        const result: string[] = [];
        for (const keyword of trimmed) {
            const lower = keyword.toLowerCase();
            if (seen.has(lower)) continue;
            seen.add(lower);
            result.push(keyword);
        }
        return result;
    }

    private validatePrimaryKeyword(name: string, keywords: string[], primaryKeyword: string | null | undefined): void {
        if (primaryKeyword === undefined || primaryKeyword === null) return;
        const lower = primaryKeyword.toLowerCase();
        const validValues = [name, ...keywords].map((value) => value.toLowerCase());
        if (!validValues.includes(lower)) {
            throw new BadRequestException("Primary keyword must be the name or one of the keywords");
        }
    }

    private toCategoryEntity(category: UserCategories): CategoryEntity {
        return new CategoryEntity({
            id: category.id,
            userId: category.user_id,
            name: category.name,
            hexColor: category.hex_color,
            icon: category.icon,
            keywords: category.keywords,
            primaryKeyword: category.primary_keyword,
            autoCompleteEnabled: category.auto_complete_enabled,
            createdAt: category.created_at,
            updatedAt: category.updated_at,
        });
    }

    private toMerchantEntity(merchant: UserMerchants): MerchantEntity {
        return new MerchantEntity({
            id: merchant.id,
            userId: merchant.user_id,
            name: merchant.name,
            keywords: merchant.keywords,
            primaryKeyword: merchant.primary_keyword,
            autoCompleteEnabled: merchant.auto_complete_enabled,
            createdAt: merchant.created_at,
            updatedAt: merchant.updated_at,
        });
    }

    async getCategories(user: UserEntity, accountId?: string): Promise<CategoryEntity[]> {
        const scopeUserId = await this.resolveScopeUserId(user, accountId);
        const categories = await this.prismaService.userCategories.findMany({
            where: {
                user_id: scopeUserId,
            },
            orderBy: {
                name: "asc",
            },
        });

        return categories.map((category) => this.toCategoryEntity(category));
    }

    async createCategory(user: UserEntity, body: CreateCategoryDto): Promise<CategoryEntity> {
        const existingCategory = await this.prismaService.userCategories.findFirst({
            where: {
                user_id: user.id,
                name: body.name,
            },
        });

        if (existingCategory) {
            throw new ConflictException("Category already exists");
        }

        const keywords = this.normalizeKeywords(body.keywords);
        this.validatePrimaryKeyword(body.name, keywords, body.primaryKeyword);

        const category = await this.prismaService.$transaction(async (tx) => {
            const created = await tx.userCategories.create({
                data: {
                    user_id: user.id,
                    name: body.name,
                    hex_color: body.hexColor,
                    icon: body.icon,
                    keywords,
                    primary_keyword: body.primaryKeyword ?? null,
                    auto_complete_enabled: body.autoCompleteEnabled ?? true,
                },
            });
            await this.audit.record(tx, referenceAudit(AuditOperation.CREATE, "category", null, created));
            return created;
        });

        return this.toCategoryEntity(category);
    }

    async updateCategory(user: UserEntity, categoryId: string, body: UpdateCategoryDto): Promise<CategoryEntity> {
        const category = await this.getCategoryOrThrow(user, categoryId);

        if (body.name !== undefined && body.name !== category.name) {
            const existingCategory = await this.prismaService.userCategories.findFirst({
                where: {
                    user_id: user.id,
                    name: body.name,
                },
            });

            if (existingCategory) {
                throw new ConflictException("Category already exists");
            }
        }

        const nextName = body.name ?? category.name;
        const nextKeywords = body.keywords !== undefined ? this.normalizeKeywords(body.keywords) : category.keywords;
        const nextPrimaryKeyword = body.primaryKeyword !== undefined ? body.primaryKeyword : category.primary_keyword;
        this.validatePrimaryKeyword(nextName, nextKeywords, nextPrimaryKeyword);

        const updatedCategory = await this.prismaService.$transaction(async (tx) => {
            const updated = await tx.userCategories.update({
                where: {
                    id: categoryId,
                },
                data: {
                    ...(body.name !== undefined ? {name: body.name} : {}),
                    ...(body.hexColor !== undefined ? {hex_color: body.hexColor} : {}),
                    ...(body.icon !== undefined ? {icon: body.icon} : {}),
                    ...(body.keywords !== undefined ? {keywords: nextKeywords} : {}),
                    ...(body.primaryKeyword !== undefined ? {primary_keyword: body.primaryKeyword} : {}),
                    ...(body.autoCompleteEnabled !== undefined ? {auto_complete_enabled: body.autoCompleteEnabled} : {}),
                },
            });
            await this.audit.record(tx, referenceAudit(AuditOperation.UPDATE, "category", category, updated));
            return updated;
        });

        return this.toCategoryEntity(updatedCategory);
    }

    async deleteCategory(user: UserEntity, categoryId: string): Promise<void> {
        const category = await this.getCategoryOrThrow(user, categoryId);

        await this.prismaService.$transaction(async (tx) => {
            const impact = await this.deletionImpact(tx, "category", [categoryId]);
            await tx.userCategories.delete({
                where: {
                    id: categoryId,
                },
            });
            await this.audit.record(tx, {
                ...referenceAudit(AuditOperation.DELETE, "category", category, null),
                metadata: impact.get(category.id),
            });
        });
    }

    async bulkDeleteCategories(user: UserEntity, ids: string[]): Promise<{deletedCount: number}> {
        const uniqueIds = Array.from(new Set(ids));

        return this.prismaService.$transaction(async (tx) => {
            const categories = await tx.userCategories.findMany({
                where: {id: {in: uniqueIds}},
            });

            const found = new Set(categories.map((category) => category.id));
            const missing = uniqueIds.filter((id) => !found.has(id));
            if (missing.length > 0) {
                throw new NotFoundException("Category not found");
            }

            if (categories.some((category) => category.user_id !== user.id)) {
                throw new ForbiddenException("You do not have permission to access this category");
            }

            // BudgetedCategories.category_id cascades on delete. Refuse rather
            // than silently wipe budget lines across every budget; the caller
            // must first detach the categories from any active budget.
            const impacted = await tx.budgetedCategories.findMany({
                where: {category_id: {in: uniqueIds}},
                select: {budget_id: true},
                distinct: ["budget_id"],
            });
            if (impacted.length > 0) {
                throw new ConflictException({
                    message: "One or more categories are used by an active budget",
                    impactedBudgetIds: impacted.map((entry) => entry.budget_id),
                });
            }

            const impact = await this.deletionImpact(tx, "category", uniqueIds);
            const result = await tx.userCategories.deleteMany({
                where: {id: {in: uniqueIds}, user_id: user.id},
            });
            await this.audit.record(
                tx,
                categories.map((category) => ({
                    ...referenceAudit(AuditOperation.DELETE, "category", category, null),
                    metadata: impact.get(category.id),
                })),
            );

            return {deletedCount: result.count};
        });
    }

    async getMerchants(user: UserEntity, accountId?: string): Promise<MerchantEntity[]> {
        const scopeUserId = await this.resolveScopeUserId(user, accountId);
        const merchants = await this.prismaService.userMerchants.findMany({
            where: {
                user_id: scopeUserId,
            },
            orderBy: {
                name: "asc",
            },
        });

        return merchants.map((merchant) => this.toMerchantEntity(merchant));
    }

    private async resolveScopeUserId(user: UserEntity, accountId?: string): Promise<string> {
        if (!accountId) return user.id;
        const account = await this.accountAccess.assertAccess(user, accountId, "read");
        return account.user_id;
    }

    async createMerchant(user: UserEntity, body: CreateMerchantDto): Promise<MerchantEntity> {
        const existingMerchant = await this.prismaService.userMerchants.findFirst({
            where: {
                user_id: user.id,
                name: body.name,
            },
        });

        if (existingMerchant) {
            throw new ConflictException("Merchant already exists");
        }

        const keywords = this.normalizeKeywords(body.keywords);
        this.validatePrimaryKeyword(body.name, keywords, body.primaryKeyword);

        const merchant = await this.prismaService.$transaction(async (tx) => {
            const created = await tx.userMerchants.create({
                data: {
                    user_id: user.id,
                    name: body.name,
                    keywords,
                    primary_keyword: body.primaryKeyword ?? null,
                    auto_complete_enabled: body.autoCompleteEnabled ?? true,
                },
            });
            await this.audit.record(tx, referenceAudit(AuditOperation.CREATE, "merchant", null, created));
            return created;
        });

        return this.toMerchantEntity(merchant);
    }

    async updateMerchant(user: UserEntity, merchantId: string, body: UpdateMerchantDto): Promise<MerchantEntity> {
        const merchant = await this.getMerchantOrThrow(user, merchantId);

        if (body.name !== undefined && body.name !== merchant.name) {
            const existingMerchant = await this.prismaService.userMerchants.findFirst({
                where: {
                    user_id: user.id,
                    name: body.name,
                },
            });

            if (existingMerchant) {
                throw new ConflictException("Merchant already exists");
            }
        }

        const nextName = body.name ?? merchant.name;
        const nextKeywords = body.keywords !== undefined ? this.normalizeKeywords(body.keywords) : merchant.keywords;
        const nextPrimaryKeyword = body.primaryKeyword !== undefined ? body.primaryKeyword : merchant.primary_keyword;
        this.validatePrimaryKeyword(nextName, nextKeywords, nextPrimaryKeyword);

        const updatedMerchant = await this.prismaService.$transaction(async (tx) => {
            const updated = await tx.userMerchants.update({
                where: {
                    id: merchantId,
                },
                data: {
                    ...(body.name !== undefined ? {name: body.name} : {}),
                    ...(body.keywords !== undefined ? {keywords: nextKeywords} : {}),
                    ...(body.primaryKeyword !== undefined ? {primary_keyword: body.primaryKeyword} : {}),
                    ...(body.autoCompleteEnabled !== undefined ? {auto_complete_enabled: body.autoCompleteEnabled} : {}),
                },
            });
            await this.audit.record(tx, referenceAudit(AuditOperation.UPDATE, "merchant", merchant, updated));
            return updated;
        });

        return this.toMerchantEntity(updatedMerchant);
    }

    async deleteMerchant(user: UserEntity, merchantId: string): Promise<void> {
        const merchant = await this.getMerchantOrThrow(user, merchantId);

        await this.prismaService.$transaction(async (tx) => {
            const impact = await this.deletionImpact(tx, "merchant", [merchantId]);
            await tx.userMerchants.delete({
                where: {
                    id: merchantId,
                },
            });
            await this.audit.record(tx, {
                ...referenceAudit(AuditOperation.DELETE, "merchant", merchant, null),
                metadata: impact.get(merchant.id),
            });
        });
    }

    async bulkDeleteMerchants(user: UserEntity, ids: string[]): Promise<{deletedCount: number}> {
        const uniqueIds = Array.from(new Set(ids));

        return this.prismaService.$transaction(async (tx) => {
            const merchants = await tx.userMerchants.findMany({
                where: {id: {in: uniqueIds}},
            });

            const found = new Set(merchants.map((merchant) => merchant.id));
            const missing = uniqueIds.filter((id) => !found.has(id));
            if (missing.length > 0) {
                throw new NotFoundException("Merchant not found");
            }

            if (merchants.some((merchant) => merchant.user_id !== user.id)) {
                throw new ForbiddenException("You do not have permission to access this merchant");
            }

            const impact = await this.deletionImpact(tx, "merchant", uniqueIds);
            const result = await tx.userMerchants.deleteMany({
                where: {id: {in: uniqueIds}, user_id: user.id},
            });
            await this.audit.record(
                tx,
                merchants.map((merchant) => ({
                    ...referenceAudit(AuditOperation.DELETE, "merchant", merchant, null),
                    metadata: impact.get(merchant.id),
                })),
            );

            return {deletedCount: result.count};
        });
    }

    /** Rows each delete detaches (`SetNull`) or removes (cascade), by reference id, for a manual rollback. */
    private async deletionImpact(
        tx: TxClient,
        kind: "category" | "merchant",
        ids: string[],
    ): Promise<Map<string, Record<string, unknown>>> {
        const column = kind === "category" ? "category_id" : "merchant_id";
        const transactions = await tx.transactions.findMany({
            where: {[column]: {in: ids}},
            select: {id: true, [column]: true},
        });
        const recurring = await tx.recurringTransactions.findMany({
            where: {[column]: {in: ids}},
            select: {id: true, [column]: true},
        });
        const budgetedCategories =
            kind === "category" ? await tx.budgetedCategories.findMany({where: {category_id: {in: ids}}}) : [];
        const impact = new Map(
            ids.map((id) => [
                id,
                {transactions: [] as object[], recurring: [] as object[], budgetedCategories: [] as object[]},
            ]),
        );
        const referenceOf = (row: object) => impact.get((row as Record<string, string>)[column]);
        for (const row of transactions) referenceOf(row)?.transactions.push(row);
        for (const row of recurring) referenceOf(row)?.recurring.push(row);
        for (const row of budgetedCategories) referenceOf(row)?.budgetedCategories.push(row);
        return impact;
    }
}
