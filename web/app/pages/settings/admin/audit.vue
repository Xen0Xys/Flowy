<script lang="ts" setup>
import {onMounted, ref} from "vue";
import {useI18n} from "vue-i18n";
import AuditLogList, {type AuditUserOption} from "@/components/settings/audit/AuditLogList.vue";
import {useUserStore} from "~/stores/user.store";

definePageMeta({
    middleware: ["admin"],
});

const userStore = useUserStore();
const {t} = useI18n();

const users = ref<AuditUserOption[]>([]);

onMounted(async () => {
    try {
        users.value = ((await userStore.listAdminUsers()) as AuditUserOption[]) ?? [];
    } catch {
        users.value = [];
    }
});
</script>

<template>
    <div class="w-full">
        <div class="mx-auto flex w-full max-w-6xl flex-col gap-6 py-6">
            <div class="flex items-center gap-3">
                <div class="relative">
                    <span aria-hidden="true" class="bg-brand-gradient-soft absolute inset-0 rounded-xl blur-md"></span>
                    <div
                        class="bg-brand-gradient-soft border-border/60 relative flex size-12 items-center justify-center rounded-xl border">
                        <Icon class="text-primary size-6" name="iconoir:journal" />
                    </div>
                </div>
                <div>
                    <h1 class="font-heading text-2xl font-semibold tracking-tight">
                        {{ t("settings.audit.title") }}
                    </h1>
                    <p class="text-muted-foreground text-sm">{{ t("settings.audit.subtitle") }}</p>
                </div>
            </div>

            <AuditLogList :users="users" endpoint="/admin/audit" show-request-info show-user-filter />
        </div>
    </div>
</template>
