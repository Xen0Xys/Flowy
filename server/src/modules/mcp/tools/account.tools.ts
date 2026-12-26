import {BadRequestException, Injectable} from "@nestjs/common";
import type {McpContext} from "@nestjs/mcp";
import {z} from "zod";
import {AccountTypes} from "../../../../prisma/generated/enums";
import {AccountService} from "../../accounting/account/account.service";
import {McpCallerService} from "../mcp-caller.service";
import {isoDate, money, ReadTool, uuid, WriteTool} from "./mcp-tool.decorators";

const accountName = z
    .string()
    .min(3)
    .max(50)
    .regex(/^[\p{L}\p{N}\s\-'&.,()]+$/u, "Letters, digits, spaces and - ' & . , ( ) only");

const getAccountInput = z.object({accountId: uuid});
const balanceHistoryInput = z.object({accountId: uuid, startDate: isoDate, endDate: isoDate});
const createAccountInput = z.object({
    name: accountName,
    type: z.enum(AccountTypes),
    balance: money.optional().describe("Opening balance, 0 by default"),
});
const updateAccountInput = z.object({
    accountId: uuid,
    name: accountName.optional(),
    type: z.enum(AccountTypes).optional(),
    balance: money.optional().describe("New balance; Flowy records the difference as a rebalance transaction"),
});

@Injectable()
export class AccountTools {
    constructor(
        private readonly callers: McpCallerService,
        private readonly accounts: AccountService,
    ) {}

    @ReadTool({
        name: "list_accounts",
        title: "List accounts",
        description:
            "Bank accounts the user can see: their own and the ones shared with them, with balance, type and access level (owner, write, read).",
    })
    async listAccounts(_input: unknown, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        return {accounts: await this.accounts.getAccounts(user)};
    }

    @ReadTool({name: "get_account", title: "Get an account", inputSchema: getAccountInput})
    async getAccount(input: z.infer<typeof getAccountInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        return this.accounts.getAccount(user, input.accountId);
    }

    @ReadTool({
        name: "get_account_balance_history",
        title: "Account balance history",
        description: "Daily balance of an account between two dates.",
        inputSchema: balanceHistoryInput,
    })
    async getBalanceHistory(input: z.infer<typeof balanceHistoryInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        return {
            points: await this.accounts.getAccountBalanceEvolution(
                user,
                input.accountId,
                input.startDate,
                input.endDate,
            ),
        };
    }

    @WriteTool({
        name: "create_account",
        title: "Create an account",
        description: "Creates a bank account owned by the user.",
        inputSchema: createAccountInput,
    })
    async createAccount(input: z.infer<typeof createAccountInput>, context: McpContext) {
        const {user, auth} = await this.callers.resolve(context);
        if (auth.accountIds !== null) {
            throw new BadRequestException("This MCP connection is limited to selected accounts and cannot create one");
        }
        return this.accounts.createAccount(user, input.name, input.type, input.balance);
    }

    @WriteTool(
        {
            name: "update_account",
            title: "Update an account",
            description: "Renames an account, changes its type or overwrites its balance.",
            inputSchema: updateAccountInput,
        },
        {idempotent: true},
    )
    async updateAccount(input: z.infer<typeof updateAccountInput>, context: McpContext) {
        const {user} = await this.callers.resolve(context);
        const {accountId, ...changes} = input;
        return this.accounts.updateAccount(user, accountId, changes);
    }
}
