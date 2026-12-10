<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import ConfirmModal from '@/components/ConfirmModal.vue';
import Modal from '@/components/Modal.vue';
import { api, dt, fmt } from '@/api';
import { useSession } from '@/stores/session';

const route = useRoute();
const s = useSession();
const id = Number(route.params.id);
const d = ref<any>(null);
const tx = ref<any[]>([]);
const matches = ref<any[]>([]);
const tab = ref<'tx' | 'matches' | 'security'>('tx');
const statusAction = ref<'active' | 'suspended' | 'banned' | null>(null);
const adjust = ref(false);
const amount = ref(0);
const confirmAdjust = ref(false);
const busy = ref(false);
const edit = ref<{ displayName: string; username: string } | null>(null);

async function load() {
  [d.value, tx.value, matches.value] = await Promise.all([api(`/users/${id}`), api(`/users/${id}/transactions`).then((r) => r.items), api(`/users/${id}/matches`).then((r) => r.items)]);
}
onMounted(load);

async function setStatus(p: { reason: string }) {
  busy.value = true;
  try {
    await api(`/users/${id}/status`, { body: { status: statusAction.value, reason: p.reason, confirm: true } });
    s.toast(`Player ${statusAction.value}`);
    statusAction.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
async function doAdjust(p: { reason: string; password?: string }) {
  busy.value = true;
  try {
    await api(`/users/${id}/points`, { body: { amount: amount.value, reason: p.reason, confirm: true, password: p.password }, idempotent: true });
    s.toast(`Adjusted ${amount.value > 0 ? '+' : ''}${fmt(amount.value)} points`);
    confirmAdjust.value = adjust.value = false;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
async function saveEdit() {
  try {
    await api(`/users/${id}`, { method: 'PATCH', body: edit.value });
    s.toast('Saved');
    edit.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  }
}
</script>

<template>
  <div v-if="d">
    <router-link to="/users" class="text-sm font-bold text-emerald">← Players</router-link>
    <div class="mt-2 flex flex-wrap items-center gap-4">
      <img :src="d.user.avatar_url ?? '/favicon.svg'" class="h-16 w-16 rounded-full object-cover ring-4 ring-gold" alt="" />
      <div class="flex-1">
        <h1 class="h1">{{ d.user.display_name }} <span class="text-base text-forest/50">@{{ d.user.username }}</span></h1>
        <p class="text-sm font-bold text-forest/60">{{ d.user.user_code }} · {{ d.user.email ?? 'guest' }}{{ d.user.google_linked ? ' · Google' : '' }} · joined {{ dt(d.user.created_at) }}</p>
        <p class="mt-1"><span class="badge capitalize" :class="d.user.status === 'active' ? 'bg-emerald/15 text-emerald' : 'bg-red-100 text-red-700'">{{ d.user.status }}</span> <span v-if="d.user.status_reason" class="text-xs font-bold text-forest/60">{{ d.user.status_reason }}</span></p>
      </div>
      <div v-if="s.can('users.manage')" class="flex flex-wrap gap-2">
        <button class="btn-ghost" @click="edit = { displayName: d.user.display_name, username: d.user.username }">Edit</button>
        <button v-if="d.user.status !== 'active'" class="btn-green" @click="statusAction = 'active'">Reactivate</button>
        <button v-if="d.user.status === 'active'" class="btn-ghost text-amber-700" @click="statusAction = 'suspended'">Suspend</button>
        <button v-if="d.user.status !== 'banned'" class="btn-danger" @click="statusAction = 'banned'">Ban</button>
      </div>
    </div>

    <div class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-6">
      <div v-for="[l, v] in [['Available', d.user.available], ['Held', d.user.reserved], ['Lifetime earned', d.user.lifetime_earned], ['Matches', d.user.total_matches], ['Wins', d.user.wins], ['Tournaments won', d.user.tournaments_won]]" :key="l as string" class="card p-3">
        <p class="text-xs font-extrabold uppercase text-forest/60">{{ l }}</p>
        <p class="font-display text-2xl font-extrabold">{{ fmt(v) }}</p>
      </div>
    </div>
    <button v-if="s.can('wallet.adjust')" class="btn-primary mt-3" @click="adjust = true; amount = 0">Adjust points</button>
    <p v-if="d.sameDevice.length" class="mt-3 rounded-xl bg-amber-50 p-3 text-sm font-bold text-amber-800">⚠ {{ d.sameDevice.length }} other account(s) share this device: {{ d.sameDevice.map((u: any) => u.username).join(', ') }}</p>

    <div class="mt-5 flex gap-2">
      <button v-for="[k, l] in [['tx', 'Transactions'], ['matches', 'Matches'], ['security', 'Security events']]" :key="k" class="btn" :class="tab === k ? 'bg-forest text-lemon' : 'btn-ghost'" @click="tab = k as typeof tab">{{ l }}</button>
    </div>
    <div class="card mt-3 overflow-x-auto">
      <table v-if="tab === 'tx'" class="table">
        <thead><tr><th>#</th><th>Type</th><th>Dir</th><th>Amount</th><th>Available after</th><th>Held after</th><th>Reference</th><th>Description</th><th>Actor</th><th>Time</th></tr></thead>
        <tbody><tr v-for="t in tx" :key="t.id"><td>{{ t.id }}</td><td>{{ t.type }}</td><td>{{ t.direction }}</td><td>{{ fmt(t.amount) }}</td><td>{{ fmt(t.available_after) }}</td><td>{{ fmt(t.reserved_after) }}</td><td class="font-mono text-xs">{{ t.reference_type }}:{{ t.reference_id.slice(0, 18) }}</td><td>{{ t.description }}</td><td>{{ t.actor_type }}{{ t.actor_id ? ` #${t.actor_id}` : '' }}</td><td>{{ dt(t.created_at) }}</td></tr></tbody>
      </table>
      <table v-else-if="tab === 'matches'" class="table">
        <thead><tr><th>Match</th><th>Mode</th><th>Table</th><th>Status</th><th>Rank</th><th>Reward</th><th>Ended</th></tr></thead>
        <tbody><tr v-for="m in matches" :key="m.cursor_id" class="cursor-pointer" @click="$router.push(`/matches/${m.id}`)"><td class="font-mono text-xs">{{ m.id.slice(0, 8) }}</td><td>{{ m.mode }}</td><td>{{ m.category_name ?? '—' }}</td><td>{{ m.status }}</td><td>{{ m.final_rank ?? '—' }}</td><td>{{ fmt(m.reward) }}</td><td>{{ dt(m.ended_at) }}</td></tr></tbody>
      </table>
      <table v-else class="table">
        <thead><tr><th>Type</th><th>Severity</th><th>Details</th><th>Time</th></tr></thead>
        <tbody><tr v-for="(e, i) in d.security" :key="i"><td>{{ e.event_type }}</td><td>{{ e.severity }}</td><td class="font-mono text-xs">{{ JSON.stringify(e.details) }}</td><td>{{ dt(e.created_at) }}</td></tr></tbody>
      </table>
    </div>

    <ConfirmModal :open="Boolean(statusAction)" :title="`Set status: ${statusAction}`" :message="statusAction === 'active' ? 'The player will be able to sign in again.' : 'All of the player\'s sessions are ended immediately.'" :confirm-word="statusAction === 'banned' ? 'BAN' : undefined" :danger="statusAction !== 'active'" :busy="busy" @close="statusAction = null" @confirm="setStatus" />
    <Modal :open="adjust" title="Adjust points" @close="adjust = false">
      <label class="label">Amount (negative to deduct)</label>
      <input v-model.number="amount" type="number" class="input" step="1" />
      <p class="mt-2 text-xs font-bold text-forest/60">Balance can't go below zero. Adjustments of 10,000+ require your password. Every adjustment is written to the ledger and audit log.</p>
      <div class="mt-4 flex justify-end"><button class="btn-primary" :disabled="!amount" @click="confirmAdjust = true">Continue</button></div>
    </Modal>
    <ConfirmModal :open="confirmAdjust" title="Confirm adjustment" :message="`${amount > 0 ? 'Credit' : 'Debit'} ${fmt(Math.abs(amount))} points ${amount > 0 ? 'to' : 'from'} ${d.user.display_name}.`" :ask-password="Math.abs(amount) >= 10000" :danger="amount < 0" :busy="busy" @close="confirmAdjust = false" @confirm="doAdjust" />
    <Modal :open="Boolean(edit)" title="Edit player" @close="edit = null">
      <template v-if="edit">
        <label class="label">Display name</label><input v-model.trim="edit.displayName" class="input" />
        <label class="label mt-3">Username</label><input v-model.trim="edit.username" class="input" />
        <div class="mt-4 flex justify-end"><button class="btn-green" @click="saveEdit">Save</button></div>
      </template>
    </Modal>
  </div>
</template>
