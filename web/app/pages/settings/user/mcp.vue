<script lang="ts" setup>
import type {AcceptableValue} from "reka-ui";
import {computed, onMounted, ref} from "vue";
import {useI18n} from "vue-i18n";
import {toast} from "vue-sonner";
import {useClipboard} from "@vueuse/core";
import {Alert, AlertDescription, AlertTitle} from "@/components/ui/alert";
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {Avatar, AvatarFallback, AvatarImage} from "@/components/ui/avatar";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from "@/components/ui/card";
import {Checkbox} from "@/components/ui/checkbox";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {RadioGroup, RadioGroupItem} from "@/components/ui/radio-group";
import {Skeleton} from "@/components/ui/skeleton";
import {Switch} from "@/components/ui/switch";
import AccountSharedBadge from "@/components/accounts/AccountSharedBadge.vue";
import {
    MCP_WRITE_SCOPE,
    useMcp,
    verifiedClientHost,
    type McpAccountScope,
    type McpLabelMode,
    type McpSettings,
    type McpSettingsUpdate,
    type OAuthGrant,
} from "~/composables/useMcp";
import {useAccountStore} from "~/stores/account.store";

const LABEL_MODES: McpLabelMode[] = ["MASKED", "FULL", "NONE"];

const {t, locale} = useI18n();
const {copy} = useClipboard({legacy: true});
const mcp = useMcp();
const accountStore = useAccountStore();

const settings = ref<McpSettings | null>(null);
/** `null` until loaded, or when loading failed. */
const grants = ref<OAuthGrant[] | null>(null);
const loading = ref(true);
const saving = ref(false);
const grantsLoading = ref(false);

const selectedAccountIds = ref<string[]>([]);
const savingAccounts = ref(false);
const accountsFailed = ref(false);

const disableDialogOpen = ref(false);
const grantToRevoke = ref<OAuthGrant | null>(null);
const revoking = ref(false);

const instanceEnabled = computed(() => settings.value?.instanceEnabled ?? false);
const controlsDisabled = computed(() => !instanceEnabled.value || saving.value || loading.value);
const optionsDisabled = computed(() => controlsDisabled.value || !settings.value?.enabled);

const accountSelectionDirty = computed(() => {
    const saved = new Set(settings.value?.accountIds ?? []);
    const current = selectedAccountIds.value;
    return current.length !== saved.size || current.some((id) => !saved.has(id));
});

const dateTimeFormatter = computed(
    () => new Intl.DateTimeFormat(locale.value || "en-US", {dateStyle: "medium", timeStyle: "short"}),
);

function formatDate(iso: string | null): string {
    if (!iso) return t("mcp.clients.neverUsed");
    try {
        return dateTimeFormatter.value.format(new Date(iso));
    } catch {
        return iso;
    }
}

function initials(name: string): string {
    return (name.trim()[0] ?? "?").toUpperCase();
}

function applySettings(next: McpSettings) {
    settings.value = next;
    selectedAccountIds.value = [...next.accountIds];
}

async function loadGrants() {
    grantsLoading.value = true;
    try {
        grants.value = await mcp.listGrants();
    } catch {
        grants.value = null;
    } finally {
        grantsLoading.value = false;
    }
}

async function loadSettings() {
    loading.value = true;
    try {
        applySettings(await mcp.getSettings());
    } catch {
        settings.value = null;
    } finally {
        loading.value = false;
    }
}

async function loadAccounts() {
    accountsFailed.value = false;
    try {
        await accountStore.fetchAccounts();
    } catch {
        accountsFailed.value = true;
    }
}

onMounted(async () => {
    await loadSettings();
    await loadGrants();
    if (!accountStore.hasFetched) await loadAccounts();
});

async function save(payload: McpSettingsUpdate): Promise<boolean> {
    saving.value = true;
    try {
        const next = await mcp.updateSettings(payload);
        // The other settings save on change, the account list on its own button: keep what is not saved yet.
        const draft = !payload.accountIds && accountSelectionDirty.value ? selectedAccountIds.value : null;
        applySettings(next);
        if (draft) selectedAccountIds.value = draft;
        toast.success(t("mcp.toasts.saved"));
        return true;
    } catch {
        return false;
    } finally {
        saving.value = false;
    }
}

function onEnabledChange(value: boolean) {
    // Turning MCP off disconnects every assistant: skip the confirmation only when there is none.
    if (!value && grants.value?.length !== 0) {
        disableDialogOpen.value = true;
        return;
    }
    void toggleEnabled(value);
}

async function toggleEnabled(value: boolean) {
    const ok = await save({enabled: value});
    disableDialogOpen.value = false;
    if (ok && !value) await loadGrants();
}

function onLabelModeChange(value: AcceptableValue) {
    const mode = String(value) as McpLabelMode;
    if (mode === settings.value?.labelMode) return;
    void save({labelMode: mode});
}

function onWriteChange(value: boolean) {
    void save({writeEnabled: value});
}

function onScopeChange(value: AcceptableValue) {
    const scope = String(value) as McpAccountScope;
    if (scope === settings.value?.accountScope) return;
    void save({accountScope: scope});
}

function toggleAccount(id: string, checked: boolean) {
    const next = selectedAccountIds.value.filter((existing) => existing !== id);
    if (checked) next.push(id);
    selectedAccountIds.value = next;
}

async function saveAccountSelection() {
    savingAccounts.value = true;
    try {
        await save({accountScope: "SELECTED", accountIds: selectedAccountIds.value});
    } finally {
        savingAccounts.value = false;
    }
}

async function copyServerUrl() {
    if (!settings.value?.serverUrl) return;
    try {
        await copy(settings.value.serverUrl);
        toast.success(t("mcp.connection.urlCopied"));
    } catch {
        toast.error(t("mcp.errors.copy"));
    }
}

async function confirmRevoke() {
    const grant = grantToRevoke.value;
    if (!grant) return;
    revoking.value = true;
    try {
        await mcp.revokeGrant(grant.id);
        grants.value = grants.value?.filter((g) => g.id !== grant.id) ?? null;
        grantToRevoke.value = null;
    } catch {
        // Toast already handled by the composable.
    } finally {
        revoking.value = false;
    }
}
</script>

<template>
    <div class="w-full">
        <div class="mx-auto flex w-full max-w-4xl flex-col gap-6 py-6">
            <div class="flex items-center gap-3">
                <div class="relative">
                    <span aria-hidden="true" class="bg-brand-gradient-soft absolute inset-0 rounded-xl blur-md"></span>
                    <div
                        class="bg-brand-gradient-soft border-border/60 relative flex size-12 items-center justify-center rounded-xl border">
                        <Icon class="text-primary size-6" name="iconoir:sparks" />
                    </div>
                </div>
                <div>
                    <h1 class="font-heading text-2xl font-semibold tracking-tight">{{ t("mcp.title") }}</h1>
                    <p class="text-muted-foreground text-sm">{{ t("mcp.subtitle") }}</p>
                </div>
            </div>

            <div v-if="loading" class="flex flex-col gap-6">
                <Skeleton class="h-48 w-full" />
                <Skeleton class="h-40 w-full" />
            </div>

            <template v-else-if="settings">
                <Alert v-if="!instanceEnabled">
                    <Icon class="size-4" name="iconoir:info-circle" />
                    <AlertTitle>{{ t("mcp.instanceDisabled.title") }}</AlertTitle>
                    <AlertDescription>{{ t("mcp.instanceDisabled.description") }}</AlertDescription>
                </Alert>

                <Card>
                    <CardHeader>
                        <CardTitle>{{ t("mcp.connection.title") }}</CardTitle>
                        <CardDescription>{{ t("mcp.connection.description") }}</CardDescription>
                    </CardHeader>
                    <CardContent class="flex flex-col gap-4">
                        <div class="flex items-center justify-between gap-4">
                            <div class="flex flex-col gap-1">
                                <Label for="mcp-enabled">{{ t("mcp.connection.enable") }}</Label>
                                <p class="text-muted-foreground text-xs">{{ t("mcp.connection.enableHint") }}</p>
                            </div>
                            <Switch
                                id="mcp-enabled"
                                :aria-label="t('mcp.connection.enable')"
                                :disabled="controlsDisabled"
                                :model-value="settings.enabled"
                                @update:model-value="onEnabledChange" />
                        </div>

                        <div class="flex flex-col gap-2">
                            <Label for="mcp-server-url">{{ t("mcp.connection.serverUrl") }}</Label>
                            <div class="flex items-center gap-2">
                                <Input
                                    id="mcp-server-url"
                                    :model-value="settings.serverUrl"
                                    class="font-mono text-xs"
                                    readonly
                                    @focus="($event.target as HTMLInputElement).select()" />
                                <Button
                                    :aria-label="t('mcp.connection.copyUrl')"
                                    :disabled="!settings.serverUrl"
                                    :title="t('mcp.connection.copyUrl')"
                                    size="icon"
                                    variant="outline"
                                    @click="copyServerUrl">
                                    <Icon class="size-4" name="iconoir:copy" />
                                </Button>
                            </div>
                        </div>

                        <div class="bg-muted/40 flex flex-col gap-2 rounded-lg p-3 text-sm">
                            <p class="font-medium">{{ t("mcp.connection.howTo") }}</p>
                            <ol class="text-muted-foreground flex list-decimal flex-col gap-1 pl-5 text-xs">
                                <li>{{ t("mcp.connection.steps.enable") }}</li>
                                <li>{{ t("mcp.connection.steps.add") }}</li>
                                <li>{{ t("mcp.connection.steps.authorize") }}</li>
                            </ol>
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader>
                        <CardTitle>{{ t("mcp.labels.title") }}</CardTitle>
                        <CardDescription>{{ t("mcp.labels.description") }}</CardDescription>
                    </CardHeader>
                    <CardContent>
                        <RadioGroup
                            :disabled="optionsDisabled"
                            :model-value="settings.labelMode"
                            class="gap-2"
                            @update:model-value="onLabelModeChange">
                            <Label
                                v-for="mode in LABEL_MODES"
                                :key="mode"
                                :for="`mcp-label-${mode}`"
                                class="border-border/60 has-data-[state=checked]:border-primary/60 has-data-[state=checked]:bg-primary/5 flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal">
                                <RadioGroupItem :id="`mcp-label-${mode}`" :value="mode" class="mt-0.5" />
                                <div class="flex flex-col gap-1">
                                    <span class="flex items-center gap-2 text-sm font-medium">
                                        {{ t(`mcp.labels.modes.${mode}.title`) }}
                                        <Badge v-if="mode === 'MASKED'" variant="secondary">
                                            {{ t("mcp.labels.default") }}
                                        </Badge>
                                    </span>
                                    <span class="text-muted-foreground text-xs">
                                        {{ t(`mcp.labels.modes.${mode}.description`) }}
                                    </span>
                                </div>
                            </Label>
                        </RadioGroup>
                        <p class="text-muted-foreground pt-3 text-xs">{{ t("mcp.labels.recurringNote") }}</p>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader>
                        <CardTitle>{{ t("mcp.write.title") }}</CardTitle>
                        <CardDescription>{{ t("mcp.write.description") }}</CardDescription>
                    </CardHeader>
                    <CardContent class="flex flex-col gap-4">
                        <div class="flex items-center justify-between gap-4">
                            <Label for="mcp-write">{{ t("mcp.write.enable") }}</Label>
                            <Switch
                                id="mcp-write"
                                :aria-label="t('mcp.write.enable')"
                                :disabled="optionsDisabled"
                                :model-value="settings.writeEnabled"
                                @update:model-value="onWriteChange" />
                        </div>
                        <Alert v-if="settings.writeEnabled" variant="destructive">
                            <Icon class="size-4" name="iconoir:warning-triangle" />
                            <AlertTitle>{{ t("mcp.write.warningTitle") }}</AlertTitle>
                            <AlertDescription>{{ t("mcp.write.warning") }}</AlertDescription>
                        </Alert>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader>
                        <CardTitle>{{ t("mcp.accounts.title") }}</CardTitle>
                        <CardDescription>{{ t("mcp.accounts.description") }}</CardDescription>
                    </CardHeader>
                    <CardContent class="flex flex-col gap-4">
                        <RadioGroup
                            :disabled="optionsDisabled"
                            :model-value="settings.accountScope"
                            class="gap-2"
                            @update:model-value="onScopeChange">
                            <div class="flex items-start gap-3">
                                <RadioGroupItem id="mcp-scope-all" class="mt-0.5" value="ALL" />
                                <Label class="flex flex-col items-start gap-1 font-normal" for="mcp-scope-all">
                                    <span class="text-sm font-medium">{{ t("mcp.accounts.all") }}</span>
                                    <span class="text-muted-foreground text-xs">{{ t("mcp.accounts.allHint") }}</span>
                                </Label>
                            </div>
                            <div class="flex items-start gap-3">
                                <RadioGroupItem id="mcp-scope-selected" class="mt-0.5" value="SELECTED" />
                                <Label class="flex flex-col items-start gap-1 font-normal" for="mcp-scope-selected">
                                    <span class="text-sm font-medium">{{ t("mcp.accounts.selected") }}</span>
                                    <span class="text-muted-foreground text-xs">
                                        {{ t("mcp.accounts.selectedHint") }}
                                    </span>
                                </Label>
                            </div>
                        </RadioGroup>

                        <div v-if="settings.accountScope === 'SELECTED'" class="flex flex-col gap-3">
                            <ul
                                v-if="accountStore.accounts.length"
                                class="divide-border flex flex-col divide-y rounded-lg border">
                                <li v-for="account in accountStore.accounts" :key="account.id">
                                    <Label
                                        :for="`mcp-account-${account.id}`"
                                        class="flex cursor-pointer items-center gap-3 p-3 font-normal">
                                        <Checkbox
                                            :id="`mcp-account-${account.id}`"
                                            :disabled="optionsDisabled"
                                            :model-value="selectedAccountIds.includes(account.id)"
                                            @update:model-value="(v) => toggleAccount(account.id, v === true)" />
                                        <span class="min-w-0 flex-1 truncate text-sm">{{ account.name }}</span>
                                        <AccountSharedBadge :access="account.access" />
                                    </Label>
                                </li>
                            </ul>
                            <p v-else-if="accountStore.hasFetched" class="text-muted-foreground text-sm">
                                {{ t("mcp.accounts.none") }}
                            </p>
                            <div
                                v-else-if="accountsFailed"
                                class="text-muted-foreground flex items-center justify-between gap-3 text-sm"
                                role="alert">
                                {{ t("account.store.errors.fetchAccounts") }}
                                <Button size="sm" variant="outline" @click="loadAccounts">
                                    {{ t("common.retry") }}
                                </Button>
                            </div>
                            <Skeleton v-else class="h-12 w-full" />
                            <div class="flex items-center justify-between gap-2">
                                <span class="text-muted-foreground text-xs">
                                    {{ t("mcp.accounts.selectedCount", selectedAccountIds.length) }}
                                </span>
                                <Button
                                    :disabled="optionsDisabled || !accountSelectionDirty || savingAccounts"
                                    size="sm"
                                    @click="saveAccountSelection">
                                    {{ savingAccounts ? t("common.saving") : t("common.save") }}
                                </Button>
                            </div>
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader>
                        <div class="flex items-center justify-between gap-3">
                            <div class="min-w-0">
                                <CardTitle>{{ t("mcp.clients.title") }}</CardTitle>
                                <CardDescription>{{ t("mcp.clients.description") }}</CardDescription>
                            </div>
                            <Badge v-if="grants?.length" variant="outline">
                                {{ t("mcp.clients.count", grants.length) }}
                            </Badge>
                        </div>
                    </CardHeader>
                    <CardContent>
                        <div v-if="grantsLoading" class="flex flex-col gap-2">
                            <Skeleton class="h-12 w-full" />
                        </div>
                        <div
                            v-else-if="!grants"
                            class="border-border/60 text-muted-foreground flex flex-col items-center gap-3 rounded-lg border border-dashed py-8 text-center text-sm"
                            role="alert">
                            {{ t("mcp.errors.loadClients") }}
                            <Button size="sm" variant="outline" @click="loadGrants">{{ t("common.retry") }}</Button>
                        </div>
                        <ul v-else-if="grants.length" class="divide-border divide-y">
                            <li
                                v-for="grant in grants"
                                :key="grant.id"
                                class="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                                <Avatar class="size-9 shrink-0 rounded-lg">
                                    <AvatarImage v-if="grant.logoUri" :alt="grant.clientName" :src="grant.logoUri" />
                                    <AvatarFallback class="rounded-lg text-xs font-semibold">
                                        {{ initials(grant.clientName) }}
                                    </AvatarFallback>
                                </Avatar>
                                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <p class="truncate text-sm font-medium">{{ grant.clientName }}</p>
                                        <Badge variant="outline">{{ t("mcp.scopes.read") }}</Badge>
                                        <Badge v-if="grant.scopes.includes(MCP_WRITE_SCOPE)" variant="secondary">
                                            {{ t("mcp.scopes.write") }}
                                        </Badge>
                                    </div>
                                    <p
                                        v-if="verifiedClientHost(grant) ?? grant.clientUri"
                                        class="text-muted-foreground truncate text-xs">
                                        {{ verifiedClientHost(grant) ?? grant.clientUri }}
                                    </p>
                                    <p class="text-muted-foreground text-xs">
                                        {{ t("mcp.clients.lastUsed", {date: formatDate(grant.lastUsedAt)}) }}
                                        -
                                        {{ t("mcp.clients.connectedAt", {date: formatDate(grant.createdAt)}) }}
                                    </p>
                                </div>
                                <Button size="sm" variant="destructive" @click="grantToRevoke = grant">
                                    {{ t("mcp.clients.disconnect") }}
                                </Button>
                            </li>
                        </ul>
                        <div
                            v-else
                            class="border-border/60 text-muted-foreground rounded-lg border border-dashed py-8 text-center text-sm">
                            {{ t("mcp.clients.empty") }}
                        </div>
                    </CardContent>
                </Card>
            </template>

            <div
                v-else
                class="border-border/60 text-muted-foreground flex flex-col items-center gap-3 rounded-lg border border-dashed py-12 text-center text-sm"
                role="alert">
                {{ t("mcp.errors.load") }}
                <Button size="sm" variant="outline" @click="loadSettings">{{ t("common.retry") }}</Button>
            </div>
        </div>

        <AlertDialog :open="disableDialogOpen" @update:open="(open) => !open && !saving && (disableDialogOpen = false)">
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{{ t("mcp.disableDialog.title") }}</AlertDialogTitle>
                    <AlertDialogDescription>{{ t("mcp.disableDialog.description") }}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel :disabled="saving">{{ t("common.cancel") }}</AlertDialogCancel>
                    <Button :disabled="saving" variant="destructive" @click="toggleEnabled(false)">
                        {{ saving ? t("common.processing") : t("mcp.disableDialog.confirm") }}
                    </Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>

        <AlertDialog
            :open="Boolean(grantToRevoke)"
            @update:open="(open) => !open && !revoking && (grantToRevoke = null)">
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{{ t("mcp.clients.disconnectTitle") }}</AlertDialogTitle>
                    <AlertDialogDescription v-if="grantToRevoke">
                        {{ t("mcp.clients.disconnectDescription", {client: grantToRevoke.clientName}) }}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel :disabled="revoking">{{ t("common.cancel") }}</AlertDialogCancel>
                    <Button :disabled="revoking" variant="destructive" @click="confirmRevoke">
                        {{ revoking ? t("common.processing") : t("mcp.clients.disconnect") }}
                    </Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    </div>
</template>
