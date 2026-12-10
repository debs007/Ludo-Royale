<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import PageShell from '@/components/PageShell.vue';
import Countdown from '@/components/ui/Countdown.vue';
import Icon from '@/components/ui/Icon.vue';
import { api, assetUrl } from '@/api/http';

const router = useRouter();
const items = ref<any[]>([]);
const loading = ref(true);
const tab = ref<'open' | 'live' | 'done'>('open');
onMounted(async () => {
  items.value = (await api('/tournaments')).items;
  loading.value = false;
  if (!items.value.some((t) => ['scheduled', 'registration_open'].includes(t.status)) && items.value.some((t) => t.status === 'in_progress')) tab.value = 'live';
});
const groups = { open: ['scheduled', 'registration_open'], live: ['registration_closed', 'in_progress'], done: ['completed'] } as const;
const list = computed(() => items.value.filter((t) => (groups[tab.value] as readonly string[]).includes(t.status)));
const fmt = (n: number) => Number(n).toLocaleString('en-IN');
const statusLabel: Record<string, string> = { scheduled: 'Opens soon', registration_open: 'Registration open', registration_closed: 'Starting soon', in_progress: 'Live', completed: 'Finished' };
</script>

<template>
  <PageShell title="Tournaments">
    <div class="glass grid grid-cols-3 p-1">
      <button v-for="[k, l] in [['open', 'Upcoming'], ['live', 'Live'], ['done', 'Finished']]" :key="k" class="rounded-2xl py-2 font-display font-extrabold transition-all" :class="tab === k ? 'bg-forest text-lemon shadow-glow-green' : 'text-forest/60'" @click="tab = k as typeof tab">{{ l }}</button>
    </div>
    <div v-if="loading" class="mt-16 grid place-items-center"><div class="h-10 w-10 animate-spin rounded-full border-4 border-forest/20 border-t-forest" /></div>
    <TransitionGroup v-else name="pop" tag="div" class="mt-4 space-y-4">
      <button v-for="t in list" :key="t.id" class="glass liquid block w-full overflow-hidden text-left active:scale-[.98]" @click="router.push(`/tournaments/${t.id}`)">
        <div class="relative h-32">
          <img :src="assetUrl(t.bannerUrl)" class="h-full w-full object-cover" alt="" />
          <div class="absolute inset-0 bg-gradient-to-t from-forest/90 via-forest/20 to-transparent" />
          <span class="chip absolute left-3 top-3" :class="t.status === 'in_progress' ? 'animate-pulse bg-ludo-red text-white' : 'bg-lemon text-forest'">{{ statusLabel[t.status] }}</span>
          <span v-if="t.registered" class="chip absolute right-3 top-3 bg-emerald text-white"><Icon name="check" :size="12" /> Registered</span>
          <p class="title-outline absolute bottom-2 left-3 right-3 truncate text-2xl">{{ t.name }}</p>
        </div>
        <div class="grid grid-cols-3 gap-2 p-3 text-center">
          <div><p class="text-[11px] font-bold text-forest/60">Prize pool</p><p class="font-display font-extrabold text-emerald">{{ fmt(t.prizePool) }}</p></div>
          <div><p class="text-[11px] font-bold text-forest/60">Entry</p><p class="font-display font-extrabold">{{ t.entryFee ? fmt(t.entryFee) : 'Free' }}</p></div>
          <div><p class="text-[11px] font-bold text-forest/60">{{ t.status === 'completed' ? 'Ended' : 'Starts in' }}</p><p class="font-display font-extrabold"><Countdown v-if="t.status !== 'completed'" :to="t.startsAt" compact /><span v-else>{{ new Date(t.endsAt ?? t.startsAt).toLocaleDateString() }}</span></p></div>
        </div>
        <div class="px-3 pb-3">
          <div class="h-2 overflow-hidden rounded-full bg-forest/10"><div class="h-full rounded-full bg-gradient-to-r from-emerald to-forest" :style="{ width: `${Math.min(100, (t.participantCount / t.maxParticipants) * 100)}%` }" /></div>
          <p class="mt-1 text-xs font-bold text-forest/60">{{ t.participantCount }} / {{ t.maxParticipants }} players</p>
        </div>
      </button>
    </TransitionGroup>
    <p v-if="!loading && !list.length" class="glass mt-4 p-6 text-center font-bold text-forest/60">Nothing here yet. Check back soon!</p>
  </PageShell>
</template>
