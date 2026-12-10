<script setup lang="ts">
import { onMounted, ref } from 'vue';
import Modal from '@/components/Modal.vue';
import { api } from '@/api';
import { useSession } from '@/stores/session';

const s = useSession();
const items = ref<any[]>([]);
const editing = ref<{ key: string; description: string; value: any; text: string; reason: string } | null>(null);
const load = async () => (items.value = (await api('/settings')).items);
onMounted(load);

const RULE_LABELS: Record<string, string> = {
  tokensPerPlayer: 'Tokens per player', releaseValues: 'Dice values that release a token', extraTurnOnSix: 'Extra turn on six', maxConsecutiveSixes: 'Sixes in a row that forfeit the turn (0 = off)',
  extraTurnOnCapture: 'Extra turn on capture', extraTurnOnFinish: 'Extra turn when a token reaches home', startCellsSafe: 'Start cells are safe', starCellsSafe: 'Star cells are safe',
  blockadesEnabled: 'Blockades (2 same-colour tokens block)', exactRollToFinish: 'Exact roll needed to finish', endCondition: 'Match ends when',
};
const groups = [
  ['Game rules', ['game.rules']],
  ['Turns & missed turns', ['game.turn_timeout_seconds', 'game.max_missed_turns', 'game.match_start_delay_seconds']],
  ['Computer opponents (never shown to players)', ['game.bot_move_delay_ms', 'bots.difficulty_potency']],
  ['Animation & durability', ['game.animation', 'game.snapshot_every_versions']],
  ['Sign-up bonus & rewards', ['wallet.signup_bonus', 'wallet.daily_rewards']],
  ['Coin recharge (UPI)', ['recharge.enabled', 'recharge.upi_id', 'recharge.payee_name', 'recharge.instructions', 'recharge.max_pending_per_user']],
  ['Platform', ['platform.maintenance_mode', 'platform.maintenance_message', 'security.max_invalid_actions_per_minute']],
] as const;
const get = (k: string) => items.value.find((i) => i.key === k);

function edit(k: string) {
  const it = get(k);
  editing.value = { key: k, description: it.description, value: structuredClone(it.value), text: JSON.stringify(it.value, null, 2), reason: '' };
}
async function save() {
  if (!editing.value) return;
  let value = editing.value.value;
  if (typeof value === 'object' && editing.value.key !== 'game.rules') {
    try {
      value = JSON.parse(editing.value.text);
    } catch {
      return s.toast('Value is not valid JSON', 'err');
    }
  }
  try {
    await api(`/settings/${editing.value.key}`, { method: 'PUT', body: { value, reason: editing.value.reason } });
    s.toast('Setting saved · applies to new matches');
    editing.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  }
}
const show = (v: unknown) => (typeof v === 'object' ? JSON.stringify(v) : String(v));
</script>

<template>
  <div>
    <h1 class="h1">Game configuration</h1>
    <p class="mt-1 text-sm font-semibold text-forest/60">Changes are validated, audited and take effect for new matches within a few seconds.</p>
    <div v-for="[title, keys] in groups" :key="title" class="card mt-4 p-4">
      <h2 class="font-display text-lg font-extrabold">{{ title }}</h2>
      <div v-for="k in keys" :key="k" class="mt-2 flex flex-wrap items-center gap-3 border-t border-forest/5 pt-2">
        <div class="min-w-[220px] flex-1"><p class="font-mono text-xs font-bold text-forest/60">{{ k }}</p><p class="text-sm font-semibold">{{ get(k)?.description }}</p></div>
        <p class="max-w-md truncate font-mono text-xs">{{ get(k) ? show(get(k).value) : '…' }}</p>
        <button class="btn-ghost px-2.5 py-1" @click="edit(k)">Edit</button>
      </div>
    </div>

    <Modal :open="Boolean(editing)" :title="editing?.key ?? ''" wide @close="editing = null">
      <template v-if="editing">
        <p class="mb-3 text-sm font-semibold text-forest/70">{{ editing.description }}</p>
        <div v-if="editing.key === 'game.rules'" class="grid gap-2 sm:grid-cols-2">
          <label v-for="(label, rk) in RULE_LABELS" :key="rk" class="flex items-center justify-between gap-2 rounded-xl bg-forest/5 px-3 py-2 text-sm font-bold">
            <span>{{ label }}</span>
            <input v-if="typeof editing.value[rk] === 'boolean'" v-model="editing.value[rk]" type="checkbox" class="h-5 w-5 accent-emerald" />
            <select v-else-if="rk === 'endCondition'" v-model="editing.value[rk]" class="input w-40"><option value="first_finisher">First player finishes</option><option value="all_but_one">All but one finish</option></select>
            <input v-else-if="rk === 'releaseValues'" :value="editing.value[rk].join(',')" class="input w-24" @change="editing.value[rk] = ($event.target as HTMLInputElement).value.split(',').map(Number).filter(Boolean)" />
            <input v-else v-model.number="editing.value[rk]" type="number" class="input w-20" />
          </label>
        </div>
        <label v-else-if="typeof editing.value === 'boolean'" class="flex items-center gap-2 font-bold"><input v-model="editing.value" type="checkbox" class="h-5 w-5 accent-emerald" /> Enabled</label>
        <input v-else-if="typeof editing.value === 'number'" v-model.number="editing.value" type="number" class="input" />
        <textarea v-else-if="editing.key === 'recharge.instructions'" v-model="editing.value" class="input" rows="3" maxlength="500" />
        <input v-else-if="typeof editing.value === 'string'" v-model="editing.value" class="input" />
        <textarea v-else v-model="editing.text" class="input font-mono text-xs" rows="8" />
        <label class="label mt-4">Reason for change (audit log)</label>
        <input v-model.trim="editing.reason" class="input" />
        <div class="mt-4 flex justify-end"><button class="btn-green" :disabled="editing.reason.length < 3" @click="save">Save setting</button></div>
      </template>
    </Modal>
  </div>
</template>
