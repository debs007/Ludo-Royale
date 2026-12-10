<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import Avatar from '@/components/ui/Avatar.vue';
import Icon from '@/components/ui/Icon.vue';
import { api, type ApiError } from '@/api/http';
import { onServer } from '@/api/socket';
import { useApp } from '@/stores/app';
import { useAuth } from '@/stores/auth';

const router = useRouter();
const app = useApp();
const auth = useAuth();
const status = ref<any>(null);
const now = ref(Date.now());
const cancelling = ref(false);
let tick: ReturnType<typeof setInterval> | undefined;
let poll: ReturnType<typeof setInterval> | undefined;
const offs: (() => void)[] = [];

const elapsed = computed(() => (status.value?.startedAt ? Math.floor((now.value - new Date(status.value.startedAt).getTime()) / 1000) : 0));

function handle(s: any) {
  status.value = s;
  if (s.status === 'matched' && s.matchId) router.replace(`/game/${s.matchId}`);
  else if (s.status === 'expired' || s.status === 'cancelled' || s.status === 'failed' || s.status === 'idle') {
    if (s.message) app.toast(s.message, 'info', 4000);
    router.replace('/play');
  }
}

onMounted(async () => {
  offs.push(onServer('match:created', (d: any) => router.replace(`/game/${d.matchId}`)));
  offs.push(onServer('matchmaking:status', handle));
  tick = setInterval(() => (now.value = Date.now()), 500);
  // polling fallback in case a socket event was missed
  poll = setInterval(async () => handle(await api('/matchmaking/status').catch(() => status.value)), 4000);
  handle(await api('/matchmaking/status'));
});
onBeforeUnmount(() => {
  clearInterval(tick);
  clearInterval(poll);
  offs.forEach((f) => f());
});

async function cancel() {
  cancelling.value = true;
  try {
    const s = await api('/matchmaking/cancel', { method: 'POST', body: {}, idempotent: true });
    if (s.status === 'matched' && s.matchId) return router.replace(`/game/${s.matchId}`);
    app.toast('Search cancelled · points returned', 'success');
    router.replace('/play');
  } catch (e) {
    app.toast((e as ApiError).message, 'error');
  } finally {
    cancelling.value = false;
  }
}
</script>

<template>
  <div class="flex h-full flex-col items-center justify-center px-6 safe-top safe-bottom">
    <div class="relative grid h-72 w-72 place-items-center">
      <span v-for="i in 3" :key="i" class="absolute inset-0 rounded-full border-4 border-forest/20" :style="{ animation: `ping 2.4s cubic-bezier(0,0,.2,1) ${i * 0.6}s infinite` }" />
      <div class="absolute inset-10 rounded-full bg-white/40 backdrop-blur" />
      <Avatar :src="auth.me?.avatarUrl" :size="104" ring="#FFD500" glow />
      <div v-for="i in (status?.playerCount ?? 2) - 1" :key="`o${i}`" class="absolute grid h-14 w-14 place-items-center rounded-full bg-white/70 text-forest/40 shadow-glass" :style="{ transform: `rotate(${(360 / ((status?.playerCount ?? 2) - 1)) * i - 90}deg) translateX(118px) rotate(${-((360 / ((status?.playerCount ?? 2) - 1)) * i - 90)}deg)` }">
        <Icon name="user" :size="28" class="animate-pulse" />
      </div>
    </div>
    <h1 class="title-outline mt-6 text-3xl">Finding players…</h1>
    <p class="mt-2 font-bold text-forest/70">Searching · {{ elapsed }}s</p>
    <p class="mt-1 max-w-xs text-center text-sm font-semibold text-forest/60">Your entry fee comes back if no match starts.</p>
    <button class="btn-ghost mt-10" :disabled="cancelling" @click="cancel"><Icon name="close" /> Cancel search</button>
  </div>
</template>

<style scoped>
@keyframes ping { 75%, 100% { transform: scale(1.5); opacity: 0; } }
</style>
