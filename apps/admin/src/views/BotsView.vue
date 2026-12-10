<script setup lang="ts">
import { onMounted, ref } from 'vue';
import ConfirmModal from '@/components/ConfirmModal.vue';
import ImageInput from '@/components/ImageInput.vue';
import Modal from '@/components/Modal.vue';
import { api, fmt } from '@/api';
import { useSession } from '@/stores/session';

const s = useSession();
const q = ref({ search: '', status: '', difficulty: '', page: 1 });
const data = ref<any>({ items: [], total: 0 });
const stats = ref<any>(null);
const form = ref<any>(null);
const del = ref<any>(null);
const busy = ref(false);
const DIFFS = ['easy', 'medium', 'hard', 'expert'];
const STYLES = ['balanced', 'aggressive', 'defensive', 'racer'];
const POTENCY_HINT: [number, string][] = [[10, 'Beginner decisions'], [30, 'Weak strategy'], [50, 'Average strategy'], [70, 'Advanced strategy'], [90, 'Expert strategy'], [100, 'Maximum proficiency']];
const hint = (p: number) => [...POTENCY_HINT].reverse().find(([v]) => p >= v)?.[1] ?? '';

async function load() {
  const p = new URLSearchParams({ page: String(q.value.page), pageSize: '25', search: q.value.search, status: q.value.status, difficulty: q.value.difficulty });
  [data.value, stats.value] = await Promise.all([api(`/bots?${p}`), api('/bots/stats')]);
}
onMounted(load);

function open(b?: any) {
  form.value = b
    ? { id: b.id, name: b.name, avatarUrl: b.avatar_url, description: b.description, difficulty: b.difficulty, winningPotency: b.winning_potency, playingStyle: b.playing_style, status: b.status }
    : { name: '', avatarUrl: '', description: '', difficulty: 'medium', winningPotency: 50, playingStyle: 'balanced', status: 'active' };
}
async function save() {
  busy.value = true;
  try {
    const { id, ...body } = form.value;
    body.avatarUrl ||= null;
    await api(id ? `/bots/${id}` : '/bots', { method: id ? 'PATCH' : 'POST', body });
    s.toast(id ? 'Bot updated' : 'Bot created');
    form.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
async function toggle(b: any) {
  await api(`/bots/${b.id}`, { method: 'PATCH', body: { status: b.status === 'active' ? 'inactive' : 'active' } }).catch((e) => s.toast(e.message, 'err'));
  await load();
}
async function remove(p: { reason: string }) {
  busy.value = true;
  try {
    await api(`/bots/${del.value.id}`, { method: 'DELETE', body: { confirm: true, reason: p.reason } });
    s.toast('Bot deleted');
    del.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center gap-2">
      <h1 class="h1 flex-1">Bots</h1>
      <router-link v-if="s.can('bots.manage')" to="/bots/import" class="btn-ghost">CSV import</router-link>
      <button v-if="s.can('bots.manage')" class="btn-primary" @click="open()">+ New bot</button>
    </div>
    <div v-if="stats" class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
      <div class="card p-3"><p class="text-xs font-extrabold uppercase text-forest/60">Bots</p><p class="font-display text-2xl font-extrabold">{{ fmt(stats.summary.total) }}</p><p class="text-xs font-bold text-forest/50">{{ fmt(stats.summary.active) }} active</p></div>
      <div v-for="d in stats.byDifficulty" :key="d.difficulty" class="card p-3">
        <p class="text-xs font-extrabold uppercase capitalize text-forest/60">{{ d.difficulty }}</p>
        <p class="font-display text-2xl font-extrabold">{{ d.win_rate ?? 0 }}%</p>
        <p class="text-xs font-bold text-forest/50">win rate · {{ fmt(d.games) }} games · avg potency {{ d.avg_potency }}</p>
      </div>
    </div>
    <form class="mt-4 flex flex-wrap gap-2" @submit.prevent="q.page = 1; load()">
      <input v-model="q.search" class="input max-w-xs" placeholder="Search name…" />
      <select v-model="q.difficulty" class="input w-36" @change="load"><option value="">All levels</option><option v-for="d in DIFFS" :key="d">{{ d }}</option></select>
      <select v-model="q.status" class="input w-36" @change="load"><option value="">All statuses</option><option>active</option><option>inactive</option></select>
      <button class="btn-green">Filter</button>
    </form>
    <div class="card mt-3 overflow-x-auto">
      <table class="table">
        <thead><tr><th>Bot</th><th>Difficulty</th><th>Potency</th><th>Style</th><th>Status</th><th>Games</th><th>Wins</th><th>Losses</th><th>Win %</th><th /></tr></thead>
        <tbody>
          <tr v-for="b in data.items" :key="b.id">
            <td><div class="flex items-center gap-2"><img :src="b.avatar_url ?? '/favicon.svg'" class="h-8 w-8 rounded-full bg-lemon/30 object-cover" alt="" /><div><p>{{ b.name }}</p><p class="text-xs text-forest/50">{{ b.description }}</p></div></div></td>
            <td class="capitalize">{{ b.difficulty }}</td>
            <td><div class="flex items-center gap-2"><div class="h-2 w-20 overflow-hidden rounded-full bg-forest/10"><div class="h-full bg-gradient-to-r from-lemon to-emerald" :style="{ width: `${b.winning_potency}%` }" /></div>{{ b.winning_potency }}</div></td>
            <td class="capitalize">{{ b.playing_style }}</td>
            <td><button class="badge" :class="b.status === 'active' ? 'bg-emerald/15 text-emerald' : 'bg-forest/10 text-forest/50'" :disabled="!s.can('bots.manage')" @click="toggle(b)">{{ b.status }}</button></td>
            <td>{{ fmt(b.games_played) }}</td><td>{{ fmt(b.wins) }}</td><td>{{ fmt(b.losses) }}</td>
            <td>{{ b.games_played ? ((100 * b.wins) / b.games_played).toFixed(1) : '—' }}</td>
            <td class="text-right"><template v-if="s.can('bots.manage')"><button class="btn-ghost px-2 py-1" @click="open(b)">Edit</button> <button class="btn-ghost px-2 py-1 text-red-600" @click="del = b">Delete</button></template></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="mt-3 flex justify-end gap-2 text-sm font-bold">
      <button class="btn-ghost" :disabled="q.page <= 1" @click="q.page--; load()">Prev</button>
      <button class="btn-ghost" :disabled="q.page * 25 >= data.total" @click="q.page++; load()">Next</button>
    </div>

    <Modal :open="Boolean(form)" :title="form?.id ? 'Edit bot' : 'New bot'" @close="form = null">
      <form v-if="form" class="grid gap-3" @submit.prevent="save">
        <div><label class="label">Name</label><input v-model.trim="form.name" class="input" required minlength="2" maxlength="40" /></div>
        <div><label class="label">Profile image</label><ImageInput v-model="form.avatarUrl" kind="bots" upload-path="/bots/upload-image" /></div>
        <div><label class="label">Description</label><input v-model.trim="form.description" class="input" maxlength="255" /></div>
        <div class="grid grid-cols-2 gap-3">
          <div><label class="label">Difficulty</label><select v-model="form.difficulty" class="input capitalize"><option v-for="d in DIFFS" :key="d">{{ d }}</option></select></div>
          <div><label class="label">Playing style</label><select v-model="form.playingStyle" class="input capitalize"><option v-for="st in STYLES" :key="st">{{ st }}</option></select></div>
        </div>
        <div>
          <label class="label">Winning potency: {{ form.winningPotency }}% <span class="normal-case text-forest/50">— {{ hint(form.winningPotency) }}</span></label>
          <input v-model.number="form.winningPotency" type="range" min="10" max="100" step="1" class="w-full accent-emerald" />
          <p class="text-xs font-semibold text-forest/60">Controls decision quality only (token choice, risk, captures, safe cells). Dice are always fair and generated by the server.</p>
        </div>
        <div><label class="label">Status</label><select v-model="form.status" class="input"><option>active</option><option>inactive</option></select></div>
        <div class="flex justify-end"><button class="btn-green" :disabled="busy">{{ busy ? 'Saving…' : 'Save bot' }}</button></div>
      </form>
    </Modal>
    <ConfirmModal :open="Boolean(del)" title="Delete bot" :message="`Delete ${del?.name}? Past match records are kept; the bot is no longer used for seat filling.`" :busy="busy" @close="del = null" @confirm="remove" />
  </div>
</template>
