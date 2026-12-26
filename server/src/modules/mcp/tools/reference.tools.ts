import {BadRequestException, Injectable} from "@nestjs/common";
import type {McpContext} from "@nestjs/mcp";
import {z} from "zod";
import {ReferenceService} from "../../accounting/reference/reference.service";
import {McpCaller, McpCallerService} from "../mcp-caller.service";
import {assertLabelsRevealed, ReadTool, referenceName, uuid, WriteTool} from "./mcp-tool.decorators";

const scopeInput = z.object({
    accountId: uuid
        .optional()
        .describe("References of this account's owner, to categorize its transactions; the user's own otherwise"),
});
const keywordFields = {
    keywords: z.array(z.string().min(1).max(50)).max(20).optional().describe("Label fragments that auto-match"),
    primaryKeyword: z.string().min(1).max(50).nullable().optional(),
    autoCompleteEnabled: z.boolean().optional(),
};
const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Hex color like #1E88E5");
const icon = z.string().min(1).max(50).describe("Iconify icon name, e.g. iconoir:cart");

const createCategoryInput = z.object({name: referenceName, hexColor, icon, ...keywordFields});
const updateCategoryInput = z.object({
    categoryId: uuid,
    name: referenceName.optional(),
    hexColor: hexColor.optional(),
    icon: icon.optional(),
    ...keywordFields,
});
const createMerchantInput = z.object({name: referenceName, ...keywordFields});
const updateMerchantInput = z.object({merchantId: uuid, name: referenceName.optional(), ...keywordFields});
const deleteCategoryInput = z.object({categoryId: uuid});
const deleteMerchantInput = z.object({merchantId: uuid});

@Injectable()
export class ReferenceTools {
    constructor(
        private readonly callers: McpCallerService,
        private readonly references: ReferenceService,
    ) {}

    @ReadTool({name: "list_categories", title: "List categories", inputSchema: scopeInput})
    async listCategories(input: z.infer<typeof scopeInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        const categories = await this.references.getCategories(caller.user, input.accountId);
        return {categories: categories.map((category) => caller.labels.category(category))};
    }

    @ReadTool({name: "list_merchants", title: "List merchants", inputSchema: scopeInput})
    async listMerchants(input: z.infer<typeof scopeInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        const merchants = await this.references.getMerchants(caller.user, input.accountId);
        return {merchants: merchants.map((merchant) => caller.labels.merchant(merchant))};
    }

    @WriteTool({name: "create_category", title: "Create a category", inputSchema: createCategoryInput})
    async createCategory(input: z.infer<typeof createCategoryInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        this.checkKeywords(caller, input);
        return caller.labels.category(await this.references.createCategory(caller.user, input));
    }

    @WriteTool(
        {name: "update_category", title: "Update a category", inputSchema: updateCategoryInput},
        {idempotent: true},
    )
    async updateCategory(input: z.infer<typeof updateCategoryInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        this.checkKeywords(caller, input);
        const {categoryId, ...dto} = input;
        return caller.labels.category(await this.references.updateCategory(caller.user, categoryId, dto));
    }

    @WriteTool(
        {
            name: "delete_category",
            title: "Delete a category",
            description: "Deletes a category; its transactions become uncategorized and budgets lose its line.",
            inputSchema: deleteCategoryInput,
        },
        {destructive: true, idempotent: true},
    )
    async deleteCategory(input: z.infer<typeof deleteCategoryInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        this.checkUnrestricted(caller);
        await this.references.deleteCategory(caller.user, input.categoryId);
        return {deleted: input.categoryId};
    }

    @WriteTool({name: "create_merchant", title: "Create a merchant", inputSchema: createMerchantInput})
    async createMerchant(input: z.infer<typeof createMerchantInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        this.checkKeywords(caller, input);
        return caller.labels.merchant(await this.references.createMerchant(caller.user, input));
    }

    @WriteTool(
        {name: "update_merchant", title: "Update a merchant", inputSchema: updateMerchantInput},
        {idempotent: true},
    )
    async updateMerchant(input: z.infer<typeof updateMerchantInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        this.checkKeywords(caller, input);
        const {merchantId, ...dto} = input;
        return caller.labels.merchant(await this.references.updateMerchant(caller.user, merchantId, dto));
    }

    @WriteTool(
        {
            name: "delete_merchant",
            title: "Delete a merchant",
            description: "Deletes a merchant; its transactions keep their label but lose the merchant.",
            inputSchema: deleteMerchantInput,
        },
        {destructive: true, idempotent: true},
    )
    async deleteMerchant(input: z.infer<typeof deleteMerchantInput>, context: McpContext) {
        const caller = await this.callers.resolve(context);
        this.checkUnrestricted(caller);
        await this.references.deleteMerchant(caller.user, input.merchantId);
        return {deleted: input.merchantId};
    }

    /** Out of FULL mode the client cannot see the keywords it would overwrite. */
    private checkKeywords(caller: McpCaller, input: {keywords?: string[]; primaryKeyword?: string | null}): void {
        if (input.keywords !== undefined || input.primaryKeyword !== undefined) {
            assertLabelsRevealed(caller, "Setting keywords");
        }
    }

    /** References are shared by every account of the user, including the ones hidden from the client. */
    private checkUnrestricted(caller: McpCaller): void {
        if (caller.auth.accountIds !== null) {
            throw new BadRequestException(
                "This MCP connection is limited to selected accounts and cannot delete categories or merchants",
            );
        }
    }
}
