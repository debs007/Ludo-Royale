<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import CssDice from '@/components/CssDice.vue';
import GoogleButton from '@/components/GoogleButton.vue';
import type { ApiError } from '@/api/http';
import { useAuth } from '@/stores/auth';

const auth = useAuth();
const router = useRouter();
const route = useRoute();
const busy = ref(false);
const error = ref('');
const done = () => router.replace(typeof route.query.next === 'string' ? route.query.next : '/');

async function run(fn: () => Promise<unknown>) {
  busy.value = true;
  error.value = '';
  try {
    await fn();
    await done();
  } catch (e) {
    error.value = (e as ApiError).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="no-scrollbar flex h-full flex-col items-center overflow-y-auto px-5 pb-10 safe-top">
    <div class="mt-10 flex flex-col items-center">
      <CssDice :size="80" />
      <h1 class="title-outline mt-6 text-6xl leading-none">LUDO</h1>
      <p class="font-display text-xl font-extrabold tracking-[0.35em] text-forest">ROYALE</p>
    </div>

    <div class="glass liquid mt-10 w-full max-w-sm p-6 text-center">
      <h2 class="font-display text-2xl font-extrabold">Let's play!</h2>
      <p class="mt-1 text-sm font-semibold text-forest/70">Sign in to save your points, stats and tournament wins on any device.</p>
      <div class="mt-5" :class="busy && 'pointer-events-none opacity-60'">
        <GoogleButton @credential="(c) => run(() => auth.google(c))" />
      </div>
      <p v-if="error" class="mt-4 rounded-xl bg-ludo-red/10 px-3 py-2 text-sm font-bold text-ludo-red" role="alert">{{ error }}</p>
      <p v-if="busy" class="mt-3 text-sm font-bold text-forest/70">Signing you in…</p>
    </div>
    <p class="mt-6 max-w-xs text-center text-xs font-semibold text-forest/60">Points are virtual in-game points with no cash value.</p>
  </div>
</template>
