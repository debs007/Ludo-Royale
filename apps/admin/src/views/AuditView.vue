<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, dt } from '@/api';

const items = ref<any[]>([]);
const page = ref(1);
const entity = ref('');
const open = ref<number | null>(null);
const load = async () => (items.value = (await api(`/audit-logs?page=${page.value}&pageSize=50${entity.value ? `&entityType=${entity.value}` : ''}`)).items);
onMounted(load);
const j = (v: unknown) => (v === null || v === undefined ? '—' : JSON.stringify(typeof v === 'string' ? JSON.parse(v) : v, null, 2));
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center gap-2">
      <h1 class="h1 flex-1">Audit log</h1>
      <select v-model="entity" class="input w-44" @change="page = 1; load()"><option value="">All entities</option><option v-for="e in ['user', 'bot', 'bot_import', 'category', 'match', 'tournament', 'setting', 'banner', 'announcement', 'admin', 'role']" :key="e">{{ e }}</option></select>
    </div>
    <div class="card mt-3 overflow-x-auto">
      <table class="table"><thead><tr><th>Time</th><th>Admin</th><th>Action</th><th>Entity</th><th>Reason</th><th>IP</th><th /></tr></thead>
        <tbody>
          <template v-for="l in items" :key="l.id">
            <tr><td>{{ dt(l.created_at) }}</td><td>{{ l.admin_name ?? '—' }}</td><td class="font-mono text-xs">{{ l.action }}</td><td>{{ l.entity_type }} {{ l.entity_id }}</td><td class="max-w-xs truncate">{{ l.reason ?? '' }}</td><td class="font-mono text-xs">{{ l.ip }}</td>
              <td><button class="btn-ghost px-2 py-1" @click="open = open === l.id ? null : l.id">{{ open === l.id ? 'Hide' : 'Diff' }}</button></td></tr>
            <tr v-if="open === l.id"><td colspan="7" class="!whitespace-normal bg-forest/[0.03]"><div class="grid gap-2 md:grid-cols-2"><pre class="overflow-auto text-xs"><b>Before</b>
{{ j(l.before_state) }}</pre><pre class="overflow-auto text-xs"><b>After</b>
{{ j(l.after_state) }}</pre></div></td></tr>
          </template>
        </tbody>
      </table>
    </div>
    <div class="mt-3 flex justify-end gap-2"><button class="btn-ghost" :disabled="page <= 1" @click="page--; load()">Prev</button><button class="btn-ghost" :disabled="items.length < 50" @click="page++; load()">Next</button></div>
  </div>
</template>
