<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, dt, fmt } from '@/api';

const today = new Date().toISOString().slice(0, 10);
const from = ref(new Date(Date.now() - 13 * 86400000).toISOString().slice(0, 10));
const to = ref(today);
const r = ref<any>(null);
const load = async () => (r.value = await api(`/reports?from=${from.value}&to=${to.value}`));
onMounted(load);

function exportCsv(rows: any[], name: string) {
  if (!rows?.length) return;
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [cols.join(','), ...rows.map((row) => cols.map((c) => esc(row[c])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `${name}-${from.value}-${to.value}.csv`;
  a.click();
}
const sections = [
  ['Daily active players', 'dailyUsers'],
  ['Daily matches by mode', 'dailyMatches'],
  ['Point transactions by type', 'transactions'],
  ['Commission & bot subsidy (house)', 'commission'],
  ['Bot performance by difficulty', 'botPerformance'],
  ['Tournament participation', 'tournaments'],
  ['Possible multi-accounting (shared devices)', 'multiAccounts'],
] as const;
</script>

<template>
  <div>
    <div class="flex flex-wrap items-end gap-2">
      <h1 class="h1 flex-1">Reports</h1>
      <div><label class="label">From</label><input v-model="from" type="date" class="input" /></div>
      <div><label class="label">To</label><input v-model="to" type="date" class="input" /></div>
      <button class="btn-green" @click="load">Run</button>
    </div>
    <template v-if="r">
      <div class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div class="card p-3"><p class="text-xs font-extrabold uppercase text-forest/60">Matches</p><p class="font-display text-2xl font-extrabold">{{ fmt(r.completion?.total) }}</p></div>
        <div class="card p-3"><p class="text-xs font-extrabold uppercase text-forest/60">Completion rate</p><p class="font-display text-2xl font-extrabold">{{ r.completion?.completion_rate ?? 0 }}%</p></div>
        <div class="card p-3"><p class="text-xs font-extrabold uppercase text-forest/60">Abandoned</p><p class="font-display text-2xl font-extrabold">{{ fmt(r.completion?.abandoned) }}</p></div>
        <div class="card p-3"><p class="text-xs font-extrabold uppercase text-forest/60">Hit time limit</p><p class="font-display text-2xl font-extrabold">{{ fmt(r.completion?.timed_out) }}</p></div>
        <div class="card p-3" :class="r.ledger.unbalancedTransactions || r.ledger.mismatchedWallets ? 'bg-red-50' : ''">
          <p class="text-xs font-extrabold uppercase text-forest/60">Ledger integrity</p>
          <p class="font-display text-2xl font-extrabold" :class="r.ledger.unbalancedTransactions || r.ledger.mismatchedWallets ? 'text-red-600' : 'text-emerald'">{{ r.ledger.unbalancedTransactions || r.ledger.mismatchedWallets ? 'MISMATCH' : 'OK' }}</p>
          <p class="text-xs font-bold text-forest/50">{{ r.ledger.unbalancedTransactions }} unbalanced · {{ r.ledger.mismatchedWallets }} wallet diffs</p>
        </div>
      </div>
      <div v-for="[title, key] in sections" :key="key" class="card mt-4 overflow-x-auto">
        <div class="flex items-center justify-between px-3 pt-3"><h2 class="font-display text-lg font-extrabold">{{ title }}</h2><button class="btn-ghost px-2 py-1" :disabled="!r[key]?.length" @click="exportCsv(r[key], key)">Export CSV</button></div>
        <table v-if="r[key]?.length" class="table"><thead><tr><th v-for="c in Object.keys(r[key][0])" :key="c">{{ c.replace(/_/g, ' ') }}</th></tr></thead>
          <tbody><tr v-for="(row, i) in r[key]" :key="i"><td v-for="c in Object.keys(r[key][0])" :key="c">{{ typeof row[c] === 'number' ? fmt(row[c]) : String(row[c] ?? '—').slice(0, 10) === String(row[c] ?? '').slice(0, 10) && /^\d{4}-\d\d-\d\dT/.test(String(row[c])) ? String(row[c]).slice(0, 10) : row[c] ?? '—' }}</td></tr></tbody>
        </table>
        <p v-else class="p-4 text-sm font-bold text-forest/50">No data for this period.</p>
      </div>
      <div class="card mt-4 overflow-x-auto">
        <div class="flex items-center justify-between px-3 pt-3"><h2 class="font-display text-lg font-extrabold">Suspicious activity</h2><button class="btn-ghost px-2 py-1" :disabled="!r.suspicious.length" @click="exportCsv(r.suspicious, 'suspicious')">Export CSV</button></div>
        <table v-if="r.suspicious.length" class="table"><thead><tr><th>Player</th><th>Event</th><th>Severity</th><th>Match</th><th>Details</th><th>Time</th></tr></thead>
          <tbody><tr v-for="e in r.suspicious" :key="e.id"><td><router-link v-if="e.user_id" :to="`/users/${e.user_id}`" class="text-emerald underline">{{ e.username }}</router-link></td><td>{{ e.event_type }}</td><td>{{ e.severity }}</td><td class="font-mono text-xs">{{ e.match_id?.slice(0, 8) ?? '—' }}</td><td class="font-mono text-xs">{{ JSON.stringify(e.details) }}</td><td>{{ dt(e.created_at) }}</td></tr></tbody>
        </table>
        <p v-else class="p-4 text-sm font-bold text-forest/50">Nothing flagged.</p>
      </div>
    </template>
  </div>
</template>
