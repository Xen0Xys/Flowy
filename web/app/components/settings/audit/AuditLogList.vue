<script lang="ts" setup>
import {computed, onMounted, ref, shallowRef, watch} from "vue";
import {useI18n} from "vue-i18n";
import {toast} from "vue-sonner";
import type {DateRange} from "reka-ui";
import {getLocalTimeZone} from "@internationalized/date";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Skeleton} from "@/components/ui/skeleton";
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@/components/ui/select";
import TransactionDateRangePicker from "@/components/transactions/TransactionDateRangePicker.vue";
import {cn} from "@/lib/utils";
import {useApi} from "~/composables/useApi";
import {useAccountStore} from "~/stores/account.store";
import {
    AUDIT_OPERATIONS,
    AUDIT_SOURCES,
    diffAuditValues,
    formatAuditValue,
    hasAuditPayload,
    type AuditLog,
    type AuditLogPage,
    type AuditOperation,
} from "~/utils/audit";

export type AuditUserOption = {
    id: string;
    username: string;
    email: string;
};

const props = withDefaults(
    defineProps<{
        endpoint: string;
        users?: AuditUserOption[];
        showUserFilter?: boolean;
        showRequestInfo?: boolean;
    }>(),
    {users: () => [], showUserFilter: false, showRequestInfo: false},
);

const PAGE_SIZE = 25;
const ALL = "all";

const {apiFetch} = useApi();
const accountStore = useAccountStore();
const {t, te, locale} = useI18n();

const loading = ref(true);
const failed = ref(false);
let latestRequestId = 0;
const page = ref(1);
const result = ref<AuditLogPage | null>(null);
const expanded = ref<Set<string>>(new Set());

const source = ref<string>(ALL);
const operation = ref<string>(ALL);
const accountId = ref<string>(ALL);
const actorUserId = ref<string>(ALL);
const dateRange = shallowRef<DateRange>({start: undefined, end: undefined});

const items = computed(() => result.value?.items ?? []);
const totalPages = computed(() => Math.max(result.value?.totalPages ?? 1, 1));
const hasActiveFilters = computed(
    () =>
        source.value !== ALL ||
        operation.value !== ALL ||
        accountId.value !== ALL ||
        actorUserId.value !== ALL ||
        Boolean(dateRange.value?.start),
);

const dateTimeFormatter = computed(
    () => new Intl.DateTimeFormat(locale.value || "en-US", {dateStyle: "medium", timeStyle: "medium"}),
);

function buildQuery(): Record<string, string | number> {
    const query: Record<string, string | number> = {page: page.value, pageSize: PAGE_SIZE};
    if (source.value !== ALL) query.source = source.value;
    if (operation.value !== ALL) query.operation = operation.value;
    if (accountId.value !== ALL) query.accountId = accountId.value;
    if (props.showUserFilter && actorUserId.value !== ALL) query.actorUserId = actorUserId.value;
    const start = dateRange.value?.start;
    if (start) {
        const from = start.toDate(getLocalTimeZone());
        const to = (dateRange.value.end ?? start).toDate(getLocalTimeZone());
        to.setHours(23, 59, 59, 999);
        query.from = from.toISOString();
        query.to = to.toISOString();
    }
    return query;
}

async function load() {
    // The filters stay usable while loading: only the latest request may write the list.
    const requestId = ++latestRequestId;
    loading.value = true;
    try {
        const next = await apiFetch<AuditLogPage>(props.endpoint, {query: buildQuery()});
        if (requestId !== latestRequestId) return;
        result.value = next;
        failed.value = false;
        expanded.value = new Set();
    } catch (err: any) {
        if (requestId !== latestRequestId) return;
        failed.value = true;
        toast.error(err?.data?.message ?? t("audit.errors.load"));
    } finally {
        if (requestId === latestRequestId) loading.value = false;
    }
}

watch([source, operation, accountId, actorUserId, dateRange], ([, , , , range], [, , , , previousRange]) => {
    // The end of the range is still being picked.
    if (range !== previousRange && range?.start && !range.end) return;
    if (page.value !== 1) page.value = 1;
    else void load();
});

watch(page, () => void load());

onMounted(async () => {
    await load();
    if (!props.showUserFilter && !accountStore.hasFetched) {
        try {
            await accountStore.fetchAccounts();
        } catch {
            // The account filter stays empty.
        }
    }
});

function resetFilters() {
    source.value = ALL;
    operation.value = ALL;
    accountId.value = ALL;
    actorUserId.value = ALL;
    dateRange.value = {start: undefined, end: undefined};
}

function toggle(id: string) {
    const next = new Set(expanded.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expanded.value = next;
}

function actionLabel(action: string): string {
    if (te(`audit.actions.${action}`)) return t(`audit.actions.${action}`);
    if (action.startsWith("mcp.")) return t("audit.mcpTool", {tool: action.slice("mcp.".length)});
    return action;
}

function operationIcon(op: AuditOperation): string {
    switch (op) {
        case "CREATE":
            return "iconoir:plus-circle";
        case "UPDATE":
            return "iconoir:edit-pencil";
        case "DELETE":
            return "iconoir:trash";
        case "READ":
            return "iconoir:eye";
        default:
            return "iconoir:flash";
    }
}

function operationVariant(op: AuditOperation): "default" | "secondary" | "destructive" | "outline" {
    if (op === "CREATE") return "default";
    if (op === "UPDATE") return "secondary";
    if (op === "DELETE") return "destructive";
    return "outline";
}

function actorText(entry: AuditLog): string {
    // The label is erased with the user, the id stays.
    const unnamed = entry.actorUserId ? t("audit.deletedUser") : t("audit.unknownActor");
    const actor = entry.actorLabel ?? (entry.source === "SYSTEM" ? t("audit.system") : unnamed);
    if (entry.source === "MCP" && entry.oauthClientName) {
        return t("audit.viaClient", {actor, client: entry.oauthClientName});
    }
    return actor;
}

function formatDate(iso: string): string {
    try {
        return dateTimeFormatter.value.format(new Date(iso));
    } catch {
        return iso;
    }
}

function changesOf(entry: AuditLog) {
    return entry.operation === "UPDATE" ? diffAuditValues(entry.before, entry.after) : [];
}
</script>

<template>
    <div class="flex flex-col gap-4">
        <div class="flex flex-wrap items-center gap-2">
            <Select v-if="showUserFilter" v-model="actorUserId">
                <SelectTrigger :aria-label="t('audit.filters.user')" class="w-44">
                    <SelectValue :placeholder="t('audit.filters.user')" />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem :value="ALL">{{ t("audit.filters.allUsers") }}</SelectItem>
                    <SelectItem v-for="user in users" :key="user.id" :title="user.email" :value="user.id">
                        <span class="truncate">{{ user.username }}</span>
                    </SelectItem>
                </SelectContent>
            </Select>

            <Select v-model="source">
                <SelectTrigger :aria-label="t('audit.filters.source')" class="w-36">
                    <SelectValue :placeholder="t('audit.filters.source')" />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem :value="ALL">{{ t("audit.filters.allSources") }}</SelectItem>
                    <SelectItem v-for="s in AUDIT_SOURCES" :key="s" :value="s">
                        {{ t(`audit.sources.${s}`) }}
                    </SelectItem>
                </SelectContent>
            </Select>

            <Select v-model="operation">
                <SelectTrigger :aria-label="t('audit.filters.operation')" class="w-40">
                    <SelectValue :placeholder="t('audit.filters.operation')" />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem :value="ALL">{{ t("audit.filters.allOperations") }}</SelectItem>
                    <SelectItem v-for="op in AUDIT_OPERATIONS" :key="op" :value="op">
                        {{ t(`audit.operations.${op}`) }}
                    </SelectItem>
                </SelectContent>
            </Select>

            <!-- The store only knows the accounts of the signed-in user, not the ones of the whole instance. -->
            <Select v-if="!showUserFilter" v-model="accountId">
                <SelectTrigger :aria-label="t('audit.filters.account')" class="w-44">
                    <SelectValue :placeholder="t('audit.filters.account')" />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem :value="ALL">{{ t("audit.filters.allAccounts") }}</SelectItem>
                    <SelectItem v-for="account in accountStore.accounts" :key="account.id" :value="account.id">
                        <span class="truncate">{{ account.name }}</span>
                    </SelectItem>
                </SelectContent>
            </Select>

            <TransactionDateRangePicker v-model="dateRange" />

            <Button v-if="hasActiveFilters" size="sm" variant="ghost" @click="resetFilters">
                <Icon class="size-4" name="iconoir:cancel" />
                {{ t("audit.filters.reset") }}
            </Button>

            <Button
                :aria-label="t('audit.refresh')"
                :disabled="loading"
                :title="t('audit.refresh')"
                class="ml-auto"
                size="icon-sm"
                variant="ghost"
                @click="load">
                <Icon :class="cn('size-4', loading && 'animate-spin')" name="iconoir:refresh" />
            </Button>
        </div>

        <div v-if="loading && (failed || !result)" class="flex flex-col gap-2">
            <Skeleton v-for="i in 6" :key="i" class="h-14 w-full" />
        </div>

        <div
            v-else-if="failed"
            class="border-border/60 text-muted-foreground flex flex-col items-center gap-3 rounded-lg border border-dashed py-12 text-center text-sm"
            role="alert">
            {{ t("audit.errors.load") }}
            <Button size="sm" variant="outline" @click="load">{{ t("common.retry") }}</Button>
        </div>

        <div
            v-else-if="items.length === 0"
            class="border-border/60 text-muted-foreground rounded-lg border border-dashed py-12 text-center text-sm">
            {{ hasActiveFilters ? t("audit.emptyFiltered") : t("audit.empty") }}
        </div>

        <ul v-else :class="cn('divide-border divide-y rounded-lg border', loading && 'opacity-60')">
            <li v-for="entry in items" :key="entry.id">
                <button
                    :aria-expanded="expanded.has(entry.id)"
                    class="hover:bg-muted/40 flex w-full items-start gap-3 p-3 text-left transition-colors"
                    type="button"
                    @click="toggle(entry.id)">
                    <div class="bg-muted flex size-8 shrink-0 items-center justify-center rounded-full">
                        <Icon :name="operationIcon(entry.operation)" class="text-muted-foreground size-4" />
                    </div>
                    <div class="flex min-w-0 flex-1 flex-col gap-1">
                        <div class="flex flex-wrap items-center gap-2">
                            <span class="text-sm font-medium">{{ actionLabel(entry.action) }}</span>
                            <Badge :variant="operationVariant(entry.operation)">
                                {{ t(`audit.operations.${entry.operation}`) }}
                            </Badge>
                            <Badge variant="outline">
                                <Icon v-if="entry.source === 'MCP'" name="iconoir:sparks" />
                                {{ t(`audit.sources.${entry.source}`) }}
                            </Badge>
                        </div>
                        <div class="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                            <span class="inline-flex items-center gap-1">
                                <Icon class="size-3.5" name="iconoir:user" />
                                {{ actorText(entry) }}
                            </span>
                            <span v-if="entry.accountName" class="inline-flex items-center gap-1">
                                <Icon class="size-3.5" name="iconoir:wallet" />
                                {{ entry.accountName }}
                            </span>
                            <span v-if="showRequestInfo && entry.ip" class="inline-flex items-center gap-1 font-mono">
                                <Icon class="size-3.5" name="iconoir:network" />
                                {{ entry.ip }}
                            </span>
                        </div>
                    </div>
                    <div class="flex shrink-0 items-center gap-2">
                        <time :datetime="entry.createdAt" class="text-muted-foreground text-xs tabular-nums">
                            {{ formatDate(entry.createdAt) }}
                        </time>
                        <Icon
                            :class="
                                cn(
                                    'text-muted-foreground size-4 transition-transform',
                                    expanded.has(entry.id) && 'rotate-180',
                                )
                            "
                            name="iconoir:nav-arrow-down" />
                    </div>
                </button>

                <div v-if="expanded.has(entry.id)" class="bg-muted/20 flex flex-col gap-4 border-t p-4 text-xs">
                    <dl class="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
                        <div class="flex flex-col gap-0.5">
                            <dt class="text-muted-foreground">{{ t("audit.details.action") }}</dt>
                            <dd class="font-mono break-all">{{ entry.action }}</dd>
                        </div>
                        <div v-if="entry.entityType" class="flex flex-col gap-0.5">
                            <dt class="text-muted-foreground">{{ t("audit.details.entity") }}</dt>
                            <dd class="font-mono break-all">
                                {{ entry.entityType }}<template v-if="entry.entityId"> / {{ entry.entityId }}</template>
                            </dd>
                        </div>
                        <div class="flex flex-col gap-0.5">
                            <dt class="text-muted-foreground">{{ t("audit.details.correlationId") }}</dt>
                            <dd class="font-mono break-all">{{ entry.correlationId }}</dd>
                        </div>
                        <div v-if="entry.oauthClientName" class="flex flex-col gap-0.5">
                            <dt class="text-muted-foreground">{{ t("audit.details.client") }}</dt>
                            <dd class="break-all">{{ entry.oauthClientName }}</dd>
                        </div>
                        <template v-if="showRequestInfo">
                            <div class="flex flex-col gap-0.5">
                                <dt class="text-muted-foreground">{{ t("audit.details.ip") }}</dt>
                                <dd class="font-mono break-all">{{ entry.ip ?? "-" }}</dd>
                            </div>
                            <div class="flex flex-col gap-0.5 sm:col-span-2">
                                <dt class="text-muted-foreground">{{ t("audit.details.userAgent") }}</dt>
                                <dd class="font-mono break-all">{{ entry.userAgent ?? "-" }}</dd>
                            </div>
                        </template>
                    </dl>

                    <div v-if="changesOf(entry).length" class="flex flex-col gap-2">
                        <p class="font-medium">{{ t("audit.details.changes") }}</p>
                        <div class="overflow-x-auto rounded-md border">
                            <table class="w-full text-left">
                                <thead class="bg-muted/60">
                                    <tr>
                                        <th class="px-3 py-2 font-medium">{{ t("audit.details.field") }}</th>
                                        <th class="px-3 py-2 font-medium">{{ t("audit.details.before") }}</th>
                                        <th class="px-3 py-2 font-medium">{{ t("audit.details.after") }}</th>
                                    </tr>
                                </thead>
                                <tbody class="divide-border divide-y">
                                    <tr v-for="change in changesOf(entry)" :key="change.key">
                                        <td class="px-3 py-2 font-mono">{{ change.key }}</td>
                                        <td class="text-destructive px-3 py-2 font-mono break-all whitespace-pre-wrap">
                                            {{ formatAuditValue(change.before) }}
                                        </td>
                                        <td
                                            class="px-3 py-2 font-mono break-all whitespace-pre-wrap text-emerald-600 dark:text-emerald-400">
                                            {{ formatAuditValue(change.after) }}
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div
                        v-else-if="hasAuditPayload(entry.before) || hasAuditPayload(entry.after)"
                        class="grid grid-cols-1 gap-3 lg:grid-cols-2">
                        <div v-if="hasAuditPayload(entry.before)" class="flex min-w-0 flex-col gap-1">
                            <p class="font-medium">{{ t("audit.details.before") }}</p>
                            <pre class="bg-background overflow-x-auto rounded-md border p-3 font-mono">{{
                                formatAuditValue(entry.before)
                            }}</pre>
                        </div>
                        <div v-if="hasAuditPayload(entry.after)" class="flex min-w-0 flex-col gap-1">
                            <p class="font-medium">{{ t("audit.details.after") }}</p>
                            <pre class="bg-background overflow-x-auto rounded-md border p-3 font-mono">{{
                                formatAuditValue(entry.after)
                            }}</pre>
                        </div>
                    </div>

                    <div v-if="hasAuditPayload(entry.metadata)" class="flex min-w-0 flex-col gap-1">
                        <p class="font-medium">{{ t("audit.details.metadata") }}</p>
                        <pre class="bg-background overflow-x-auto rounded-md border p-3 font-mono">{{
                            formatAuditValue(entry.metadata)
                        }}</pre>
                    </div>
                </div>
            </li>
        </ul>

        <div v-if="result && result.total > 0 && !failed" class="flex items-center justify-between gap-2">
            <span class="text-muted-foreground text-sm">{{ t("audit.total", result.total) }}</span>
            <div class="flex items-center gap-2">
                <Button
                    :aria-label="t('audit.previousPage')"
                    :disabled="page <= 1 || loading"
                    size="sm"
                    variant="ghost"
                    @click="page--">
                    <Icon class="size-4" name="iconoir:nav-arrow-left" />
                </Button>
                <span class="text-muted-foreground text-sm tabular-nums">
                    {{ t("audit.pagination", {page, total: totalPages}) }}
                </span>
                <Button
                    :aria-label="t('audit.nextPage')"
                    :disabled="page >= totalPages || loading"
                    size="sm"
                    variant="ghost"
                    @click="page++">
                    <Icon class="size-4" name="iconoir:nav-arrow-right" />
                </Button>
            </div>
        </div>
    </div>
</template>
