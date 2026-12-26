<script lang="ts" setup>
import {computed, onMounted, ref} from "vue";
import {useI18n} from "vue-i18n";
import {useRouter} from "#app";
import {Alert, AlertDescription, AlertTitle} from "@/components/ui/alert";
import {Avatar, AvatarFallback, AvatarImage} from "@/components/ui/avatar";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Skeleton} from "@/components/ui/skeleton";
import {
    errorStatus,
    MCP_WRITE_SCOPE,
    useMcp,
    verifiedClientHost,
    type McpSettings,
    type OAuthAuthorizationRequest,
} from "~/composables/useMcp";
import {useAuthStore} from "~/stores/auth.store";
import {useUserStore} from "~/stores/user.store";
import {OAUTH_CONSENT_PATH, rememberOAuthReturn} from "~/utils/oauth";

definePageMeta({
    layout: "centered",
    pageTransition: {name: "fade", mode: "out-in", appear: true},
});

/** `retry`: the request may still be valid, loading it again can work. */
type ConsentError = {title: string; message: string; retry?: boolean};

const {t} = useI18n();
const router = useRouter();
const mcp = useMcp();
const authStore = useAuthStore();
const userStore = useUserStore();

const loading = ref(true);
const requestId = ref<string | null>(null);
const request = ref<OAuthAuthorizationRequest | null>(null);
const settings = ref<McpSettings | null>(null);
const error = ref<ConsentError | null>(null);
const enabling = ref(false);
const deciding = ref<"approve" | "deny" | null>(null);
const redirecting = ref(false);

const writeRequested = computed(() => request.value?.scopes.includes(MCP_WRITE_SCOPE) ?? false);
const writeGranted = computed(() => writeRequested.value && (request.value?.writeEnabled ?? false));
const clientHost = computed(() => (request.value ? verifiedClientHost(request.value) : null));
const labelMode = computed(() => settings.value?.labelMode ?? "MASKED");
const clientInitial = computed(() => (request.value?.clientName.trim()[0] ?? "?").toUpperCase());

/** The code comes from the URL, which anyone can forge: only known texts are shown. */
function errorFor(code: string): ConsentError {
    if (code === "temporarily_unavailable") {
        return {title: t("oauthConsent.errors.unavailableTitle"), message: t("oauthConsent.errors.instanceDisabled")};
    }
    return {
        title: t("oauthConsent.errors.invalidTitle"),
        message:
            code === "invalid_client" ? t("oauthConsent.errors.invalidClient") : t("oauthConsent.errors.invalidRequest"),
    };
}

function errorFromStatus(err: unknown): ConsentError {
    const status = errorStatus(err);
    if (status === 404) {
        return {title: t("oauthConsent.errors.expiredTitle"), message: t("oauthConsent.errors.expired")};
    }
    if (status === 403) {
        return {title: t("oauthConsent.errors.unavailableTitle"), message: t("oauthConsent.errors.forbidden")};
    }
    return {title: t("oauthConsent.errors.genericTitle"), message: t("oauthConsent.errors.generic"), retry: true};
}

async function loadRequest() {
    if (!requestId.value) return;
    loading.value = true;
    error.value = null;
    try {
        const [req, mcpSettings] = await Promise.allSettled([
            mcp.getAuthorizationRequest(requestId.value),
            mcp.getSettings(),
        ]);
        if (req.status === "rejected") {
            error.value = errorFromStatus(req.reason);
            return;
        }
        // Without the settings the screen cannot say what is shared: no consent on a guess.
        if (mcpSettings.status === "rejected") {
            error.value = errorFromStatus(mcpSettings.reason);
            return;
        }
        request.value = req.value;
        settings.value = mcpSettings.value;
        if (!settings.value.instanceEnabled) {
            error.value = {
                title: t("oauthConsent.errors.unavailableTitle"),
                message: t("oauthConsent.errors.instanceDisabled"),
            };
        }
    } finally {
        loading.value = false;
    }
}

onMounted(async () => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const errorCode = params.get("error");
    if (errorCode) {
        error.value = errorFor(errorCode);
        loading.value = false;
        return;
    }
    requestId.value = params.get("request");
    if (!requestId.value) {
        error.value = {title: t("oauthConsent.errors.invalidTitle"), message: t("oauthConsent.errors.invalidRequest")};
        loading.value = false;
        return;
    }
    await loadRequest();
});

async function enableAndContinue() {
    enabling.value = true;
    try {
        settings.value = await mcp.updateSettings({enabled: true});
        await loadRequest();
    } catch {
        // Toast already handled by the composable.
    } finally {
        enabling.value = false;
    }
}

async function decide(approve: boolean) {
    if (!requestId.value || deciding.value) return;
    deciding.value = approve ? "approve" : "deny";
    try {
        const {redirectUrl} = await mcp.decideAuthorizationRequest(requestId.value, approve);
        redirecting.value = true;
        window.location.href = redirectUrl;
    } catch (err) {
        error.value = errorFromStatus(err);
    } finally {
        deciding.value = null;
    }
}

async function switchAccount() {
    rememberOAuthReturn(`${OAUTH_CONSENT_PATH}${window.location.hash}`);
    authStore.logout();
    await router.push("/auth/login");
}
</script>

<template>
    <section class="bg-card border-border/60 flex flex-col gap-6 rounded-2xl border p-8 shadow-lg backdrop-blur-sm">
        <div v-if="loading" class="flex flex-col gap-4">
            <div class="flex items-center gap-3">
                <Skeleton class="size-12 rounded-xl" />
                <div class="flex flex-1 flex-col gap-2">
                    <Skeleton class="h-5 w-48" />
                    <Skeleton class="h-4 w-32" />
                </div>
            </div>
            <Skeleton class="h-32 w-full" />
            <Skeleton class="h-10 w-full" />
        </div>

        <div v-else-if="redirecting" class="flex flex-col items-center gap-3 py-4 text-center">
            <Icon class="text-primary size-10" name="svg-spinners:180-ring-with-bg" />
            <h1 class="font-heading text-xl font-semibold tracking-tight">{{ t("oauthConsent.redirecting") }}</h1>
            <p class="text-muted-foreground text-sm">{{ t("oauthConsent.redirectingHint") }}</p>
        </div>

        <div v-else-if="error" class="flex flex-col gap-4">
            <div class="flex items-center gap-3">
                <div class="bg-destructive/10 flex size-12 shrink-0 items-center justify-center rounded-xl">
                    <Icon class="text-destructive size-6" name="iconoir:warning-triangle" />
                </div>
                <h1 class="font-heading text-xl font-semibold tracking-tight">{{ error.title }}</h1>
            </div>
            <p class="text-muted-foreground text-sm" role="alert">{{ error.message }}</p>
            <Button v-if="error.retry" @click="loadRequest">{{ t("common.retry") }}</Button>
            <p v-else class="text-muted-foreground text-sm">{{ t("oauthConsent.errors.retryHint") }}</p>
            <Button as-child variant="outline">
                <NuxtLink to="/">{{ t("oauthConsent.backToFlowy") }}</NuxtLink>
            </Button>
        </div>

        <template v-else-if="request">
            <header class="flex items-center gap-3">
                <Avatar class="size-12 shrink-0 rounded-xl">
                    <AvatarImage v-if="request.logoUri" :alt="request.clientName" :src="request.logoUri" />
                    <AvatarFallback class="rounded-xl text-base font-semibold">{{ clientInitial }}</AvatarFallback>
                </Avatar>
                <div class="flex min-w-0 flex-col gap-0.5">
                    <h1 class="font-heading text-xl font-semibold tracking-tight">
                        {{ t("oauthConsent.title", {client: request.clientName}) }}
                    </h1>
                    <span v-if="clientHost" class="text-muted-foreground font-mono text-xs break-all">
                        {{ clientHost }}
                    </span>
                    <a
                        v-else-if="request.clientUri"
                        :href="request.clientUri"
                        class="text-primary truncate text-xs underline-offset-4 hover:underline"
                        rel="noopener noreferrer nofollow"
                        target="_blank">
                        {{ request.clientUri }}
                    </a>
                </div>
            </header>

            <p class="text-muted-foreground text-sm">
                {{ t("oauthConsent.subtitle", {client: request.clientName}) }}
            </p>

            <Alert v-if="!request.mcpEnabled">
                <Icon class="size-4" name="iconoir:info-circle" />
                <AlertTitle>{{ t("oauthConsent.mcpDisabled.title") }}</AlertTitle>
                <AlertDescription class="flex flex-col items-start gap-3">
                    <span>
                        {{
                            request.writeEnabled || labelMode !== "MASKED"
                                ? t("oauthConsent.mcpDisabled.descriptionRestored")
                                : t("oauthConsent.mcpDisabled.description")
                        }}
                    </span>
                    <Button :disabled="enabling" size="sm" @click="enableAndContinue">
                        <Icon v-if="enabling" class="size-4" name="svg-spinners:180-ring-with-bg" />
                        {{ t("oauthConsent.mcpDisabled.enable") }}
                    </Button>
                </AlertDescription>
            </Alert>

            <template v-else>
                <ul class="flex flex-col gap-3">
                    <li class="bg-muted/40 flex items-start gap-3 rounded-lg p-3">
                        <Icon class="text-primary mt-0.5 size-5 shrink-0" name="iconoir:eye" />
                        <div class="flex flex-col gap-0.5">
                            <span class="text-sm font-medium">{{ t("oauthConsent.permissions.read") }}</span>
                            <span class="text-muted-foreground text-xs">
                                {{ t("oauthConsent.permissions.readHint") }}
                            </span>
                        </div>
                    </li>
                    <li v-if="writeGranted" class="bg-destructive/10 flex items-start gap-3 rounded-lg p-3">
                        <Icon class="text-destructive mt-0.5 size-5 shrink-0" name="iconoir:edit-pencil" />
                        <div class="flex flex-col gap-0.5">
                            <span class="text-sm font-medium">{{ t("oauthConsent.permissions.write") }}</span>
                            <span class="text-muted-foreground text-xs">
                                {{ t("oauthConsent.permissions.writeHint") }}
                            </span>
                        </div>
                    </li>
                    <li v-else class="bg-muted/40 flex items-start gap-3 rounded-lg p-3">
                        <Icon class="text-muted-foreground mt-0.5 size-5 shrink-0" name="iconoir:lock" />
                        <div class="flex flex-col gap-0.5">
                            <span class="text-sm font-medium">{{ t("oauthConsent.permissions.writeOff") }}</span>
                            <span class="text-muted-foreground text-xs">
                                {{
                                    writeRequested
                                        ? t("oauthConsent.permissions.writeOffRequested")
                                        : t("oauthConsent.permissions.writeOffHint")
                                }}
                            </span>
                        </div>
                    </li>
                    <li class="bg-muted/40 flex items-start gap-3 rounded-lg p-3">
                        <Icon class="text-primary mt-0.5 size-5 shrink-0" name="iconoir:privacy-policy" />
                        <div class="flex flex-col gap-0.5">
                            <span class="flex items-center gap-2 text-sm font-medium">
                                {{ t("oauthConsent.permissions.labels") }}
                                <Badge variant="outline">{{ t(`mcp.labels.modes.${labelMode}.title`) }}</Badge>
                            </span>
                            <span class="text-muted-foreground text-xs">
                                {{ t(`mcp.labels.modes.${labelMode}.description`) }}
                            </span>
                        </div>
                    </li>
                    <li v-if="settings" class="bg-muted/40 flex items-start gap-3 rounded-lg p-3">
                        <Icon class="text-primary mt-0.5 size-5 shrink-0" name="iconoir:wallet" />
                        <div class="flex flex-col gap-0.5">
                            <span class="text-sm font-medium">{{ t("oauthConsent.permissions.accounts") }}</span>
                            <span class="text-muted-foreground text-xs">
                                {{
                                    settings.accountScope === "ALL"
                                        ? t("mcp.accounts.allHint")
                                        : t("oauthConsent.permissions.selectedAccounts", settings.accountIds.length)
                                }}
                            </span>
                        </div>
                    </li>
                </ul>

                <p class="text-muted-foreground text-xs">
                    {{ t("oauthConsent.settingsHint") }}
                    <NuxtLink class="text-primary underline-offset-4 hover:underline" to="/settings/user/mcp">
                        {{ t("oauthConsent.settingsLink") }}
                    </NuxtLink>
                </p>
            </template>

            <div class="border-border/60 flex flex-col gap-1 rounded-lg border p-3 text-xs">
                <span class="text-muted-foreground">{{ t("oauthConsent.redirectTo") }}</span>
                <span class="font-mono text-sm break-all">{{ request.redirectHost }}</span>
                <span class="text-muted-foreground pt-1">
                    {{
                        clientHost
                            ? t("oauthConsent.selfDeclaredClient", {host: clientHost})
                            : t("oauthConsent.unverifiedClient")
                    }}
                </span>
            </div>

            <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button :disabled="Boolean(deciding)" variant="outline" @click="decide(false)">
                    <Icon v-if="deciding === 'deny'" class="size-4" name="svg-spinners:180-ring-with-bg" />
                    {{ t("oauthConsent.deny") }}
                </Button>
                <Button
                    :disabled="Boolean(deciding) || !request.mcpEnabled"
                    class="bg-brand-gradient hover:shadow-glow text-white hover:brightness-110"
                    @click="decide(true)">
                    <Icon v-if="deciding === 'approve'" class="size-4" name="svg-spinners:180-ring-with-bg" />
                    {{ t("oauthConsent.approve") }}
                </Button>
            </div>

            <p v-if="userStore.user" class="text-muted-foreground text-center text-xs">
                {{ t("oauthConsent.signedInAs", {user: userStore.user.username}) }}
                <button class="text-primary underline-offset-4 hover:underline" type="button" @click="switchAccount">
                    {{ t("oauthConsent.switchAccount") }}
                </button>
            </p>
        </template>
    </section>
</template>
