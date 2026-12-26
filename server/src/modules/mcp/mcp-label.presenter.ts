import {McpLabelMode} from "../../../prisma/generated/enums";
import type {CategoryEntity} from "../accounting/reference/models/entities/category.entity";
import type {MerchantEntity} from "../accounting/reference/models/entities/merchant.entity";
import type {TransactionEntity} from "../accounting/transaction/models/entities/transaction.entity";
import type {RecurringTransactionEntity} from "../accounting/recurring-transaction/models/entities/recurring-transaction.entity";

type Labelled = {merchant?: {name: string} | null; category?: {name: string} | null};

/**
 * Bank labels carry what users least want to hand to an AI provider (names, references, card
 * numbers). Out of FULL mode they never leave: MASKED replaces them with the merchant, else the
 * category, name; NONE drops the field.
 */
export class McpLabelPresenter {
    constructor(readonly mode: McpLabelMode) {}

    get revealsLabels(): boolean {
        return this.mode === McpLabelMode.FULL;
    }

    category(category: CategoryEntity | null | undefined) {
        if (!category) return null;
        return {
            id: category.id,
            ownerId: category.userId,
            name: category.name,
            hexColor: category.hexColor,
            icon: category.icon,
            ...this.keywords(category),
        };
    }

    merchant(merchant: MerchantEntity | null | undefined) {
        if (!merchant) return null;
        return {id: merchant.id, ownerId: merchant.userId, name: merchant.name, ...this.keywords(merchant)};
    }

    transaction(transaction: TransactionEntity) {
        return {
            id: transaction.id,
            accountId: transaction.accountId,
            date: transaction.date,
            amount: transaction.amount,
            ...this.label("description", transaction.description, transaction),
            merchant: this.merchant(transaction.merchant),
            category: this.category(transaction.category),
            isRebalance: transaction.isRebalance,
            inBudget: transaction.inBudget,
            linkedTransactionId: transaction.linkedTransactionId ?? null,
        };
    }

    recurring(recurring: RecurringTransactionEntity) {
        return {
            id: recurring.id,
            accountId: recurring.accountId,
            ...this.label("name", recurring.name, recurring),
            amount: recurring.amount,
            merchant: this.merchant(recurring.merchant),
            category: this.category(recurring.category),
            frequency: recurring.frequency,
            dayOfMonth: recurring.dayOfMonth,
            dayOfWeek: recurring.dayOfWeek,
            monthOfYear: recurring.monthOfYear,
            timezone: recurring.timezone,
            inBudget: recurring.inBudget,
            isEnabled: recurring.isEnabled,
            nextRunAt: recurring.nextRunAt,
            lastRunAt: recurring.lastRunAt,
            isFailing: recurring.isFailing,
        };
    }

    private label<K extends string>(key: K, value: string, row: Labelled): Partial<Record<K, string | null>> {
        switch (this.mode) {
            case McpLabelMode.FULL:
                return {[key]: value} as Record<K, string>;
            case McpLabelMode.MASKED:
                return {[key]: row.merchant?.name ?? row.category?.name ?? null} as Record<K, string | null>;
            default:
                return {};
        }
    }

    /** Keywords are fragments of real labels. */
    private keywords(reference: {keywords: string[]; primaryKeyword: string | null; autoCompleteEnabled: boolean}) {
        if (!this.revealsLabels) return {};
        return {
            keywords: reference.keywords,
            primaryKeyword: reference.primaryKeyword,
            autoCompleteEnabled: reference.autoCompleteEnabled,
        };
    }
}
