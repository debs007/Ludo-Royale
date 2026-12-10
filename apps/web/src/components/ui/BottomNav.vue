<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router';
import Icon from './Icon.vue';
import type { IconName } from './icons';

const route = useRoute();
const router = useRouter();
const tabs: { key: string; label: string; icon: IconName; to: string; center?: boolean }[] = [
  { key: 'home', label: 'Home', icon: 'home', to: '/' },
  { key: 'tournaments', label: 'Tourney', icon: 'trophy', to: '/tournaments' },
  { key: 'play', label: 'Play', icon: 'dice', to: '/play', center: true },
  { key: 'leaderboard', label: 'Ranks', icon: 'chart', to: '/leaderboard' },
  { key: 'profile', label: 'Profile', icon: 'user', to: '/profile' },
];
</script>

<template>
  <nav class="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 safe-bottom">
    <div class="glass-dark liquid pointer-events-auto mx-auto flex max-w-md items-end justify-around px-2 pb-2 pt-1.5 shadow-[0_-4px_30px_rgba(255,230,0,0.25)]">
      <button
        v-for="t in tabs"
        :key="t.key"
        class="relative flex flex-1 flex-col items-center gap-0.5 py-1 text-[11px] font-bold transition-colors"
        :class="route.meta.tab === t.key ? 'text-lemon' : 'text-white/70'"
        :aria-current="route.meta.tab === t.key ? 'page' : undefined"
        @click="router.push(t.to)"
      >
        <span v-if="t.center" class="-mt-7 grid h-16 w-16 place-items-center rounded-full border-4 border-forest bg-gradient-to-b from-lemon to-gold text-forest shadow-glow transition-transform active:scale-90" :class="route.meta.tab === t.key && 'animate-glowpulse'">
          <Icon :name="t.icon" :size="30" />
        </span>
        <span v-else class="grid h-8 w-8 place-items-center rounded-xl transition-all" :class="route.meta.tab === t.key && 'bg-lemon/15 shadow-[0_0_18px_rgba(255,230,0,0.55)]'">
          <Icon :name="t.icon" :size="22" />
        </span>
        <span>{{ t.label }}</span>
        <span v-if="route.meta.tab === t.key && !t.center" class="absolute -bottom-0.5 h-1 w-6 rounded-full bg-lemon shadow-glow" />
      </button>
    </div>
  </nav>
</template>
