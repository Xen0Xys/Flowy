import {Injectable} from "@nestjs/common";
import type {McpContext} from "@nestjs/mcp";
import {z} from "zod";
import {RecurrenceFrequency} from "../../../../prisma/generated/enums";
import {RecurringTransactionService} from "../../accounting/recurring-transaction/recurring-transaction.service";
import {McpCallerService} from "../mcp-caller.service";
import {assertLabelsRevealed, money, pagination, ReadTool, uuid, WriteTool} from "./mcp-tool.decorators";

const MONTH_BASED = new Set<RecurrenceFrequency>([
    RecurrenceFrequency.BIMONTHLY,
    RecurrenceFrequency.QUARTERLY,
    RecurrenceFrequency.SEMIANNUAL,
    RecurrenceFrequency.YEARLY,
]);

const schedule = {
    dayOfMonth: z.number().int().min(1).max(31).describe("Every frequency but WEEKLY; clamped to short months"),
    dayOfWeek: z.number().int().min(0).max(6).describe("WEEKLY only, 0 is Sunday"),
    monthOfYear: z.number().int().min(1).max(12).describe("First month, for BIMONTHLY, QUARTERLY, SEMIANNUAL, YEARLY"),
};
const timezone = z.string().min(1).max(64).describe("IANA time zone, e.g. Europe/Paris");
const name = z.string().min(1).max(255);
const amount = money.refine((value) => value !== 0, "Must not be zero").describe("Negative for an expense");

const listInput = z.object({accountId: uuid.optional(), enabled: z.boolean().optional()});
const idInput = z.object({recurringTransactionId: uuid});
const executionsInput = z.object({recurringTransactionId: uuid, ...pagination});
const calendarInput = z.object({year: z.number().int().min(1).max(9999), month: z.number().int().min(1).max(12)});
const createInput = z
    .object({
        accountId: uuid,
        name,
        amount,
        merchantId: uuid.optional(),
        categoryId: uuid.optional(),
        frequency: z.enum(RecurrenceFrequency),
        dayOfMonth: schedule.dayOfMonth.optional(),
        dayOfWeek: schedule.dayOfWeek.optional(),
        monthOfYear: schedule.monthOfYear.optional(),
        timezone,
        inBudget: z.boolean().default(true),
        isEnabled: z.boolean().optional(),
    })
    .superRefine((input, ctx) => {
        const weekly = input.frequency === RecurrenceFrequency.WEEKLY;
        if (weekly && input.dayOfWeek === undefined) {
            ctx.addIssue({code: "custom", path: ["dayOfWeek"], message: "Required for WEEKLY"});
        }
        if (!weekly && input.dayOfMonth === undefined) {
            ctx.addIssue({code: "custom", path: ["dayOfMonth"], message: "Required unless WEEKLY"});
        }
        if (MONTH_BASED.has(input.frequency) && input.monthOfYear === undefined) {
            ctx.addIssue({code: "custom", path: ["monthOfYear"], message: `Required for ${input.frequency}`});
        }
    });
const updateInput = z.object({
    recurringTransactionId: uuid,
    accountId: uuid.optional(),
    name: name.optional(),
    amount: amount.optional(),
    merchantId: uuid.nullable().optional(),
    categoryId: uuid.nullable().optional(),
    frequency: z.enum(RecurrenceFrequency).optional(),
    dayOfMonth: schedule.dayOfMonth.nullable().optional(),
    dayOfWeek: schedule.dayOfWeek.nullable().optional(),
    monthOfYear: schedule.monthOfYear.nullable().optional(),
    timezone: timezone.optional(),
    inBudget: z.boolean().optional(),
    isEnabled: z.boolean().optional().describe("false pauses it"),
});

@Injectable()
export class RecurringTools {
    constructor(
        private readonly callers: McpCallerService,
        private readonly recurring: RecurringTransactionService,
    ) {}

    @ReadTool({
        name: "list_recurring_transactions",
        title: "List recurring transactions",
        description: "Scheduled transactions Flowy adds automatically, with their next run.",
        inputSchema: listInput,
    })
    async list(input: z.infer<typeof listInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        const items = await this.recurring.list(caller.user, {
            accountId: input.accountId,
            enabled: input.enabled === undefined ? undefined : input.enabled ? "true" : "false",
        });
        return {recurringTransactions: items.map((item) => caller.labels.recurring(item))};
    }

    @ReadTool({name: "get_recurring_transaction", title: "Get a recurring transaction", inputSchema: idInput})
    async get(input: z.infer<typeof idInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        return caller.labels.recurring(await this.recurring.getById(caller.user, input.recurringTransactionId));
    }

    @ReadTool({
        name: "list_recurring_executions",
        title: "Recurring transaction runs",
        description: "Past runs of a recurring transaction, successful or failed.",
        inputSchema: executionsInput,
    })
    async executions(input: z.infer<typeof executionsInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        return this.recurring.listExecutions(user, input.recurringTransactionId, {
            page: input.page,
            pageSize: input.pageSize,
        });
    }

    @ReadTool({
        name: "get_recurring_calendar",
        title: "Recurring calendar",
        description: "Occurrences of the recurring transactions in a month.",
        inputSchema: calendarInput,
    })
    async calendar(input: z.infer<typeof calendarInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        const calendar = await this.recurring.getCalendar(caller.user, input);
        return {
            ...calendar,
            recurringTransactions: calendar.recurringTransactions.map((item) => caller.labels.recurring(item)),
        };
    }

    @WriteTool({
        name: "create_recurring_transaction",
        title: "Schedule a recurring transaction",
        inputSchema: createInput,
    })
    async create(input: z.infer<typeof createInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        const {accountId, ...dto} = input;
        return caller.labels.recurring(await this.recurring.create(caller.user, accountId, dto));
    }

    @WriteTool(
        {name: "update_recurring_transaction", title: "Update a recurring transaction", inputSchema: updateInput},
        {idempotent: true},
    )
    async update(input: z.infer<typeof updateInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        // Out of FULL mode the client reads the merchant name there, and could write it back.
        if (input.name !== undefined) assertLabelsRevealed(caller, "Changing the name");
        const {recurringTransactionId, ...dto} = input;
        return caller.labels.recurring(await this.recurring.update(caller.user, recurringTransactionId, dto));
    }

    @WriteTool(
        {
            name: "delete_recurring_transaction",
            title: "Delete a recurring transaction",
            description: "Stops and deletes the schedule; transactions it already added stay.",
            inputSchema: idInput,
        },
        {destructive: true, idempotent: true},
    )
    async delete(input: z.infer<typeof idInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        await this.recurring.delete(user, input.recurringTransactionId);
        return {deleted: input.recurringTransactionId};
    }
}
