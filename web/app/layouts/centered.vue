<script lang="ts" setup>
import LanguageSwitcher from "~/components/common/LanguageSwitcher.vue";
</script>

<template>
    <main class="bg-background relative flex min-h-dvh items-center justify-center overflow-hidden p-6">
        <div aria-hidden="true" class="pointer-events-none absolute inset-0 -z-10">
            <div class="bg-brand-gradient absolute -top-40 -left-40 h-96 w-96 rounded-full opacity-20 blur-3xl"></div>
            <div
                class="bg-brand-gradient absolute -right-40 -bottom-40 h-96 w-96 rounded-full opacity-15 blur-3xl"></div>
        </div>

        <div class="absolute top-4 right-4 z-10">
            <LanguageSwitcher />
        </div>

        <div class="flex w-full max-w-lg flex-col gap-8">
            <div class="flex items-center justify-center gap-3">
                <div class="relative">
                    <span
                        aria-hidden="true"
                        class="bg-brand-gradient absolute inset-0 rounded-2xl opacity-70 blur-lg"></span>
                    <img alt="Flowy" class="relative size-10 rounded-2xl" src="/flowy-logo.webp" />
                </div>
                <div class="font-heading text-3xl font-semibold tracking-tight">Flowy</div>
            </div>

            <slot />
        </div>
    </main>
</template>
