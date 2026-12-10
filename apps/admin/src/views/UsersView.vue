<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, dt, fmt } from '@/api';

const q = ref({ search: '', status: '', page: 1 });
const data = ref<any>({ items: [], total: 0, pageSize: 25 });
async function load() {
  const p = new URLSearchParams({ page: String(q.value.page), pageSize: '25', search: q.value.search, status: q.value.status });
  data.value = await api(`/users?${p}`);
}
onMounted(load);
const statusColor: Record<string, string> = { active: 'bg-emerald/15 text-emerald', suspended: 'bg-amber-100 text-amber-800', banned: 'bg-red-100 text-red-700' };
</script>

<template>
  <div>
    <h1 class="h1">Players</h1>
    <form class="mt-4 flex flex-wrap gap-2" @submit.prevent="q.page = 1; load()">
      <input v-model="q.search" class="input max-w-xs" placeholder="Username, email, ID…" />
      <select v-model="q.status" class="input w-40" @change="q.page = 1; load()">
        <option value="">All statuses</option><option value="active">Active</option><option value="suspended">Suspended</option><option value="banned">Banned</option>
      </select>
      <button class="btn-green">Search</button>
    </form>
    <div class="card mt-4 overflow-x-auto">
      <table class="table">
        <thead><tr><th>Player</th><th>ID</th><th>Contact</th><th>Status</th><th>Matches</th><th>Wins</th><th>Available</th><th>Held</th><th>Joined</th><th>Last login</th></tr></thead>
        <tbody>
          <tr v-for="u in data.items" :key="u.id" class="cursor-pointer" @click="$router.push(`/users/${u.id}`)">
            <td class="flex items-center gap-2"><img :src="u.avatar_url ?? '/favicon.svg'" class="h-7 w-7 rounded-full object-cover" alt="" />{{ u.display_name }} <span class="text-forest/40">@{{ u.username }}</span><span v-if="u.is_guest" class="badge bg-forest/10">guest</span></td>
            <td>{{ u.user_code }}</td>
            <td>{{ u.email ?? '—' }}<span v-if="u.google_linked" class="ml-1 text-xs font-bold text-emerald">G</span></td>
            <td><span class="badge capitalize" :class="statusColor[u.status]">{{ u.status }}</span></td>
            <td>{{ fmt(u.total_matches) }}</td>
            <td>{{ fmt(u.wins) }}</td>
            <td>{{ fmt(u.available) }}</td>
            <td>{{ fmt(u.reserved) }}</td>
            <td>{{ dt(u.created_at) }}</td>
            <td>{{ dt(u.last_login_at) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="mt-3 flex items-center justify-between text-sm font-bold">
      <span>{{ fmt(data.total) }} players</span>
      <div class="flex gap-2">
        <button class="btn-ghost" :disabled="q.page <= 1" @click="q.page--; load()">Prev</button>
        <span class="self-center">Page {{ q.page }}</span>
        <button class="btn-ghost" :disabled="q.page * 25 >= data.total" @click="q.page++; load()">Next</button>
      </div>
    </div>
  </div>
</template>
