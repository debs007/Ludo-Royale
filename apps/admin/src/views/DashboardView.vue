<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import BarChart from '@/components/BarChart.vue';
import { api, fmt } from '@/api';

const d = ref<any>(null);
const live = ref<any>(null);
let timer: ReturnType<typeof setInterval> | undefined;
async function load() {
  [d.value, live.value] = await Promise.all([api('/dashboard'), api('/live').catch(() => null)]);
}
onMounted(() => {
  load();
  timer = setInterval(() => api('/live').then((r) => (live.value = r)).catch(() => undefined), 10000);
});
onBeforeUnmount(() => clearInterval(timer));

const days = computed(() => {
  if (!d.value) return { labels: [] as string[], matches: [] as number[], completed: [] as number[], signups: [] as number[] };
  const labels: string[] = [];
  for (let i = 13; i >= 0; i--) labels.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
  const pick = (rows: any[], key: string) => labels.map((l) => Number(rows.find((r) => String(r.day).slice(0, 10) === l)?.[key] ?? 0));
  return { labels, matches: pick(d.value.daily, 'matches'), completed: pick(d.value.daily, 'completed'), signups: pick(d.value.signups, 'signups') };
});
const cards = computed(() =>
  d.value
    ? [
        ['Registered players', d.value.users.total, `${fmt(d.value.users.new_24h)} new today`],
        ['Online now', live.value?.online ?? d.value.users.online, `${fmt(d.value.users.active_24h)} active in 24h`],
        ['Active matches', d.value.matches.active, `${fmt(d.value.matches.total)} total`],
        ['Completed matches', d.value.matches.completed, `${fmt(d.value.matches.cancelled)} cancelled`],
        ['Tournaments', d.value.tournaments.total, `${fmt(d.value.tournaments.open)} open · ${fmt(d.value.tournaments.live)} live`],
        ['Points in circulation', Number(d.value.points.available ?? 0) + Number(d.value.points.reserved ?? 0), `${fmt(d.value.points.reserved)} held in matches`],
        ['Bots', d.value.bots.total, `${fmt(d.value.bots.active)} active`],
        ['Weekly active', d.value.users.active_7d, 'logged in within 7 days'],
      ]
    : [],
);
</script>

<template>
  <div>
    <h1 class="h1">Dashboard</h1>
    <div v-if="d" class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div v-for="[label, value, sub] in cards" :key="label" class="card p-4">
        <p class="text-xs font-extrabold uppercase tracking-wide text-forest/60">{{ label }}</p>
        <p class="mt-1 font-display text-3xl font-extrabold">{{ fmt(value) }}</p>
        <p class="text-xs font-bold text-forest/50">{{ sub }}</p>
      </div>
    </div>
    <div v-if="d" class="mt-4 grid gap-4 lg:grid-cols-2">
      <div class="card p-4">
        <h2 class="font-display text-lg font-extrabold">Matches · last 14 days</h2>
        <BarChart :labels="days.labels" :series="[{ name: 'Created', values: days.matches, color: '#FFD500' }, { name: 'Completed', values: days.completed, color: '#168A50' }]" />
      </div>
      <div class="card p-4">
        <h2 class="font-display text-lg font-extrabold">New players · last 14 days</h2>
        <BarChart :labels="days.labels" :series="[{ name: 'Sign-ups', values: days.signups, color: '#075B37' }]" />
      </div>
    </div>
    <div v-if="live" class="card mt-4 p-4">
      <h2 class="font-display text-lg font-extrabold">Live now</h2>
      <div class="mt-2 flex flex-wrap gap-3 text-sm font-bold">
        <span v-for="r in live.active" :key="r.mode" class="badge bg-lemon/50 px-3 py-1 capitalize">{{ r.mode }}: {{ r.n }}</span>
        <span v-if="!live.active.length" class="text-forest/50">No matches in progress.</span>
      </div>
    </div>
  </div>
</template>
