<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { MatchSeatInfo } from '@ludo/engine';
import Avatar from '@/components/ui/Avatar.vue';
import Icon from '@/components/ui/Icon.vue';
import { LUDO_COLORS } from '@/game/palette';

const props = defineProps<{
  seat: MatchSeatInfo;
  active: boolean;
  deadline: number | null;
  totalMs: number;
  connected: boolean;
  /** Turns missed so far and how many make a player "out" — shown as lives. */
  missed: number;
  maxMissed: number;
  finishedRank: number | null;
  forfeited: boolean;
  home: number;
  me: boolean;
  bubble?: string | null;
  align: 'left' | 'right';
}>();

const now = ref(Date.now());
let raf = 0;
const loop = () => {
  now.value = Date.now();
  raf = requestAnimationFrame(loop);
};
onMounted(() => (raf = requestAnimationFrame(loop)));
onBeforeUnmount(() => cancelAnimationFrame(raf));

const color = computed(() => LUDO_COLORS[props.seat.color]);
const progress = computed(() => {
  if (!props.active || !props.deadline) return 0;
  return Math.max(0, Math.min(1, (props.deadline - now.value) / props.totalMs));
});
const urgent = computed(() => props.active && progress.value < 0.3);
const R = 34;
const C = 2 * Math.PI * R;
</script>

<template>
  <div class="relative flex items-center gap-2" :class="[align === 'right' && 'flex-row-reverse text-right', forfeited && 'opacity-40 grayscale']">
    <div class="relative grid h-[76px] w-[76px] place-items-center">
      <svg class="absolute inset-0 -rotate-90" viewBox="0 0 76 76" aria-hidden="true">
        <circle cx="38" cy="38" :r="R" fill="none" stroke="rgba(255,255,255,0.15)" stroke-width="5" />
        <circle v-if="active" cx="38" cy="38" :r="R" fill="none" :stroke="urgent ? '#E8424C' : '#FFE600'" stroke-width="5" stroke-linecap="round" :stroke-dasharray="C" :stroke-dashoffset="C * (1 - progress)" />
      </svg>
      <Avatar :src="seat.avatarUrl" :size="56" :ring="color" :glow="active" :name="seat.displayName" />
      <span v-if="finishedRank" class="absolute -top-1 left-1/2 grid h-6 w-6 -translate-x-1/2 place-items-center rounded-full bg-lemon font-display text-xs font-extrabold text-forest shadow-glow">#{{ finishedRank }}</span>
    </div>
    <div class="min-w-0 max-w-[110px]">
      <p class="truncate font-display text-sm font-extrabold text-white" :class="active && 'text-lemon'">{{ me ? 'You' : seat.displayName }}</p>
      <div class="flex items-center gap-1 text-[11px] font-bold text-white/70" :class="align === 'right' && 'justify-end'">
        <span class="inline-block h-2.5 w-2.5 rounded-full" :style="{ background: color }" />
        <span>{{ home }}/4 home</span>
      </div>
      <p v-if="forfeited && !finishedRank" class="text-[11px] font-extrabold uppercase tracking-wide text-ludo-red" :class="align === 'right' && 'text-right'">Out</p>
      <div v-else class="mt-0.5 flex items-center gap-0.5" :class="align === 'right' && 'justify-end'" :aria-label="`${Math.max(0, maxMissed - missed)} of ${maxMissed} lives left`">
        <Icon v-for="i in maxMissed" :key="i" name="heart" :size="11" :class="i <= maxMissed - missed ? 'text-ludo-red drop-shadow' : 'text-white/25'" />
      </div>
      <p v-if="!connected && !forfeited" class="flex items-center gap-1 text-[11px] font-bold text-orange-300" :class="align === 'right' && 'justify-end'"><Icon name="wifiOff" :size="12" /> Reconnecting</p>
    </div>
    <Transition name="pop">
      <div v-if="bubble" class="absolute -top-9 z-10 whitespace-nowrap rounded-2xl bg-white px-3 py-1.5 text-sm font-bold text-forest shadow-glass" :class="align === 'right' ? 'right-2' : 'left-2'">{{ bubble }}</div>
    </Transition>
  </div>
</template>
