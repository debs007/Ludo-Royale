<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { useApp } from '@/stores/app';
import Icon from './Icon.vue';

const props = withDefaults(defineProps<{ value: number; animate?: boolean; dark?: boolean }>(), { animate: true, dark: false });
const shown = ref(props.value);
const floats = ref<{ id: number; amount: number }[]>([]);
const app = useApp();
let raf = 0;

watch(
  () => props.value,
  (to, from) => {
    if (!props.animate) return void (shown.value = to);
    cancelAnimationFrame(raf);
    const start = performance.now();
    const f = from ?? to;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 700);
      shown.value = Math.round(f + (to - f) * (1 - (1 - t) ** 3));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  },
);
watch(
  () => app.lastPointsDelta,
  (d) => {
    if (!d) return;
    const id = d.at;
    floats.value.push({ id, amount: d.amount });
    setTimeout(() => (floats.value = floats.value.filter((x) => x.id !== id)), 1300);
  },
);
onBeforeUnmount(() => cancelAnimationFrame(raf));
const fmt = (n: number) => n.toLocaleString('en-IN');
</script>

<template>
  <div class="relative inline-flex items-center gap-1.5 rounded-full py-1 pl-1 pr-3 font-display font-extrabold" :class="dark ? 'bg-black/25 text-lemon' : 'bg-white/80 text-forest shadow-glass'">
    <span class="grid h-7 w-7 place-items-center rounded-full bg-gradient-to-b from-lemon to-mustard text-forest shadow-inner"><Icon name="coin" :size="18" /></span>
    <span class="tabular-nums">{{ fmt(shown) }}</span>
    <span v-for="f in floats" :key="f.id" class="pointer-events-none absolute -top-2 right-2 animate-rise font-display text-sm font-extrabold text-emerald">+{{ fmt(f.amount) }}</span>
  </div>
</template>
