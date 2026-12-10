<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps<{ to: string | number | Date; compact?: boolean }>();
const now = ref(Date.now());
let t: ReturnType<typeof setInterval> | undefined;
onMounted(() => (t = setInterval(() => (now.value = Date.now()), 1000)));
onBeforeUnmount(() => clearInterval(t));
const parts = computed(() => {
  const ms = Math.max(0, new Date(props.to).getTime() - now.value);
  const s = Math.floor(ms / 1000);
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60, done: ms === 0 };
});
const pad = (n: number) => String(n).padStart(2, '0');
</script>

<template>
  <span v-if="compact" class="tabular-nums">{{ parts.d ? `${parts.d}d ` : '' }}{{ pad(parts.h) }}:{{ pad(parts.m) }}:{{ pad(parts.s) }}</span>
  <div v-else class="flex gap-1.5">
    <div v-for="[v, l] in [[parts.d, 'D'], [parts.h, 'H'], [parts.m, 'M'], [parts.s, 'S']]" :key="l as string" class="grid min-w-[44px] place-items-center rounded-xl bg-forest px-2 py-1 text-lemon">
      <span class="font-display text-xl font-extrabold tabular-nums leading-none">{{ pad(v as number) }}</span>
      <span class="text-[10px] font-bold text-white/70">{{ l }}</span>
    </div>
  </div>
</template>
