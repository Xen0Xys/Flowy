// oxlint-disable-next-line import/no-unassigned-import
import "reflect-metadata";
// @ts-ignore
import {afterAll, beforeAll, beforeEach, describe, expect, test} from "bun:test";
import type {NestFastifyApplication} from "@nestjs/platform-fastify";
import {connectMcpClient} from "@nestjs/mcp/testing";
import {PrismaClient} from "../prisma/generated/client";
import {PrismaPg} from "@prisma/adapter-pg";
import {Server} from "node:http";
import request from "supertest";
import {createTestApp, ensureInstanceConfig, registerUser, RegisteredUser} from "./test-utils";
import {clearOAuthAndAudit, enableUserMcp, obtainTokens, setInstanceMcp, setPublicUrls} from "./oauth-test-utils";

let app: NestFastifyApplication;
let server: Server;
let prisma: PrismaClient;
// The SDK ships CJS and ESM declarations of Client; take the one connectMcpClient returns.
type Client = Awaited<ReturnType<typeof connectMcpClient>>;
const clients: Client[] = [];

type ToolResult = {content: {type: string; text: string}[]; isError?: boolean};

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    const result = (await client.callTool({name, arguments: args})) as ToolResult;
    const text = result.content.find((block) => block.type === "text")?.text ?? "";
    return {isError: result.isError ?? false, text, data: result.isError ? null : JSON.parse(text)};
}

/** A user with one account holding a labelled transaction, and an MCP client connected for them. */
async function setup(settings: Record<string, unknown> = {}, scope?: string) {
    const user = await registerUser(server);
    const auth = (path: string, method: "get" | "post" | "patch" = "post") =>
        request(server)[method](path).set("Authorization", `Bearer ${user.token}`);

    const account = (await auth("/account").send({name: "Main", type: "CHECKING", balance: 100})).body;
    const other = (await auth("/account").send({name: "Savings", type: "SAVINGS", balance: 50})).body;
    const merchant = (await auth("/reference/merchant").send({name: "Grocer", keywords: ["GROCER"]})).body;
    const transaction = await auth(`/transaction/account/${account.id}`).send({
        amount: -12.5,
        description: "CB GROCER 1234 PARIS card 4970",
        date: "2026-12-01",
        merchantId: merchant.id,
        inBudget: true,
    });
    expect(transaction.status).toBe(201);
    await auth(`/transaction/account/${account.id}`).send({
        amount: 1000,
        description: "SALARY ACME",
        date: "2026-12-02",
        inBudget: true,
    });

    const enabled = await enableUserMcp(server, user.token, settings);
    expect(enabled.status).toBe(200);
    const tokens = await obtainTokens(server, user.token, {scope});
    const client = await connectMcpClient(app, {token: tokens.access_token});
    clients.push(client);
    return {user, account, other, merchant, client, tokens};
}

async function toolNames(client: Client): Promise<string[]> {
    return (await client.listTools()).tools.map((tool) => tool.name);
}

describe("MCP server (e2e)", () => {
    beforeAll(async () => {
        setPublicUrls();
        prisma = new PrismaClient({adapter: new PrismaPg({connectionString: process.env.DATABASE_URL})});
        await prisma.$connect();
        await ensureInstanceConfig(prisma);
        ({app, server} = await createTestApp());
    });

    beforeEach(async () => {
        await clearOAuthAndAudit(prisma);
        await prisma.recurringTransactions.deleteMany();
        await prisma.transactions.deleteMany();
        await prisma.accounts.deleteMany();
        await prisma.userMerchants.deleteMany();
        await prisma.userCategories.deleteMany();
        await prisma.userSettings.deleteMany();
        await prisma.users.deleteMany();
        await setInstanceMcp(prisma, true);
    });

    afterAll(async () => {
        await Promise.allSettled(clients.map((client) => client.close()));
        await setInstanceMcp(prisma, false);
        if (app) await app.close();
        await prisma?.$disconnect();
    });

    test("refuses requests without a valid token", async () => {
        await expect(connectMcpClient(app)).rejects.toThrow();
        await expect(connectMcpClient(app, {token: "flowy_at_forged"})).rejects.toThrow();
    });

    test("serves the HTTP endpoint behind a bearer challenge", async () => {
        const initialize = {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {protocolVersion: "2025-06-18", capabilities: {}, clientInfo: {name: "e2e", version: "1.0.0"}},
        };
        const anonymous = await request(server)
            .post("/mcp")
            .set("Accept", "application/json, text/event-stream")
            .send(initialize);
        expect(anonymous.status).toBe(401);
        expect(anonymous.headers["www-authenticate"]).toContain("/.well-known/oauth-protected-resource/mcp");

        const {tokens} = await setup();
        const response = await request(server)
            .post("/mcp")
            .set("Accept", "application/json, text/event-stream")
            .set("Authorization", `Bearer ${tokens.access_token}`)
            .send(initialize);
        expect(response.status).toBe(200);
        expect(response.text).toContain('"serverInfo"');

        const preflight = await request(server)
            .options("/mcp")
            .set("Origin", "https://client.example")
            .set("Access-Control-Request-Method", "POST")
            .set("Access-Control-Request-Headers", "authorization,mcp-method,mcp-name");
        expect(preflight.status).toBe(204);
        expect(preflight.headers["access-control-allow-origin"]).toBe("*");
        expect(preflight.headers["access-control-allow-headers"]).toContain("Mcp-Method");
        expect(preflight.headers["access-control-allow-headers"]).toContain("Mcp-Name");
        const fromBrowser = await request(server)
            .post("/mcp")
            .set("Origin", "https://client.example")
            .set("Accept", "application/json, text/event-stream")
            .set("Authorization", `Bearer ${tokens.access_token}`)
            .send(initialize);
        expect(fromBrowser.status).toBe(200);
        expect(fromBrowser.headers["access-control-allow-origin"]).toBe("*");
    });

    test("stops answering when the instance or the user turns MCP off", async () => {
        const {user, tokens} = await setup();
        await setInstanceMcp(prisma, false);
        await expect(connectMcpClient(app, {token: tokens.access_token})).rejects.toThrow();
        await setInstanceMcp(prisma, true);
        await prisma.userSettings.update({where: {user_id: user.user.id}, data: {mcp_enabled: false}});
        await expect(connectMcpClient(app, {token: tokens.access_token})).rejects.toThrow();
    });

    test("lists write tools only when the user allows writes", async () => {
        const readOnly = await setup();
        const names = await toolNames(readOnly.client);
        expect(names).toContain("search_transactions");
        expect(names).not.toContain("create_transaction");

        const writer = await setup({writeEnabled: true});
        expect(await toolNames(writer.client)).toContain("delete_transaction");

        const readScope = await setup({writeEnabled: true}, "flowy:read");
        expect(await toolNames(readScope.client)).not.toContain("create_transaction");
    });

    describe("labels", () => {
        test("MASKED replaces labels with the merchant name, else null, and refuses text search", async () => {
            const {client, account} = await setup();
            const {data} = await call(client, "search_transactions", {
                accountId: account.id,
                rebalance: "exclude",
                sortBy: "amount",
                sortOrder: "asc",
            });
            expect(data.items).toHaveLength(2);
            expect(data.items[0].description).toBe("Grocer");
            expect(data.items[1].description).toBeNull();
            expect(JSON.stringify(data)).not.toContain("4970");
            expect(data.items[0].merchant.keywords).toBeUndefined();

            const search = await call(client, "search_transactions", {search: "GROCER"});
            expect(search.isError).toBe(true);
            const sort = await call(client, "search_transactions", {sortBy: "description"});
            expect(sort.isError).toBe(true);

            const merchants = await call(client, "list_merchants");
            expect(merchants.data.merchants[0]).not.toHaveProperty("keywords");
        });

        test("refuses to overwrite keywords the client cannot see", async () => {
            const {client, merchant} = await setup({writeEnabled: true});
            const refused = await call(client, "update_merchant", {merchantId: merchant.id, keywords: ["X"]});
            expect(refused.isError).toBe(true);
            const renamed = await call(client, "update_merchant", {merchantId: merchant.id, name: "Corner shop"});
            expect(renamed.isError).toBe(false);
            const stored = await prisma.userMerchants.findUniqueOrThrow({where: {id: merchant.id}});
            expect(stored.keywords).toEqual(["GROCER"]);
        });

        test("refuses to overwrite labels the client cannot see", async () => {
            const {client, account} = await setup({writeEnabled: true});
            const {data} = await call(client, "search_transactions", {accountId: account.id, type: "expense"});
            const transactionId = data.items[0].id;
            const refused = await call(client, "update_transaction", {transactionId, description: "Grocer"});
            expect(refused.isError).toBe(true);
            expect((await call(client, "update_transaction", {transactionId, inBudget: false})).isError).toBe(false);
            const stored = await prisma.transactions.findUniqueOrThrow({where: {id: transactionId}});
            expect(stored).toMatchObject({description: "CB GROCER 1234 PARIS card 4970", in_budget: false});

            const recurring = await call(client, "create_recurring_transaction", {
                accountId: account.id,
                name: "Rent to M. Dupont",
                amount: -800,
                frequency: "MONTHLY",
                dayOfMonth: 5,
                timezone: "Europe/Paris",
            });
            const recurringTransactionId = recurring.data.id;
            const update = (args: object) =>
                call(client, "update_recurring_transaction", {recurringTransactionId, ...args});
            expect((await update({name: "Housing"})).isError).toBe(true);
            expect((await update({amount: -810})).isError).toBe(false);
        });

        test("NONE leaves labels out", async () => {
            const {client} = await setup({labelMode: "NONE"});
            const {data} = await call(client, "search_transactions");
            for (const item of data.items) expect(item).not.toHaveProperty("description");
        });

        test("FULL shares labels and allows text search", async () => {
            const {client} = await setup({labelMode: "FULL"});
            const {data} = await call(client, "search_transactions", {search: "GROCER"});
            expect(data.items).toHaveLength(1);
            expect(data.items[0].description).toBe("CB GROCER 1234 PARIS card 4970");
            const merchants = await call(client, "list_merchants");
            expect(merchants.data.merchants[0].keywords).toEqual(["GROCER"]);
        });

        test("masks the names of recurring transactions", async () => {
            const {client, user, account} = await setup();
            const created = await request(server)
                .post(`/recurring-transaction/account/${account.id}`)
                .set("Authorization", `Bearer ${user.token}`)
                .send({
                    name: "Rent to M. Dupont",
                    amount: -800,
                    frequency: "MONTHLY",
                    dayOfMonth: 5,
                    timezone: "Europe/Paris",
                    inBudget: true,
                });
            expect(created.status).toBe(201);
            const {data} = await call(client, "list_recurring_transactions");
            expect(data.recurringTransactions[0].name).toBeNull();
            expect(JSON.stringify(data)).not.toContain("Dupont");
        });
    });

    describe("account scope", () => {
        test("SELECTED exposes only the chosen accounts", async () => {
            const user = await registerUser(server);
            const account = (
                await request(server)
                    .post("/account")
                    .set("Authorization", `Bearer ${user.token}`)
                    .send({name: "Main", type: "CHECKING", balance: 100})
            ).body;
            const hidden = (
                await request(server)
                    .post("/account")
                    .set("Authorization", `Bearer ${user.token}`)
                    .send({name: "Hidden", type: "SAVINGS", balance: 5})
            ).body;
            const enabled = await enableUserMcp(server, user.token, {
                accountScope: "SELECTED",
                accountIds: [account.id],
                writeEnabled: true,
            });
            expect(enabled.body.accountIds).toEqual([account.id]);
            const tokens = await obtainTokens(server, user.token);
            const client = await connectMcpClient(app, {token: tokens.access_token});
            clients.push(client);

            const list = await call(client, "list_accounts");
            expect(list.data.accounts.map((a: {id: string}) => a.id)).toEqual([account.id]);
            expect((await call(client, "get_account", {accountId: hidden.id})).isError).toBe(true);
            const write = await call(client, "create_transaction", {
                accountId: hidden.id,
                amount: -1,
                description: "x",
                date: "2026-12-03",
            });
            expect(write.isError).toBe(true);
            expect((await call(client, "create_account", {name: "New one", type: "CASH"})).isError).toBe(true);

            const category = (
                await request(server)
                    .post("/reference/category")
                    .set("Authorization", `Bearer ${user.token}`)
                    .send({name: "Food", hexColor: "#22AA44", icon: "iconoir:cart"})
            ).body;
            const spanning = await request(server)
                .post("/budget")
                .set("Authorization", `Bearer ${user.token}`)
                .send({
                    year: 2026,
                    month: 12,
                    budgetedIncome: 1000,
                    categories: [{categoryId: category.id, amount: 100}],
                    accountIds: [account.id, hidden.id],
                });
            expect(spanning.status).toBe(201);
            expect((await call(client, "list_budgets", {year: 2026, month: 12})).data.budgets).toEqual([]);
            expect((await call(client, "get_budget_spending", {budgetId: spanning.body.id})).isError).toBe(true);

            const budget = await call(client, "create_budget", {
                year: 2026,
                month: 11,
                budgetedIncome: 1000,
                categories: [{categoryId: category.id, amount: 100}],
                accountIds: [account.id],
            });
            const widened = await call(client, "update_budget", {
                budgetId: budget.data.id,
                accountIds: [account.id, hidden.id],
            });
            expect(widened.isError).toBe(true);
            expect(await prisma.budgetAccounts.count({where: {budget_id: budget.data.id}})).toBe(1);

            expect((await call(client, "delete_category", {categoryId: category.id})).isError).toBe(true);
            expect(await prisma.userCategories.count({where: {id: category.id}})).toBe(1);
        });

        test("drops a selected account from the settings once its share ends", async () => {
            const owner = await setup();
            const member = await registerUser(server);
            const share = await prisma.accountShares.create({
                data: {account_id: owner.account.id, shared_with_id: member.user.id, permission: "READ"},
            });
            const selected = await enableUserMcp(server, member.token, {
                accountScope: "SELECTED",
                accountIds: [owner.account.id],
            });
            expect(selected.body.accountIds).toEqual([owner.account.id]);

            await prisma.accountShares.delete({where: {id: share.id}});
            const settings = await request(server).get("/mcp/settings").set("Authorization", `Bearer ${member.token}`);
            expect(settings.body.accountIds).toEqual([]);
            const saved = await enableUserMcp(server, member.token, {accountIds: settings.body.accountIds});
            expect(saved.status).toBe(200);
        });

        test("rejects accounts the user cannot see", async () => {
            const owner = await setup();
            const stranger = await registerUser(server);
            const response = await enableUserMcp(server, stranger.token, {accountIds: [owner.account.id]});
            expect(response.status).toBe(400);
        });
    });

    describe("writes", () => {
        let ctx: Awaited<ReturnType<typeof setup>>;

        beforeEach(async () => {
            ctx = await setup({writeEnabled: true, labelMode: "FULL"});
        });

        test("creates, updates and deletes a transaction, attributed to the MCP client in the audit trail", async () => {
            const created = await call(ctx.client, "create_transaction", {
                accountId: ctx.account.id,
                amount: -20,
                description: "Coffee",
                date: "2026-12-03",
            });
            expect(created.isError).toBe(false);
            expect(created.data.description).toBe("Coffee");

            const updated = await call(ctx.client, "update_transaction", {
                transactionId: created.data.id,
                amount: -25,
            });
            expect(updated.data.amount).toBe(-25);

            const deleted = await call(ctx.client, "delete_transaction", {transactionId: created.data.id});
            expect(deleted.data.deleted).toBe(created.data.id);

            const account = await prisma.accounts.findUniqueOrThrow({where: {id: ctx.account.id}});
            expect(account.balance).toBe(100 - 12.5 + 1000);

            const entries = await prisma.auditLogs.findMany({
                where: {source: "MCP", entity_type: "transactions"},
                orderBy: {created_at: "asc"},
            });
            expect(entries.map((entry) => entry.action)).toEqual([
                "transaction.create",
                "transaction.update",
                "transaction.delete",
            ]);
            expect(entries[0].actor_user_id).toBe(ctx.user.user.id);
            expect(entries[0].oauth_client_id).toBe(ctx.tokens.clientId);
            expect(entries[0].oauth_client_name).toBe("Test client");
            expect(entries[2].before).toMatchObject({id: created.data.id, amount: -25});
        });

        test("validates arguments before running", async () => {
            const before = await prisma.transactions.count();
            const result = await call(ctx.client, "create_transaction", {
                accountId: ctx.account.id,
                amount: -1.234,
                description: "x",
                date: "2026-12-03",
            });
            expect(result.isError).toBe(true);
            for (const date of ["04/03/2026", "1", "April 2026", "2026-02-31"]) {
                // oxlint-disable-next-line no-await-in-loop
                const refused = await call(ctx.client, "create_transaction", {
                    accountId: ctx.account.id,
                    amount: -1,
                    description: "x",
                    date,
                });
                expect(refused.isError).toBe(true);
            }
            expect(await prisma.transactions.count()).toBe(before);

            const timed = await call(ctx.client, "create_transaction", {
                accountId: ctx.account.id,
                amount: -1,
                description: "x",
                date: "2026-12-03T10:00:00+01:00",
            });
            expect(timed.data.date).toBe("2026-12-03T09:00:00.000Z");
        });

        test("manages references, budgets, recurring transactions and transfers", async () => {
            const category = await call(ctx.client, "create_category", {
                name: "Food",
                hexColor: "#22AA44",
                icon: "iconoir:cart",
            });
            expect(category.isError).toBe(false);

            const budget = await call(ctx.client, "create_budget", {
                year: 2026,
                month: 12,
                budgetedIncome: 2000,
                categories: [{categoryId: category.data.id, amount: 300}],
                accountIds: [ctx.account.id],
            });
            expect(budget.isError).toBe(false);
            const spending = await call(ctx.client, "get_budget_spending", {budgetId: budget.data.id});
            expect(spending.isError).toBe(false);
            expect(spending.data.totalSpent).toBe(12.5);

            const recurring = await call(ctx.client, "create_recurring_transaction", {
                accountId: ctx.account.id,
                name: "Gym",
                amount: -30,
                frequency: "MONTHLY",
                dayOfMonth: 10,
                timezone: "Europe/Paris",
            });
            expect(recurring.isError).toBe(false);
            const weeklyWithoutDay = await call(ctx.client, "create_recurring_transaction", {
                accountId: ctx.account.id,
                name: "Bad",
                amount: -1,
                frequency: "WEEKLY",
                timezone: "Europe/Paris",
            });
            expect(weeklyWithoutDay.isError).toBe(true);

            const transfer = await call(ctx.client, "create_transfer", {
                debitAccountId: ctx.account.id,
                creditAccountId: ctx.other.id,
                amount: 40,
                description: "To savings",
                date: "2026-12-04",
            });
            expect(transfer.data.transactions).toHaveLength(2);

            const report = await call(ctx.client, "get_report", {
                report: "by_account",
                startDate: "2026-12-01",
                endDate: "2026-12-31",
            });
            expect(report.data.accounts.length).toBe(2);

            for (const [tool, args] of [
                ["delete_recurring_transaction", {recurringTransactionId: recurring.data.id}],
                ["delete_budget", {budgetId: budget.data.id}],
                ["delete_category", {categoryId: category.data.id}],
                ["delete_merchant", {merchantId: ctx.merchant.id}],
            ] as const) {
                // oxlint-disable-next-line no-await-in-loop
                expect((await call(ctx.client, tool, args)).isError).toBe(false);
            }
        });
    });

    test("every tool answers", async () => {
        const ctx = await setup({writeEnabled: true, labelMode: "FULL"});
        const ok = async (name: string, args: Record<string, unknown> = {}) => {
            const result = await call(ctx.client, name, args);
            if (result.isError) throw new Error(`${name} failed: ${result.text}`);
            return result.data;
        };
        const period = {startDate: "2026-12-01", endDate: "2026-12-31"};
        const search = await ok("search_transactions", {accountId: ctx.account.id, rebalance: "exclude"});
        const transactionId = search.items[0].id;

        await ok("get_account", {accountId: ctx.account.id});
        await ok("get_account_balance_history", {accountId: ctx.account.id, ...period});
        await ok("update_account", {accountId: ctx.account.id, name: "Main renamed"});
        await ok("get_transaction", {transactionId});
        await ok("get_transactions_summary", {accountId: ctx.account.id});
        await ok("suggest_references", {description: "GROCER 42", accountId: ctx.account.id});

        const category = await ok("create_category", {name: "Home", hexColor: "#123456", icon: "iconoir:home"});
        await ok("update_category", {categoryId: category.id, name: "House"});
        await ok("list_categories", {accountId: ctx.account.id});
        await ok("update_merchant", {merchantId: ctx.merchant.id, name: "Grocer bis"});
        const merchant = await ok("create_merchant", {name: "Bakery"});
        expect(merchant.name).toBe("Bakery");

        const budget = await ok("create_budget", {
            year: 2026,
            month: 12,
            budgetedIncome: 1000,
            categories: [{categoryId: category.id, amount: 100}],
            accountIds: [ctx.account.id],
        });
        await ok("list_budgets", {year: 2026, month: 12});
        await ok("get_budget", {budgetId: budget.id});
        await ok("update_budget", {budgetId: budget.id, budgetedIncome: 1200});

        const recurring = await ok("create_recurring_transaction", {
            accountId: ctx.account.id,
            name: "Insurance",
            amount: -60,
            frequency: "QUARTERLY",
            dayOfMonth: 1,
            monthOfYear: 1,
            timezone: "Europe/Paris",
        });
        await ok("get_recurring_transaction", {recurringTransactionId: recurring.id});
        await ok("update_recurring_transaction", {recurringTransactionId: recurring.id, isEnabled: false});
        await ok("list_recurring_executions", {recurringTransactionId: recurring.id});
        await ok("get_recurring_calendar", {year: 2027, month: 1});
        await ok("list_recurring_transactions", {accountId: ctx.account.id, enabled: false});

        const debit = await ok("create_transaction", {
            accountId: ctx.account.id,
            amount: -15,
            description: "Move out",
            date: "2026-12-05",
        });
        const credit = await ok("create_transaction", {
            accountId: ctx.other.id,
            amount: 15,
            description: "Move in",
            date: "2026-12-05",
        });
        await ok("link_transfer", {transactionId1: debit.id, transactionId2: credit.id});
        await ok("unlink_transfer", {transactionId: debit.id});

        for (const report of [
            "kpis",
            "cash_flow",
            "by_category",
            "category_trend",
            "by_merchant",
            "by_account",
            "net_worth",
            "budget_vs_actual",
        ]) {
            // oxlint-disable-next-line no-await-in-loop
            await ok("get_report", {report, ...period, limit: 5});
        }
    });

    test("journals reads with their arguments", async () => {
        const {client, account, user} = await setup();
        await call(client, "search_transactions", {accountId: account.id});
        const entry = await prisma.auditLogs.findFirstOrThrow({where: {operation: "READ"}});
        expect(entry.action).toBe("mcp.search_transactions");
        expect(entry.source).toBe("MCP");
        expect(entry.account_id).toBe(account.id);
        expect(entry.account_owner_id).toBe(user.user.id);
        expect(entry.metadata).toMatchObject({input: {accountId: account.id}});
    });

    test("does not journal under its owner the read of an account out of reach", async () => {
        const owner = await setup();
        const {client, user, account} = await setup();
        const accountId = owner.account.id;
        const read = async () => {
            await prisma.auditLogs.deleteMany();
            const {data} = await call(client, "search_transactions", {accountId});
            expect(data.items).toEqual([]);
            return prisma.auditLogs.findFirstOrThrow({where: {operation: "READ"}});
        };

        const stranger = await read();
        expect(stranger).toMatchObject({account_id: null, account_owner_id: null, actor_user_id: user.user.id});

        // Shared with the user, but left out of what they expose to MCP clients.
        await prisma.accountShares.create({
            data: {account_id: accountId, shared_with_id: user.user.id, permission: "READ"},
        });
        await enableUserMcp(server, user.token, {accountScope: "SELECTED", accountIds: [account.id]});
        expect(await read()).toMatchObject({account_id: null, account_owner_id: null});

        await enableUserMcp(server, user.token, {accountScope: "ALL"});
        await prisma.auditLogs.deleteMany();
        await call(client, "search_transactions", {accountId});
        const allowed = await prisma.auditLogs.findFirstOrThrow({where: {operation: "READ"}});
        expect(allowed).toMatchObject({account_id: accountId, account_owner_id: owner.user.user.id});
    });

    test("exposes the settings to the web app", async () => {
        const user: RegisteredUser = await registerUser(server);
        const response = await request(server).get("/mcp/settings").set("Authorization", `Bearer ${user.token}`);
        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
            instanceEnabled: true,
            enabled: false,
            labelMode: "MASKED",
            writeEnabled: false,
            accountScope: "ALL",
            accountIds: [],
        });
        await setInstanceMcp(prisma, false);
        const refused = await enableUserMcp(server, user.token);
        expect(refused.status).toBe(400);
    });
});
