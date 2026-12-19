<script lang="ts" setup>
import {useI18n} from "vue-i18n";
import AuditLogList from "@/components/settings/audit/AuditLogList.vue";

const {t} = useI18n();
</script>

<template>
    <div class="w-full">
        <div class="mx-auto flex w-full max-w-5xl flex-col gap-6 py-6">
            <div class="flex items-center gap-3">
                <div class="relative">
                    <span aria-hidden="true" class="bg-brand-gradient-soft absolute inset-0 rounded-xl blur-md"></span>
                    <div
                        class="bg-brand-gradient-soft border-border/60 relative flex size-12 items-center justify-center rounded-xl border">
                        <Icon class="text-primary size-6" name="iconoir:activity" />
                    </div>
                </div>
                <div>
                    <h1 class="font-heading text-2xl font-semibold tracking-tight">
                        {{ t("settings.activity.title") }}
                    </h1>
                    <p class="text-muted-foreground text-sm">{{ t("settings.activity.subtitle") }}</p>
                </div>
            </div>

            <AuditLogList endpoint="/audit" />
        </div>
    </div>
</template>
