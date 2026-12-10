<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import ConfirmModal from '@/components/ConfirmModal.vue';
import Modal from '@/components/Modal.vue';
import { api, fmt } from '@/api';
import { useSession } from '@/stores/session';

const s = useSession();
const items = ref<any[]>([]);
const form = ref<any>(null);
const del = ref<any>(null);
const busy = ref(false);
const mode = ref<'classic' | 'bot'>('classic');
const load = async () => (items.value = (await api('/categories')).items);
onMounted(load);
const list = computed(() => items.value.filter((c) => c.mode === mode.value));

function open(c?: any) {
  form.value = c
    ? {
        id: c.id, mode: c.mode, name: c.name, entryFee: Number(c.entry_fee), playerCount: c.player_count, winnerReward: Number(c.winner_reward), runnerUpReward: Number(c.runner_up_reward),
        commissionPercent: Number(c.commission_percent), maxDurationSeconds: c.max_duration_seconds, turnTimeoutSeconds: c.turn_timeout_seconds, botFillEnabled: Boolean(c.bot_fill_enabled),
        matchmakingTimeoutSeconds: c.matchmaking_timeout_seconds, minHumanPlayers: c.min_human_players, botDifficulty: c.bot_difficulty, status: c.status, sortOrder: c.sort_order, autoReward: false,
      }
    : { mode: mode.value, name: '', entryFee: 100, playerCount: 2, winnerReward: 180, runnerUpReward: 0, commissionPercent: 10, maxDurationSeconds: 1800, turnTimeoutSeconds: null, botFillEnabled: true, matchmakingTimeoutSeconds: 30, minHumanPlayers: 1, botDifficulty: mode.value === 'bot' ? 'medium' : null, status: 'active', sortOrder: 0, autoReward: mode.value === 'classic' };
}
const pool = computed(() => (form.value ? form.value.entryFee * form.value.playerCount : 0));
watch(
  () => form.value && [form.value.entryFee, form.value.playerCount, form.value.commissionPercent, form.value.runnerUpReward, form.value.autoReward],
  () => {
    if (form.value?.autoReward) form.value.winnerReward = Math.max(0, Math.floor(pool.value * (1 - form.value.commissionPercent / 100)) - form.value.runnerUpReward);
  },
);
async function save() {
  busy.value = true;
  try {
    const { id, autoReward: _a, ...body } = form.value;
    if (body.playerCount === 2) body.runnerUpReward = 0;
    await api(id ? `/categories/${id}` : '/categories', { method: id ? 'PUT' : 'POST', body });
    s.toast('Saved');
    form.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
async function toggle(c: any) {
  await api(`/categories/${c.id}/status`, { body: { status: c.status === 'active' ? 'inactive' : 'active' } });
  await load();
}
async function remove(p: { reason: string }) {
  await api(`/categories/${del.value.id}`, { method: 'DELETE', body: { confirm: true, reason: p.reason } }).catch((e) => s.toast(e.message, 'err'));
  del.value = null;
  await load();
}
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center gap-2">
      <h1 class="h1 flex-1">Match tables</h1>
      <button v-for="[k, l] in [['classic', 'Classic'], ['bot', 'Practice']]" :key="k" class="btn" :class="mode === k ? 'bg-forest text-lemon' : 'btn-ghost'" @click="mode = k as typeof mode">{{ l }}</button>
      <button class="btn-primary" @click="open()">+ New table</button>
    </div>
    <p class="mt-2 text-sm font-semibold text-forest/60">Tables shown to players come straight from this list (active only). Practice tables are always free and pay nothing. Players never see that empty seats are filled by computer opponents; when one fills a seat and a human wins, the house covers its share of the reward (reported as subsidy).</p>
    <div class="card mt-4 overflow-x-auto">
      <table class="table">
        <thead><tr><th>Name</th><th>Players</th><th>Entry</th><th>Winner</th><th>Runner-up</th><th>Commission</th><th>Bot fill</th><th>Queue timeout</th><th>Duration</th><th>Status</th><th /></tr></thead>
        <tbody>
          <tr v-for="c in list" :key="c.id">
            <td>{{ c.name }}<span v-if="c.bot_difficulty" class="badge ml-1 bg-lemon/40 capitalize">{{ c.bot_difficulty }}</span></td>
            <td>{{ c.player_count }}</td><td>{{ fmt(c.entry_fee) }}</td><td>{{ fmt(c.winner_reward) }}</td><td>{{ fmt(c.runner_up_reward) }}</td><td>{{ c.commission_percent }}%</td>
            <td>{{ c.bot_fill_enabled ? `Yes (min ${c.min_human_players} human)` : 'No' }}</td><td>{{ c.matchmaking_timeout_seconds }}s</td><td>{{ Math.round(c.max_duration_seconds / 60) }} min</td>
            <td><button class="badge" :class="c.status === 'active' ? 'bg-emerald/15 text-emerald' : 'bg-forest/10 text-forest/50'" @click="toggle(c)">{{ c.status }}</button></td>
            <td class="text-right"><button class="btn-ghost px-2 py-1" @click="open(c)">Edit</button> <button class="btn-ghost px-2 py-1 text-red-600" @click="del = c">Delete</button></td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="Boolean(form)" :title="form?.id ? 'Edit table' : 'New table'" wide @close="form = null">
      <form v-if="form" class="grid gap-3 sm:grid-cols-3" @submit.prevent="save">
        <div class="sm:col-span-2"><label class="label">Name</label><input v-model.trim="form.name" class="input" required /></div>
        <div><label class="label">Mode</label><select v-model="form.mode" class="input"><option value="classic">Classic</option><option value="bot">Practice (free)</option></select></div>
        <div><label class="label">Players</label><select v-model.number="form.playerCount" class="input"><option :value="2">2</option><option :value="4">4</option></select></div>
        <template v-if="form.mode === 'classic'">
          <div><label class="label">Entry fee</label><input v-model.number="form.entryFee" type="number" min="0" class="input" /></div>
          <div><label class="label">Commission %</label><input v-model.number="form.commissionPercent" type="number" min="0" max="100" step="0.5" class="input" /></div>
          <div><label class="label">Winner reward</label><input v-model.number="form.winnerReward" type="number" min="0" class="input" :disabled="form.autoReward" /></div>
          <div><label class="label">Runner-up reward (4P)</label><input v-model.number="form.runnerUpReward" type="number" min="0" class="input" :disabled="form.playerCount === 2" /></div>
          <div class="flex items-end"><label class="flex items-center gap-2 pb-2 text-sm font-bold"><input v-model="form.autoReward" type="checkbox" class="accent-emerald" /> Auto: pool {{ fmt(pool) }} − commission</label></div>
          <div><label class="label">Matchmaking timeout (s)</label><input v-model.number="form.matchmakingTimeoutSeconds" type="number" min="5" max="600" class="input" /></div>
          <div><label class="label">Fill empty seats with computer opponents</label><select v-model="form.botFillEnabled" class="input"><option :value="true">Enabled</option><option :value="false">Disabled</option></select></div>
          <div><label class="label">Min human players</label><input v-model.number="form.minHumanPlayers" type="number" min="1" :max="form.playerCount" class="input" /></div>
        </template>
        <p v-else class="self-end pb-2 text-sm font-bold text-emerald sm:col-span-2">Practice tables are always free and pay no reward.</p>
        <div><label class="label">Opponent difficulty</label><select v-model="form.botDifficulty" class="input capitalize"><option :value="null">Any</option><option v-for="d in ['easy', 'medium', 'hard', 'expert']" :key="d" :value="d">{{ d }}</option></select></div>
        <div><label class="label">Max duration (s)</label><input v-model.number="form.maxDurationSeconds" type="number" min="120" max="7200" class="input" /></div>
        <div><label class="label">Turn timeout (s, blank = global)</label><input v-model.number="form.turnTimeoutSeconds" type="number" min="5" max="120" class="input" /></div>
        <div><label class="label">Sort order</label><input v-model.number="form.sortOrder" type="number" class="input" /></div>
        <div><label class="label">Status</label><select v-model="form.status" class="input"><option>active</option><option>inactive</option></select></div>
        <div class="flex justify-end sm:col-span-3"><button class="btn-green" :disabled="busy">Save table</button></div>
      </form>
    </Modal>
    <ConfirmModal :open="Boolean(del)" title="Delete table" :message="`Remove ${del?.name}? Existing matches are unaffected.`" @close="del = null" @confirm="remove" />
  </div>
</template>
