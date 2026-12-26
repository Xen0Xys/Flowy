<script lang="ts" setup>
import {ref} from "vue";
import {useI18n} from "vue-i18n";
import {toast} from "vue-sonner";
import {useRouter} from "#app";
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {Button} from "@/components/ui/button";
import {useApi} from "~/composables/useApi";
import {useAuthStore} from "~/stores/auth.store";

const {t} = useI18n();
const {apiFetch} = useApi();
const authStore = useAuthStore();
const router = useRouter();

const open = ref(false);
const pending = ref(false);

async function signOutEverywhere() {
    pending.value = true;
    try {
        await apiFetch("/auth/logout/all", {method: "DELETE"});
        open.value = false;
        toast.success(t("profile.signOutEverywhere.done"));
        authStore.logout();
        await router.push("/auth/login");
    } catch (err: any) {
        toast.error(err?.data?.message ?? t("profile.signOutEverywhere.failed"));
    } finally {
        pending.value = false;
    }
}
</script>

<template>
    <div class="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
        <div>
            <div class="text-sm font-medium">{{ t("profile.signOutEverywhere.title") }}</div>
            <p class="text-muted-foreground text-xs">{{ t("profile.signOutEverywhere.description") }}</p>
        </div>
        <Button size="sm" type="button" variant="outline" @click="open = true">
            {{ t("profile.signOutEverywhere.button") }}
        </Button>

        <AlertDialog :open="open" @update:open="(next) => !next && !pending && (open = false)">
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{{ t("profile.signOutEverywhere.confirmTitle") }}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {{ t("profile.signOutEverywhere.confirmDescription") }}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel :disabled="pending">{{ t("common.cancel") }}</AlertDialogCancel>
                    <Button :disabled="pending" variant="destructive" @click="signOutEverywhere">
                        {{ pending ? t("common.processing") : t("profile.signOutEverywhere.button") }}
                    </Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    </div>
</template>
