import {expect, test, type APIRequestContext, type Page, type Route} from "@playwright/test";

const API = process.env.NUXT_PUBLIC_API_BASE || "http://localhost:4000";
const APP = "http://localhost:3000";
const PASSWORD = "Password123!ThisIsLongEnough";

async function createUser(request: APIRequestContext) {
    const id = Math.random().toString(36).slice(2, 10);
    const email = `consent_${id}@example.com`;
    const registered = await request.post(`${API}/auth/register`, {
        data: {username: `User_${id}`, email, password: PASSWORD},
    });
    expect(registered.status()).toBe(201);
    const {token} = await registered.json();
    const headers = {Authorization: `Bearer ${token}`};
    const family = await request.post(`${API}/family/create`, {headers, data: {name: "Family", currency: "EUR"}});
    expect(family.status()).toBe(201);
    return {email, token: token as string, headers};
}

async function signIn(page: Page, token: string) {
    await page.context().addCookies([{name: "flowy_token", value: token, url: APP}]);
}

function json(route: Route, status: number, body: unknown) {
    return route.fulfill({
        status,
        json: body,
        headers: {"Access-Control-Allow-Origin": APP, "Access-Control-Allow-Credentials": "true"},
    });
}

const settings = {
    instanceEnabled: true,
    serverUrl: `${API}/mcp`,
    enabled: true,
    labelMode: "FULL",
    writeEnabled: false,
    accountScope: "ALL",
    accountIds: [],
};

/** MCP is off on the test backend: the pending request is served by the test. */
async function mockRequest(page: Page, overrides: Record<string, unknown> = {}) {
    await page.route(`${API}/oauth/requests/*`, (route) =>
        json(route, 200, {
            id: "pending",
            clientId: "client",
            clientName: "Test assistant",
            clientUri: null,
            logoUri: null,
            clientKind: "DYNAMIC",
            redirectHost: "127.0.0.1:1234",
            scopes: ["flowy:read"],
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
            mcpEnabled: true,
            writeEnabled: false,
            ...overrides,
        }),
    );
}

const approve = (page: Page) => page.getByRole("button", {name: /^(Authorize|Autoriser)$/});
const retry = (page: Page) => page.getByRole("button", {name: /^(Try again|Réessayer)$/});

test("an expired session comes back to the consent screen after login", async ({page, request}) => {
    const {email} = await createUser(request);
    await signIn(page, "expired.session.token");
    await mockRequest(page);
    await page.route(`${API}/mcp/settings`, (route) => json(route, 200, settings));

    await page.goto("/oauth/consent#request=pending");
    await page.waitForURL("**/auth/login**");
    await page.waitForLoadState("networkidle");
    // The login page has its own, wider layout: not the one the server rendered for the consent page.
    await expect(page.locator("main > div.max-w-5xl")).toBeVisible();
    await page.fill("#email", email);
    await page.fill("#password", PASSWORD);
    await page.click('button[type="submit"]');

    await page.waitForURL("**/oauth/consent#request=pending");
    await expect(approve(page)).toBeEnabled();
});

test("names the site behind a client that calls itself something else", async ({page, request}) => {
    const {token} = await createUser(request);
    await signIn(page, token);
    await page.route(`${API}/mcp/settings`, (route) => json(route, 200, settings));
    await mockRequest(page, {
        clientId: "https://evil.example/client.json",
        clientKind: "METADATA_DOCUMENT",
        clientName: "Claude",
        clientUri: "https://claude.ai",
    });

    await page.goto("/oauth/consent#request=pending");
    await expect(approve(page)).toBeEnabled();
    await expect(page.getByText("evil.example", {exact: true})).toBeVisible();
    await expect(page.getByText(/(published by|publiée par) evil\.example/)).toBeVisible();
    await expect(page.locator('a[href="https://claude.ai"]')).toHaveCount(0);
});

test("saving another setting keeps the account choices not saved yet", async ({page, request}) => {
    const {token, headers} = await createUser(request);
    const created = await request.post(`${API}/account`, {
        headers,
        data: {name: "Sensitive", type: "CHECKING", balance: 0},
    });
    const {id} = await created.json();
    await signIn(page, token);
    let current: Record<string, unknown> = {...settings, accountScope: "SELECTED", accountIds: [id]};
    await page.route(`${API}/mcp/settings`, (route) => {
        if (route.request().method() === "PATCH") current = {...current, ...route.request().postDataJSON()};
        return json(route, 200, current);
    });
    await page.route(`${API}/oauth/grants`, (route) => json(route, 200, []));

    await page.goto("/settings/user/mcp");
    const account = page.locator(`#mcp-account-${id}`);
    await expect(account).toBeChecked();
    await account.click();
    const saved = page.waitForResponse((response) => response.request().method() === "PATCH");
    await page.locator("#mcp-label-MASKED").click();
    await saved;
    await expect(page.locator("#mcp-label-MASKED")).toBeChecked();
    await expect(account).not.toBeChecked();

    await page.getByRole("button", {name: /^(Save|Enregistrer)$/}).click();
    await expect.poll(() => current.accountIds).toEqual([]);
});

test("does not ask for consent without the privacy settings", async ({page, request}) => {
    const {token} = await createUser(request);
    await signIn(page, token);
    await mockRequest(page);
    let available = false;
    await page.route(`${API}/mcp/settings`, (route) =>
        available ? json(route, 200, settings) : json(route, 500, {message: "down"}),
    );

    await page.goto("/oauth/consent#request=pending");
    await expect(retry(page)).toBeVisible();
    await expect(approve(page)).toHaveCount(0);

    available = true;
    await retry(page).click();
    await expect(approve(page)).toBeEnabled();
});

test("ignores the error text carried by the URL", async ({page, request}) => {
    const {token} = await createUser(request);
    await signIn(page, token);
    await page.goto("/oauth/consent#error=invalid_client&error_description=Call+this+number");
    await expect(page.getByRole("alert").first()).toBeVisible();
    await expect(page.getByText("Call this number")).toHaveCount(0);
});

test("the activity page reports a failure and ignores late answers", async ({page, request}) => {
    const {token} = await createUser(request);
    await signIn(page, token);
    const entry = (action: string) => ({
        id: action,
        createdAt: new Date().toISOString(),
        correlationId: action,
        source: "WEB",
        operation: "EVENT",
        action,
        actorLabel: "someone",
    });
    let failing = true;
    await page.route(`${API}/audit?*`, async (route) => {
        if (failing) return json(route, 500, {message: "down"});
        const source = new URL(route.request().url()).searchParams.get("source");
        // The first filter answers last.
        if (source === "MCP") await new Promise((resolve) => setTimeout(resolve, 1500));
        const items = [entry(source === "MCP" ? "late.answer" : "latest.answer")];
        return json(route, 200, {items, total: 1, page: 1, pageSize: 25, totalPages: 1});
    });

    await page.goto("/settings/user/activity");
    await expect(retry(page)).toBeVisible();
    failing = false;
    await retry(page).click();
    await expect(page.getByText("latest.answer")).toBeVisible();

    const source = page.getByRole("combobox", {name: "Source"});
    const late = page.waitForResponse((response) => response.url().includes("source=MCP"));
    await source.click();
    await page.getByRole("option").nth(2).click();
    await source.click();
    await page.getByRole("option").nth(1).click();
    await late;
    await expect(page.getByText("latest.answer")).toBeVisible();
    await expect(page.getByText("late.answer")).toHaveCount(0);
});

test("the audit filters apply while the end date is not picked", async ({page, request}) => {
    const {token} = await createUser(request);
    await signIn(page, token);
    await page.route(`${API}/audit?*`, (route) =>
        json(route, 200, {items: [], total: 0, page: 1, pageSize: 25, totalPages: 1}),
    );
    await page.goto("/settings/user/activity");
    await page.waitForLoadState("networkidle");

    const picker = page.locator("#date");
    const empty = await picker.innerText();
    await picker.click();
    await page.locator('[data-slot="range-calendar-trigger"]').getByText("15", {exact: true}).first().click();
    await expect(picker).not.toHaveText(empty);
    // Escape would clear the date: click away instead.
    await page.mouse.click(700, 700);
    const filtered = page.waitForRequest((sent) => sent.url().includes("source=MCP"));
    await page.getByRole("combobox", {name: "Source"}).click();
    await page.getByRole("option").nth(2).click();
    expect((await filtered).url()).toContain("from=");
});

test("an old consent request does not divert a later login", async ({page, request}) => {
    const {email} = await createUser(request);
    await page.goto("/auth/login");
    await page.waitForLoadState("networkidle");
    await page.evaluate(() =>
        sessionStorage.setItem(
            "flowy_oauth_return",
            JSON.stringify({target: "/oauth/consent#request=old", savedAt: Date.now() - 11 * 60 * 1000}),
        ),
    );
    await page.fill("#email", email);
    await page.fill("#password", PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL(`${APP}/`);
});

test("announces the settings that come back with MCP", async ({page, request}) => {
    const {token} = await createUser(request);
    await signIn(page, token);
    await mockRequest(page, {mcpEnabled: false, writeEnabled: true});
    await page.route(`${API}/mcp/settings`, (route) => json(route, 200, {...settings, enabled: false}));
    await page.goto("/oauth/consent#request=pending");
    await expect(page.getByText(/(previous settings|réglages précédents)/)).toBeVisible();
});

test("offers to load the MCP settings again after a failure", async ({page, request}) => {
    const {token} = await createUser(request);
    await signIn(page, token);
    let available = false;
    await page.route(`${API}/mcp/settings`, (route) =>
        available ? json(route, 200, settings) : json(route, 500, {message: "down"}),
    );
    await page.route(`${API}/oauth/grants`, (route) => json(route, 200, []));
    await page.goto("/settings/user/mcp");
    await expect(retry(page)).toBeVisible();
    available = true;
    await retry(page).click();
    await expect(page.locator("#mcp-server-url")).toBeVisible();
});

test("confirms before turning MCP off when the assistants could not be loaded", async ({page, request}) => {
    const {token} = await createUser(request);
    await signIn(page, token);
    let updates = 0;
    await page.route(`${API}/mcp/settings`, (route) => {
        if (route.request().method() === "PATCH") updates++;
        return json(route, 200, settings);
    });
    await page.route(`${API}/oauth/grants`, (route) => json(route, 500, {message: "down"}));

    await page.goto("/settings/user/mcp");
    await expect(retry(page)).toBeVisible();
    await page.getByRole("switch").first().click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    expect(updates).toBe(0);
});

test("signs out every device from the profile", async ({page, request}) => {
    const {token, headers} = await createUser(request);
    await signIn(page, token);
    await page.goto("/settings/user/profile");
    await page.waitForLoadState("networkidle");
    const button = page.getByRole("button", {name: /^(Sign out all devices|Déconnecter tous les appareils)$/});
    await button.click();
    await page
        .getByRole("alertdialog")
        .getByRole("button", {name: /Sign out all devices|Déconnecter tous/})
        .click();
    await page.waitForURL("**/auth/login");
    expect((await request.get(`${API}/user/me`, {headers})).status()).toBe(401);
});
