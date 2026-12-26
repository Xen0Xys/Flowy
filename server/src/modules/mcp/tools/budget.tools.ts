import {Injectable} from "@nestjs/common";
import type {McpContext} from "@nestjs/mcp";
import {z} from "zod";
import {BudgetService} from "../../accounting/budget/budget.service";
import {McpCallerService} from "../mcp-caller.service";
import {money, ReadTool, uuid, WriteTool} from "./mcp-tool.decorators";

const month = z.number().int().min(1).max(12);
const year = z.number().int().min(1).max(9999);
const positive = money.refine((value) => value >= 0.01, "Must be at least 0.01");
const categories = z
    .array(z.object({categoryId: uuid, amount: positive}))
    .describe("Planned spending per category, each category once");

const periodInput = z.object({year, month});
const budgetInput = z.object({budgetId: uuid});
const createInput = z.object({
    name: z.string().min(1).max(50).optional(),
    year,
    month,
    budgetedIncome: positive,
    categories: categories.min(1),
    accountIds: z.array(uuid).min(1).describe("Accounts whose transactions count against the budget"),
});
const updateInput = z.object({
    budgetId: uuid,
    name: z.string().max(50).nullable().optional(),
    year: year.optional(),
    month: month.optional(),
    budgetedIncome: positive.optional(),
    categories: categories.optional().describe("Replaces every planned category"),
    accountIds: z.array(uuid).min(1).optional().describe("Only the budget owner can change them"),
});

@Injectable()
export class BudgetTools {
    constructor(
        private readonly callers: McpCallerService,
        private readonly budgets: BudgetService,
    ) {}

    @ReadTool({name: "list_budgets", title: "List budgets of a month", inputSchema: periodInput})
    async list(input: z.infer<typeof periodInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        return {budgets: await this.budgets.getBudgetsByPeriod(user, input.year, input.month)};
    }

    @ReadTool({name: "get_budget", title: "Get a budget", inputSchema: budgetInput})
    async get(input: z.infer<typeof budgetInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        return this.budgets.getBudgetById(user, input.budgetId);
    }

    @ReadTool({
        name: "get_budget_spending",
        title: "Budget spending",
        description: "Spent versus planned, in total and per category, for a budget's month and accounts.",
        inputSchema: budgetInput,
    })
    async spending(input: z.infer<typeof budgetInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        return this.budgets.getSpending(user, input.budgetId);
    }

    @WriteTool({name: "create_budget", title: "Create a budget", inputSchema: createInput})
    async create(input: z.infer<typeof createInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        return this.budgets.createBudget(user, input);
    }

    @WriteTool({name: "update_budget", title: "Update a budget", inputSchema: updateInput}, {idempotent: true})
    async update(input: z.infer<typeof updateInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        const {budgetId, ...dto} = input;
        return this.budgets.updateBudget(user, budgetId, dto);
    }

    @WriteTool(
        {name: "delete_budget", title: "Delete a budget", inputSchema: budgetInput},
        {destructive: true, idempotent: true},
    )
    async delete(input: z.infer<typeof budgetInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        await this.budgets.deleteBudget(user, input.budgetId);
        return {deleted: input.budgetId};
    }
}
