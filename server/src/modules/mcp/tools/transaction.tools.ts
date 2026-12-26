import {Injectable} from "@nestjs/common";
import type {McpContext} from "@nestjs/mcp";
import {z} from "zod";
import {TransactionService} from "../../accounting/transaction/transaction.service";
import {TransferService} from "../../accounting/transfer/transfer.service";
import {
    SearchTransactionsDto,
    TransactionFiltersDto,
    TransactionSearchRebalance,
    TransactionSearchType,
    TransactionSortBy,
    TransactionSortOrder,
} from "../../accounting/transaction/models/dto/search-transactions.dto";
import {McpCaller, McpCallerService} from "../mcp-caller.service";
import {assertLabelsRevealed, isoDate, money, pagination, ReadTool, uuid, WriteTool} from "./mcp-tool.decorators";

const filters = {
    search: z.string().trim().min(1).max(255).optional().describe("Text searched in transaction labels"),
    type: z.enum(TransactionSearchType).optional(),
    accountId: uuid.optional(),
    categoryId: z
        .union([uuid, z.literal("none")])
        .optional()
        .describe('A category id, or "none" for uncategorized'),
    merchantId: uuid.optional(),
    rebalance: z.enum(TransactionSearchRebalance).optional().describe("Balance corrections: all, only or exclude"),
    startDate: isoDate.optional(),
    endDate: isoDate.optional(),
};

const searchInput = z.object({
    ...filters,
    sortBy: z.enum(TransactionSortBy).optional(),
    sortOrder: z.enum(TransactionSortOrder).optional(),
    ...pagination,
});
const summaryInput = z.object(filters);
const getInput = z.object({transactionId: uuid});
const suggestInput = z.object({
    description: z.string().min(1).max(255),
    accountId: uuid.describe("Account the transaction belongs to: suggestions come from its owner's references"),
});
const label = z.string().min(1).max(255);
const createInput = z.object({
    accountId: uuid,
    amount: money.refine((value) => value !== 0, "Must not be zero").describe("Negative for an expense"),
    description: label,
    date: isoDate,
    merchantId: uuid.optional(),
    categoryId: uuid.optional(),
    isRebalance: z.boolean().optional().describe("A balance correction rather than a real movement"),
    inBudget: z.boolean().default(true),
});
const updateInput = z.object({
    transactionId: uuid,
    amount: money.optional(),
    description: label.optional(),
    date: isoDate.optional(),
    merchantId: uuid.nullable().optional().describe("null removes the merchant"),
    categoryId: uuid.nullable().optional().describe("null removes the category"),
    isRebalance: z.boolean().optional(),
    inBudget: z.boolean().optional(),
});
const deleteInput = z.object({
    transactionId: uuid,
    keepLinkedTransaction: z
        .boolean()
        .default(false)
        .describe("For a transfer: keep the other side as a plain transaction instead of deleting it"),
});
const transferInput = z.object({
    debitAccountId: uuid,
    creditAccountId: uuid,
    amount: money.refine((value) => value > 0, "Must be positive"),
    description: label,
    date: isoDate,
    inBudget: z.boolean().default(false),
});
const linkInput = z.object({transactionId1: uuid, transactionId2: uuid});
const unlinkInput = z.object({transactionId: uuid});

@Injectable()
export class TransactionTools {
    constructor(
        private readonly callers: McpCallerService,
        private readonly transactions: TransactionService,
        private readonly transfers: TransferService,
    ) {}

    @ReadTool({
        name: "search_transactions",
        title: "Search transactions",
        description:
            "Transactions of the accessible accounts, filtered and paginated, newest first by default. Labels may be masked or absent depending on the user's privacy settings; text search then is unavailable.",
        inputSchema: searchInput,
    })
    async search(input: z.infer<typeof searchInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        this.checkFilters(caller, input);
        const result = await this.transactions.searchTransactions(caller.user, input as SearchTransactionsDto);
        return {...result, items: result.items.map((item) => caller.labels.transaction(item))};
    }

    @ReadTool({
        name: "get_transactions_summary",
        title: "Summarize transactions",
        description: "Count, income, expense and net of the transactions matching the filters.",
        inputSchema: summaryInput,
    })
    async summary(input: z.infer<typeof summaryInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        this.checkFilters(caller, input);
        return this.transactions.getTransactionsSummary(caller.user, input as TransactionFiltersDto);
    }

    @ReadTool({name: "get_transaction", title: "Get a transaction", inputSchema: getInput})
    async get(input: z.infer<typeof getInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        return caller.labels.transaction(await this.transactions.getTransactionById(caller.user, input.transactionId));
    }

    @ReadTool({
        name: "suggest_references",
        title: "Suggest category and merchant",
        description: "Category and merchant the user's keyword rules match for a transaction label.",
        inputSchema: suggestInput,
    })
    async suggest(input: z.infer<typeof suggestInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        return this.transactions.suggestReferences(caller.user, input.description, input.accountId);
    }

    @WriteTool({
        name: "create_transaction",
        title: "Add a transaction",
        description: "Adds a transaction to an account and updates its balance.",
        inputSchema: createInput,
    })
    async create(input: z.infer<typeof createInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        const {accountId, ...dto} = input;
        return caller.labels.transaction(await this.transactions.addTransactions(caller.user, accountId, dto));
    }

    @WriteTool(
        {
            name: "update_transaction",
            title: "Update a transaction",
            description:
                "Changes a transaction; the account balance follows. Changes to a transfer apply to both sides.",
            inputSchema: updateInput,
        },
        {idempotent: true},
    )
    async update(input: z.infer<typeof updateInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        // Out of FULL mode the client reads the merchant name there, and could write it back.
        if (input.description !== undefined) assertLabelsRevealed(caller, "Changing the label");
        const {transactionId, ...dto} = input;
        return caller.labels.transaction(await this.transactions.updateTransaction(caller.user, transactionId, dto));
    }

    @WriteTool(
        {
            name: "delete_transaction",
            title: "Delete a transaction",
            description: "Deletes a transaction and reverts its effect on the balance.",
            inputSchema: deleteInput,
        },
        {destructive: true, idempotent: true},
    )
    async delete(input: z.infer<typeof deleteInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        await this.transactions.deleteTransaction(caller.user, input.transactionId, {
            keepLinkedTransaction: String(input.keepLinkedTransaction),
        });
        return {deleted: input.transactionId};
    }

    @WriteTool({
        name: "create_transfer",
        title: "Transfer between accounts",
        description: "Moves money from one account to another as two linked transactions.",
        inputSchema: transferInput,
    })
    async createTransfer(input: z.infer<typeof transferInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        const created = await this.transfers.createTransfer(caller.user, input);
        return {transactions: created.map((item) => caller.labels.transaction(item))};
    }

    @WriteTool(
        {
            name: "link_transfer",
            title: "Link two transactions as a transfer",
            description: "Marks an expense and an income of the same amount on two accounts as one transfer.",
            inputSchema: linkInput,
        },
        {idempotent: true},
    )
    async link(input: z.infer<typeof linkInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        const linked = await this.transfers.linkTransactions(caller.user, input.transactionId1, input.transactionId2);
        return {transactions: linked.map((item) => caller.labels.transaction(item))};
    }

    @WriteTool(
        {
            name: "unlink_transfer",
            title: "Unlink a transfer",
            description: "Turns a transfer back into two independent transactions.",
            inputSchema: unlinkInput,
        },
        {idempotent: true},
    )
    async unlink(input: z.infer<typeof unlinkInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        const unlinked = await this.transfers.unlinkTransfer(caller.user, input.transactionId);
        return {transactions: unlinked.map((item) => caller.labels.transaction(item))};
    }

    private checkFilters(caller: McpCaller, input: {search?: string; sortBy?: TransactionSortBy}): void {
        if (input.search) assertLabelsRevealed(caller, "Text search");
        if (input.sortBy === TransactionSortBy.DESCRIPTION) assertLabelsRevealed(caller, "Sorting by label");
    }
}
