// oxlint-disable-next-line import/no-unassigned-import
import "reflect-metadata";
// @ts-ignore
import {afterAll, beforeAll, beforeEach, describe, expect, spyOn, test} from "bun:test";
import type {NestFastifyApplication} from "@nestjs/platform-fastify";
import {ConfigKey, PrismaClient} from "../prisma/generated/client";
import {PrismaPg} from "@prisma/adapter-pg";
import {Server} from "node:http";
import crypto from "node:crypto";
import request from "supertest";
import {createTestApp, ensureInstanceConfig, registerUser} from "./test-utils";
import {AuditService} from "../src/modules/audit/audit.service";
import {TransferService} from "../src/modules/accounting/transfer/transfer.service";
import {UserEntity} from "../src/modules/users/user/models/entities/user.entity";

let app: NestFastifyApplication;
let server: Server;
let prisma: PrismaClient;

const DAY = 24 * 60 * 60 * 1000;

describe("Audit trail (e2e)", () => {
    beforeAll(async () => {
        prisma = new PrismaClient({adapter: new PrismaPg({connectionString: process.env.DATABASE_URL})});
        await prisma.$connect();
        await ensureInstanceConfig(prisma);
        ({app, server} = await createTestApp());
    });

    beforeEach(async () => {
        await prisma.auditLogs.deleteMany();
        await prisma.transactions.deleteMany();
        await prisma.accountShares.deleteMany();
        await prisma.accounts.deleteMany();
        await prisma.userSettings.deleteMany();
        await prisma.familyInvites.deleteMany();
        await prisma.users.deleteMany();
        await prisma.family.deleteMany();
    });

    afterAll(async () => {
        if (app) await app.close();
        await prisma?.$disconnect();
    });

    async function sharedAccountScenario() {
        const owner = await registerUser(server);
        const member = await registerUser(server);
        const stranger = await registerUser(server);
        const account = (
            await request(server)
                .post("/account")
                .set("Authorization", `Bearer ${owner.token}`)
                .send({name: "Joint", type: "CHECKING", balance: 0})
        ).body;
        await prisma.accountShares.create({
            data: {account_id: account.id, shared_with_id: member.user.id, permission: "WRITE"},
        });
        const created = await request(server)
            .post(`/transaction/account/${account.id}`)
            .set("Authorization", `Bearer ${member.token}`)
            .send({amount: -42, description: "Groceries", date: "2026-12-10", inBudget: true});
        expect(created.status).toBe(201);
        return {owner, member, stranger, account, transactionId: created.body.id as string};
    }

    test("records a web change with the rows needed to revert it", async () => {
        const {member, account, transactionId} = await sharedAccountScenario();
        const entries = await prisma.auditLogs.findMany({where: {entity_id: transactionId}});
        expect(entries).toHaveLength(1);
        const [entry] = entries;
        expect(entry.source).toBe("WEB");
        expect(entry.action).toBe("transaction.create");
        expect(entry.actor_user_id).toBe(member.user.id);
        expect(entry.account_id).toBe(account.id);
        expect(entry.after).toMatchObject({id: transactionId, amount: -42, account_id: account.id});

        const balance = await prisma.auditLogs.findFirstOrThrow({
            where: {correlation_id: entry.correlation_id, action: "account.balance"},
        });
        expect(balance.before).toMatchObject({balance: 0});
        expect(balance.after).toMatchObject({balance: -42});
    });

    test("shows each user their own actions and the ones on their accounts", async () => {
        const {owner, member, stranger, transactionId} = await sharedAccountScenario();

        const ownerView = await request(server)
            .get("/audit")
            .query({action: "transaction."})
            .set("Authorization", `Bearer ${owner.token}`);
        expect(ownerView.status).toBe(200);
        expect(ownerView.body.items).toHaveLength(1);
        expect(ownerView.body.items[0]).toMatchObject({
            entityId: transactionId,
            actorUserId: member.user.id,
            accountName: "Joint",
        });
        expect(ownerView.body.items[0].ip).toBeUndefined();

        const memberView = await request(server)
            .get("/audit")
            .query({action: "transaction."})
            .set("Authorization", `Bearer ${member.token}`);
        expect(memberView.body.items).toHaveLength(1);

        const strangerView = await request(server)
            .get("/audit")
            .query({action: "transaction."})
            .set("Authorization", `Bearer ${stranger.token}`);
        expect(strangerView.body.total).toBe(0);
    });

    test("stops naming an account once its share ends", async () => {
        const {member, account} = await sharedAccountScenario();
        const own = async () =>
            (
                await request(server)
                    .get("/audit")
                    .query({action: "transaction."})
                    .set("Authorization", `Bearer ${member.token}`)
            ).body.items;
        expect((await own())[0].accountName).toBe("Joint");

        await prisma.accountShares.deleteMany({where: {account_id: account.id}});
        await prisma.accounts.update({where: {id: account.id}, data: {name: "Private"}});
        const items = await own();
        expect(items).toHaveLength(1);
        expect(items[0].accountName).toBeNull();
    });

    test("hides from a member who else the account is shared with", async () => {
        const {owner, member, stranger, account} = await sharedAccountScenario();
        const familyId = (await prisma.family.create({data: {name: "Family", currency: "EUR"}})).id;
        await prisma.users.updateMany({data: {family_id: familyId}});
        const shared = await request(server)
            .post(`/account/${account.id}/shares`)
            .set("Authorization", `Bearer ${owner.token}`)
            .send({memberId: stranger.user.id, permission: "READ"});
        expect(shared.status).toBe(201);

        const view = async (token: string) =>
            (await request(server).get("/audit").query({action: "share."}).set("Authorization", `Bearer ${token}`)).body;
        expect((await view(owner.token)).total).toBe(1);
        expect((await view(member.token)).total).toBe(0);
    });

    test("journals a transfer link for the owner of each side", async () => {
        const {owner, member, transactionId} = await sharedAccountScenario();
        const own = (
            await request(server)
                .post("/account")
                .set("Authorization", `Bearer ${member.token}`)
                .send({name: "Mine", type: "CHECKING", balance: 0})
        ).body;
        const credit = await request(server)
            .post(`/transaction/account/${own.id}`)
            .set("Authorization", `Bearer ${member.token}`)
            .send({amount: 42, description: "In", date: "2026-12-10", inBudget: true});
        const service = app.get(TransferService);
        const user = {id: member.user.id} as UserEntity;
        await service.linkTransactions(user, credit.body.id, transactionId);
        await service.unlinkTransfer(user, credit.body.id);

        for (const action of ["transfer.link", "transfer.unlink"]) {
            // oxlint-disable-next-line no-await-in-loop
            const entries = await prisma.auditLogs.findMany({where: {action}});
            expect(entries.map((entry) => entry.account_owner_id).sort()).toEqual(
                [owner.user.id, member.user.id].sort(),
            );
        }
    });

    test("journals a new transfer for the owner of each side", async () => {
        const {owner, member, account} = await sharedAccountScenario();
        const auth = {Authorization: `Bearer ${member.token}`};
        const own = await request(server).post("/account").set(auth).send({name: "Mine", type: "CHECKING", balance: 0});
        await app.get(TransferService).createTransfer({id: member.user.id} as UserEntity, {
            debitAccountId: own.body.id,
            creditAccountId: account.id,
            amount: 10,
            description: "Share",
            date: "2026-12-11",
            inBudget: false,
        });
        const entries = await prisma.auditLogs.findMany({where: {action: "transfer.create"}});
        expect(entries.map((entry) => entry.account_owner_id).sort()).toEqual([owner.user.id, member.user.id].sort());
    });

    test("a deleted account can be rebuilt from its entry, listed without its history", async () => {
        const {owner, account, transactionId} = await sharedAccountScenario();
        const recurring = await prisma.recurringTransactions.create({
            data: {
                user_id: owner.user.id,
                account_id: account.id,
                name: "Rent",
                amount: -500,
                frequency: "MONTHLY",
                day_of_month: 1,
                timezone: "Europe/Paris",
                next_run_at: new Date(Date.now() + 30 * DAY),
            },
        });
        const execution = await prisma.recurringTransactionExecutions.create({
            data: {recurring_transaction_id: recurring.id, status: "SKIPPED", scheduled_for: new Date()},
        });
        const deleted = await request(server)
            .delete(`/account/${account.id}`)
            .set("Authorization", `Bearer ${owner.token}`)
            .send({currentPassword: owner.password});
        expect(deleted.status).toBeLessThan(300);

        const entry = await prisma.auditLogs.findFirstOrThrow({where: {action: "account.delete"}});
        expect(entry.before).toMatchObject({id: account.id, balance: -42});
        expect(entry.metadata).toMatchObject({
            transactions: [{id: transactionId}],
            recurring: [{id: recurring.id}],
            executions: [{id: execution.id}],
        });

        const listed = await request(server)
            .get("/audit")
            .query({action: "account.delete"})
            .set("Authorization", `Bearer ${owner.token}`);
        expect(listed.body.items[0].metadata).toMatchObject({transactions: 1, recurring: 1, executions: 1, shares: 1});
    });

    test("tells the owners about the shares a deleted user loses", async () => {
        const {owner, member, account} = await sharedAccountScenario();
        const deleted = await request(server)
            .delete("/user/me")
            .set("Authorization", `Bearer ${member.token}`)
            .send({currentPassword: member.password});
        expect(deleted.status).toBeLessThan(300);
        const entry = await prisma.auditLogs.findFirstOrThrow({where: {action: "share.revoke_user_deleted"}});
        expect(entry).toMatchObject({account_id: account.id, account_owner_id: owner.user.id, actor_label: null});
        expect(entry.before).toMatchObject({shared_with_id: member.user.id, permission: "WRITE"});
    });

    test("journals what deleting a family admin does to the family", async () => {
        const instanceOwner = await registerUser(server);
        await prisma.config.upsert({
            where: {key: ConfigKey.INSTANCE_OWNER},
            create: {key: ConfigKey.INSTANCE_OWNER, value: instanceOwner.user.id},
            update: {value: instanceOwner.user.id},
        });
        const admin = await registerUser(server);
        const successor = await registerUser(server);
        const family = await prisma.family.create({data: {name: "Family", currency: "EUR"}});
        await prisma.users.update({
            where: {id: admin.user.id},
            data: {family_id: family.id, family_role: "ADMIN"},
        });
        await prisma.users.update({
            where: {id: successor.user.id},
            data: {family_id: family.id, family_role: "USER"},
        });
        const remove = async (id: string) => {
            const response = await request(server)
                .delete(`/admin/users/${id}`)
                .set("Authorization", `Bearer ${instanceOwner.token}`)
                .send({currentPassword: instanceOwner.password});
            expect(response.status).toBeLessThan(300);
        };

        await remove(admin.user.id);
        const promoted = await prisma.auditLogs.findFirstOrThrow({where: {action: "family.promote_admin"}});
        expect(promoted).toMatchObject({entity_id: successor.user.id, account_owner_id: successor.user.id});
        expect(promoted.after).toEqual({id: successor.user.id, family_role: "ADMIN"});

        await remove(successor.user.id);
        const dissolved = await prisma.auditLogs.findFirstOrThrow({where: {action: "family.delete"}});
        expect(dissolved.before).toMatchObject({id: family.id, name: "Family"});
    });

    test("a bulk delete journals under each reference its own rows only", async () => {
        const {owner, account} = await sharedAccountScenario();
        const ids: string[] = [];
        for (const name of ["Baker", "Butcher"]) {
            // oxlint-disable-next-line no-await-in-loop
            const merchant = await prisma.userMerchants.create({data: {user_id: owner.user.id, name}});
            ids.push(merchant.id);
            // oxlint-disable-next-line no-await-in-loop
            await prisma.transactions.create({
                data: {account_id: account.id, amount: -1, description: name, merchant_id: merchant.id},
            });
        }
        const deleted = await request(server)
            .post("/reference/merchants/bulk-delete")
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ids});
        expect(deleted.body.deletedCount).toBe(2);

        const entries = await prisma.auditLogs.findMany({where: {action: "merchant.delete"}});
        expect(entries).toHaveLength(2);
        for (const entry of entries) {
            const {transactions} = entry.metadata as {transactions: {merchant_id: string}[]};
            expect(transactions.map((row) => row.merchant_id)).toEqual([entry.entity_id!]);
        }
    });

    test("lets the instance owner see everything, by person", async () => {
        const {owner, member} = await sharedAccountScenario();
        await prisma.config.upsert({
            where: {key: ConfigKey.INSTANCE_OWNER},
            create: {key: ConfigKey.INSTANCE_OWNER, value: owner.user.id},
            update: {value: owner.user.id},
        });

        const forbidden = await request(server).get("/admin/audit").set("Authorization", `Bearer ${member.token}`);
        // InstanceOwnerGuard answers 401, as for every admin route.
        expect(forbidden.status).toBe(401);

        const all = await request(server)
            .get("/admin/audit")
            .query({actorUserId: member.user.id, operation: "CREATE"})
            .set("Authorization", `Bearer ${owner.token}`);
        expect(all.status).toBe(200);
        expect(all.body.items.length).toBeGreaterThan(0);
        for (const item of all.body.items) expect(item.actorUserId).toBe(member.user.id);
        expect(all.body.items[0]).toHaveProperty("ip");
    });

    test("records security events without secrets", async () => {
        const user = await registerUser(server);
        const login = await request(server).post("/auth/login").send({email: user.user.email, password: user.password});
        expect(login.status).toBe(201);
        const event = await prisma.auditLogs.findFirstOrThrow({where: {action: "auth.login"}});
        expect(event.actor_user_id).toBe(user.user.id);
        const register = await prisma.auditLogs.findFirstOrThrow({where: {action: "auth.register"}});
        expect(JSON.stringify(register.after)).not.toContain("password");
    });

    test("records a failed password without an actor, and nothing for unknown addresses", async () => {
        const user = await registerUser(server);
        const login = (email: string) => request(server).post("/auth/login").send({email, password: "Wrong-pass-123!"});
        expect((await login(user.user.email)).status).toBe(401);
        expect((await login("nobody@e2e.test")).status).toBe(401);

        const entries = await prisma.auditLogs.findMany({where: {action: {startsWith: "auth.login"}}});
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({
            action: "auth.login_failed",
            account_owner_id: user.user.id,
            actor_user_id: null,
        });
    });

    test("rolls the change back when its entry cannot be written", async () => {
        const user = await registerUser(server);
        const auth = {Authorization: `Bearer ${user.token}`};
        const spy = spyOn(app.get(AuditService), "record").mockRejectedValue(new Error("audit down"));
        try {
            const renamed = await request(server).patch("/user/me/username").set(auth).send({username: "renamed"});
            expect(renamed.status).toBe(500);
            const family = await request(server)
                .post("/family/create")
                .set(auth)
                .send({name: "Family", currency: "EUR"});
            expect(family.status).toBe(500);
            const deleted = await request(server).delete("/user/me").set(auth).send({currentPassword: user.password});
            expect(deleted.status).toBe(500);
        } finally {
            spy.mockRestore();
        }
        const stored = await prisma.users.findUniqueOrThrow({where: {id: user.user.id}});
        expect(stored.username).toBe(user.user.username);
        expect(stored.family_id).toBeNull();
        expect(await prisma.family.count()).toBe(0);
    });

    test("deleting a user erases their identity from the journal, by themselves or by the owner", async () => {
        const owner = await registerUser(server);
        await prisma.config.upsert({
            where: {key: ConfigKey.INSTANCE_OWNER},
            create: {key: ConfigKey.INSTANCE_OWNER, value: owner.user.id},
            update: {value: owner.user.id},
        });
        const ownerAuth = {Authorization: `Bearer ${owner.token}`};

        for (const byOwner of [false, true]) {
            /* oxlint-disable no-await-in-loop */
            const user = await registerUser(server, {username: `gone-${byOwner}`});
            const auth = {Authorization: `Bearer ${user.token}`};
            const nextEmail = `next-${user.user.email}`;
            await request(server).post("/auth/login").send({email: user.user.email, password: "Wrong-pass-123!"});
            await request(server).post("/family/create").set(auth).send({name: "Family", currency: "EUR"});
            await prisma.auditLogs.create({
                data: {
                    correlation_id: crypto.randomUUID(),
                    source: "WEB",
                    operation: "EVENT",
                    action: "family.invite",
                    actor_user_id: owner.user.id,
                    metadata: {email: user.user.email},
                },
            });
            const moved = await request(server)
                .patch("/user/me/email")
                .set(auth)
                .send({email: nextEmail, currentPassword: user.password});
            expect(moved.status).toBe(200);
            const dissolved = await request(server).delete("/family").set(auth).send({currentPassword: user.password});
            expect(dissolved.status).toBeLessThan(300);
            expect(JSON.stringify(await prisma.auditLogs.findMany())).toContain(user.user.email);

            const deleted = byOwner
                ? await request(server)
                      .delete(`/admin/users/${user.user.id}`)
                      .set(ownerAuth)
                      .send({currentPassword: owner.password})
                : await request(server).delete("/user/me").set(auth).send({currentPassword: user.password});
            expect(deleted.status).toBeLessThan(300);

            const journal = JSON.stringify(await prisma.auditLogs.findMany());
            expect(journal).not.toContain(user.user.email);
            expect(journal).not.toContain(user.user.username);
            const own = await prisma.auditLogs.findMany({where: {actor_user_id: user.user.id}});
            expect(own.length).toBeGreaterThan(0);
            for (const entry of own) expect([entry.actor_label, entry.ip, entry.user_agent]).toEqual([null, null, null]);
            /* oxlint-enable no-await-in-loop */
        }
        const deletions = await prisma.auditLogs.findMany({where: {action: "admin.delete_user"}});
        expect(deletions).toHaveLength(1);
        expect(deletions[0].actor_label).toContain(owner.user.email);
    });

    test("keeps reads 6 months and changes 1 year", async () => {
        const now = new Date();
        const base = {correlation_id: crypto.randomUUID(), source: "MCP" as const, action: "test"};
        await prisma.auditLogs.createMany({
            data: [
                {...base, operation: "READ", created_at: new Date(now.getTime() - 200 * DAY)},
                {...base, operation: "READ", created_at: new Date(now.getTime() - 100 * DAY)},
                {...base, operation: "UPDATE", created_at: new Date(now.getTime() - 200 * DAY)},
                {...base, operation: "UPDATE", created_at: new Date(now.getTime() - 400 * DAY)},
            ],
        });
        const purged = await app.get(AuditService).purgeExpired(now);
        expect(purged).toEqual({reads: 1, changes: 1});
        expect(await prisma.auditLogs.count({where: {action: "test"}})).toBe(2);
    });
});
