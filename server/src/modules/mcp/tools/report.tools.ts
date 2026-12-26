import {Injectable} from "@nestjs/common";
import type {McpContext} from "@nestjs/mcp";
import {z} from "zod";
import {ReportService} from "../../accounting/report/report.service";
import {REPORT_RESOLUTIONS} from "../../accounting/report/models/dto/report-filters.dto";
import {McpCallerService} from "../mcp-caller.service";
import {isoDate, ReadTool, uuid} from "./mcp-tool.decorators";

const REPORTS = [
    "kpis",
    "cash_flow",
    "by_category",
    "category_trend",
    "by_merchant",
    "by_account",
    "net_worth",
    "budget_vs_actual",
] as const;

const reportInput = z.object({
    report: z
        .enum(REPORTS)
        .describe(
            "kpis: income, expense, savings rate; cash_flow: income and expense per period; by_category / by_merchant / by_account: breakdowns; category_trend: spending per category per period; net_worth: balance over time; budget_vs_actual: planned versus real per month",
        ),
    startDate: isoDate,
    endDate: isoDate,
    accountIds: z.array(uuid).optional().describe("Every accessible account by default"),
    categoryIds: z.array(uuid).optional(),
    merchantIds: z.array(uuid).optional(),
    includeShared: z.boolean().optional().describe("Include accounts shared with the user"),
    excludeTransfers: z.boolean().optional(),
    includeRebalances: z.boolean().optional(),
    budgeted: z.enum(["all", "budgeted", "unbudgeted"]).optional(),
    resolution: z.enum(REPORT_RESOLUTIONS as [string, ...string[]]).optional(),
    limit: z.number().int().min(1).max(50).optional().describe("by_merchant only"),
});

type ReportInput = z.infer<typeof reportInput>;

@Injectable()
export class ReportTools {
    constructor(
        private readonly callers: McpCallerService,
        private readonly reports: ReportService,
    ) {}

    @ReadTool({
        name: "get_report",
        title: "Financial report",
        description: "Aggregated figures over a period, the same as the Reports page of Flowy.",
        inputSchema: reportInput,
    })
    async report(input: ReportInput, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        const {report, limit, ...rest} = input;
        const filters = rest as Parameters<ReportService["getKpis"]>[1];
        switch (report) {
            case "kpis":
                return this.reports.getKpis(user, filters);
            case "cash_flow":
                return {points: await this.reports.getCashFlow(user, filters)};
            case "by_category":
                return {categories: await this.reports.getByCategory(user, filters)};
            case "category_trend":
                return this.reports.getCategoryTrend(user, filters);
            case "by_merchant":
                return {merchants: await this.reports.getByMerchant(user, {...filters, limit})};
            case "by_account":
                return {accounts: await this.reports.getByAccount(user, filters)};
            case "net_worth":
                return {points: await this.reports.getNetWorth(user, filters)};
            case "budget_vs_actual":
                return {points: await this.reports.getBudgetVsActual(user, filters)};
        }
    }
}
