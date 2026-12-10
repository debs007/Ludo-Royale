<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import CssDice from '@/components/CssDice.vue';
import { useApp } from '@/stores/app';
import { useAuth } from '@/stores/auth';

const router = useRouter();
const route = useRoute();
const app = useApp();
const auth = useAuth();
const progress = ref(8);
const status = ref('Shuffling the dice…');
const error = ref('');

async function boot() {
  error.value = '';
  const minDelay = new Promise((r) => setTimeout(r, 1500));
  const tick = setInterval(() => (progress.value = Math.min(92, progress.value + 7)), 120);
  try {
    status.value = 'Connecting to the table…';
    await app.loadConfig();
    status.value = 'Restoring your session…';
    const ok = await auth.restore();
    await minDelay;
    progress.value = 100;
    const next = typeof route.query.next === 'string' && route.query.next !== '/splash' ? route.query.next : '/';
    await router.replace(ok ? next : { name: 'auth', query: { next } });
  } catch {
    error.value = 'Could not reach the game server. Check your connection.';
  } finally {
    clearInterval(tick);
  }
}
onMounted(boot);
</script>

<template>
  <div class="relative flex h-full flex-col items-center justify-center overflow-hidden px-8">
    <div class="pointer-events-none absolute inset-0" aria-hidden="true">
      <span v-for="i in 14" :key="i" class="absolute h-2 w-2 animate-float rounded-full bg-white/70" :style="{ left: `${(i * 37) % 100}%`, top: `${(i * 53) % 100}%`, animationDelay: `${i * 0.3}s`, transform: `scale(${0.6 + (i % 4) * 0.3})` }" />
    </div>
    <div class="animate-pop">
      <CssDice :size="96" />
    </div>
    <h1 class="title-outline mt-10 text-center text-6xl leading-none tracking-wide">LUDO</h1>
    <p class="mt-1 font-display text-2xl font-extrabold tracking-[0.35em] text-forest">ROYALE</p>
    <div class="mt-12 h-3 w-56 overflow-hidden rounded-full bg-white/60 shadow-inner">
      <div class="h-full rounded-full bg-gradient-to-r from-emerald to-forest transition-all duration-300" :style="{ width: `${progress}%` }" />
    </div>
    <p class="mt-3 text-sm font-bold text-forest/80">{{ status }}</p>
    <div v-if="error" class="mt-6 text-center">
      <p class="text-sm font-bold text-ludo-red">{{ error }}</p>
      <button class="btn-green mt-3" @click="boot">Retry</button>
    </div>
  </div>
</template>
