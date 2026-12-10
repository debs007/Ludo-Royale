<script setup lang="ts">
import { useRoute } from 'vue-router';
import MatchFloater from '@/components/game/MatchFloater.vue';
import BottomNav from '@/components/ui/BottomNav.vue';
import Toasts from '@/components/ui/Toasts.vue';

const route = useRoute();
</script>

<template>
  <div class="app-bg relative h-full w-full overflow-hidden">
    <!-- floating decorative elements (pure CSS, paused under reduced motion) -->
    <div v-if="!route.meta.bare" class="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      <span class="absolute left-[8%] top-[18%] h-16 w-16 rotate-12 animate-float rounded-2xl bg-white/25 blur-[1px]" />
      <span class="absolute right-[10%] top-[42%] h-10 w-10 -rotate-12 animate-float rounded-xl bg-emerald/15 [animation-delay:1.2s]" />
      <span class="absolute bottom-[22%] left-[14%] h-8 w-8 animate-float rounded-full bg-white/30 [animation-delay:2s]" />
    </div>
    <router-view v-slot="{ Component, route: r }">
      <Transition name="page" mode="out-in">
        <component :is="Component" :key="r.name === 'game' ? r.fullPath : r.name" />
      </Transition>
    </router-view>
    <BottomNav v-if="!route.meta.bare" />
    <MatchFloater />
    <Toasts />
  </div>
</template>
