<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, dt, fmt } from '@/api';

const q = ref({ status: '', mode: '', page: 1 });
const items = ref<any[]>([]);
async function load() {
  items.value = (await api(`/matches?${new URLSearchParams({ status: q.value.status, mode: q.value.mode, page: String(q.value.page), pageSize: '30' })}`)).items;
}
onMounted(load);
const color: Record<string, string> = { active: 'bg-lemon/60', waiting: 'bg-lemon/30', completed: 'bg-emerald/15 text-emerald', cancelled: 'bg-red-100 text-red-700', abandoned: 'bg-forest/10' };
</script>

<template>
  <div>
    <h1 class="h1">Matches</h1>
    <div class="mt-4 flex flex-wrap gap-2">
      <select v-model="q.status" class="input w-40" @change="q.page = 1; load()"><option value="">All statuses</option><option v-for="s in ['waiting', 'active', 'completed', 'cancelled', 'abandoned']" :key="s">{{ s }}</option></select>
      <select v-model="q.mode" class="input w-40" @change="q.page = 1; load()"><option value="">All modes</option><option v-for="m in ['classic', 'bot', 'tournament']" :key="m">{{ m }}</option></select>
      <button class="btn-ghost" @click="load">Refresh</button>
    </div>
    <div class="card mt-3 overflow-x-auto">
      <table class="table">
        <thead><tr><th>Match</th><th>Mode</th><th>Table</th><th>Status</th><th>Players</th><th>Bots</th><th>Entry</th><th>Prize</th><th>End reason</th><th>Settlement</th><th>Created</th></tr></thead>
        <tbody>
          <tr v-for="m in items" :key="m.id" class="cursor-pointer" @click="$router.push(`/matches/${m.id}`)">
            <td class="font-mono text-xs">{{ m.id.slice(0, 8) }}</td><td>{{ m.mode }}</td><td>{{ m.category_name ?? '—' }}</td>
            <td><span class="badge" :class="color[m.status]">{{ m.status }}</span></td>
            <td>{{ m.player_count }}</td><td>{{ m.bots }}</td><td>{{ fmt(m.entry_fee) }}</td><td>{{ fmt(m.prize_pool) }}</td><td>{{ m.end_reason ?? '—' }}</td><td>{{ m.settlement_status }}</td><td>{{ dt(m.created_at) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="mt-3 flex justify-end gap-2"><button class="btn-ghost" :disabled="q.page <= 1" @click="q.page--; load()">Prev</button><button class="btn-ghost" :disabled="items.length < 30" @click="q.page++; load()">Next</button></div>
  </div>
</template>
