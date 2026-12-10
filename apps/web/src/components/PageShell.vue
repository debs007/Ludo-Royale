<script setup lang="ts">
import { useRouter } from 'vue-router';
import Icon from './ui/Icon.vue';

defineProps<{ title?: string; back?: boolean }>();
const router = useRouter();
</script>

<template>
  <section class="relative flex h-full flex-col">
    <header v-if="title || $slots.header" class="safe-top z-10 flex items-center gap-3 px-4 pb-2">
      <button v-if="back" class="grid h-10 w-10 place-items-center rounded-2xl bg-white/70 text-forest shadow-glass active:scale-90" aria-label="Back" @click="router.back()">
        <Icon name="back" />
      </button>
      <slot name="header">
        <h1 class="title-outline flex-1 text-3xl">{{ title }}</h1>
      </slot>
      <slot name="right" />
    </header>
    <div class="no-scrollbar flex-1 overflow-y-auto px-4 pb-32" :class="!(title || $slots.header) && 'safe-top'">
      <slot />
    </div>
  </section>
</template>
