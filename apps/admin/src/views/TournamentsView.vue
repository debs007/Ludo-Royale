<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, dt, fmt } from '@/api';
import { useSession } from '@/stores/session';

const s = useSession();
const status = ref('');
const items = ref<any[]>([]);
const load = async () => (items.value = (await api(`/tournaments${status.value ? `?status=${status.value}` : ''}`)).items);
onMounted(load);
const color: Record<string, string> = { draft: 'bg-forest/10', scheduled: 'bg-lemon/40', registration_open: 'bg-emerald/15 text-emerald', registration_closed: 'bg-amber-100', in_progress: 'bg-lemon', completed: 'bg-forest text-lemon', cancelled: 'bg-red-100 text-red-700' };
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center gap-2">
      <h1 class="h1 flex-1">Tournaments</h1>
      <select v-model="status" class="input w-48" @change="load"><option value="">All statuses</option><option v-for="k in Object.keys(color)" :key="k" :value="k">{{ k.replace('_', ' ') }}</option></select>
      <router-link v-if="s.can('tournaments.manage')" to="/tournaments/new" class="btn-primary">+ New tournament</router-link>
    </div>
    <div class="card mt-4 overflow-x-auto">
      <table class="table">
        <thead><tr><th>Name</th><th>Status</th><th>Entry</th><th>Prize pool</th><th>Players</th><th>Bot fill</th><th>Registration</th><th>Starts</th><th>Round</th></tr></thead>
        <tbody>
          <tr v-for="t in items" :key="t.id" class="cursor-pointer" @click="$router.push(`/tournaments/${t.id}`)">
            <td>{{ t.name }}<span v-if="t.is_featured" class="badge ml-1 bg-lemon">featured</span></td>
            <td><span class="badge capitalize" :class="color[t.status]">{{ t.status.replace('_', ' ') }}</span></td>
            <td>{{ fmt(t.entry_fee) }}</td><td>{{ fmt(t.prize_pool) }}</td><td>{{ t.participant_count }} / {{ t.max_participants }}</td><td>{{ t.bot_fill_enabled ? t.bot_fill_difficulty : 'off' }}</td>
            <td class="text-xs">{{ dt(t.registration_opens_at) }} → {{ dt(t.registration_closes_at) }}</td><td>{{ dt(t.starts_at) }}</td><td>{{ t.current_round ?? '—' }} / {{ t.total_rounds ?? '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
