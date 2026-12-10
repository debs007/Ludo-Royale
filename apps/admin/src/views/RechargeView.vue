<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Modal from '@/components/Modal.vue';
import { api, dt, fmt } from '@/api';
import { useSession } from '@/stores/session';

/**
 * Coin recharges paid by UPI. Players submit the UTR of their payment; check it against the bank /
 * UPI app statement (amount and UTR) before approving — approval credits the points immediately.
 */
const s = useSession();
const tab = ref<'requests' | 'packs'>('requests');

// ── requests ──
const q = ref({ status: 'pending', search: '', page: 1 });
const data = ref<{ items: any[]; total: number; pendingCount: number }>({ items: [], total: 0, pendingCount: 0 });
const deciding = ref<{ r: any; decision: 'approve' | 'reject'; note: string } | null>(null);
const busy = ref(false);
async function load() {
  const p = new URLSearchParams({ page: String(q.value.page), pageSize: '25', status: q.value.status, search: q.value.search });
  data.value = await api(`/recharge/requests?${p}`);
}
async function decide() {
  if (!deciding.value) return;
  busy.value = true;
  try {
    const { r, decision, note } = deciding.value;
    await api(`/recharge/requests/${r.id}/${decision}`, { body: { note: note || null } });
    s.toast(decision === 'approve' ? `Approved · ${fmt(r.coins + r.bonus_coins)} points credited` : 'Rejected · player notified');
    deciding.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}

// ── packs ──
const packs = ref<any[]>([]);
const pack = ref<any>(null);
const loadPacks = async () => (packs.value = (await api('/recharge/packs')).items);
function editPack(p?: any) {
  pack.value = p
    ? { id: p.id, coins: p.coins, bonusCoins: p.bonusCoins, priceInr: p.priceInr, label: p.label ?? '', isActive: p.isActive, sortOrder: p.sortOrder }
    : { coins: 500, bonusCoins: 0, priceInr: 49, label: '', isActive: true, sortOrder: packs.value.length + 1 };
}
async function savePack() {
  busy.value = true;
  try {
    const { id, ...body } = pack.value;
    body.label = body.label?.trim() || null;
    await api(id ? `/recharge/packs/${id}` : '/recharge/packs', { method: id ? 'PUT' : 'POST', body });
    s.toast('Pack saved');
    pack.value = null;
    await loadPacks();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
async function removePack(p: any) {
  if (!confirm(`Delete the ${fmt(p.totalCoins)}-point pack (₹${p.priceInr})? Requests already submitted are unaffected.`)) return;
  await api(`/recharge/packs/${p.id}`, { method: 'DELETE' }).catch((e) => s.toast(e.message, 'err'));
  await loadPacks();
}
const perRupee = computed(() => (pack.value && pack.value.priceInr > 0 ? ((pack.value.coins + pack.value.bonusCoins) / pack.value.priceInr).toFixed(1) : '—'));

onMounted(() => Promise.all([load(), loadPacks()]));
const inr = (n: unknown) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const statusColor: Record<string, string> = { pending: 'bg-amber-100 text-amber-800', approved: 'bg-emerald/15 text-emerald', rejected: 'bg-red-100 text-red-700' };
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center gap-2">
      <h1 class="h1 flex-1">Coin recharges</h1>
      <button class="btn" :class="tab === 'requests' ? 'bg-forest text-lemon' : 'btn-ghost'" @click="tab = 'requests'">
        Requests<span v-if="data.pendingCount" class="badge ml-1 bg-red-500 text-white">{{ data.pendingCount }}</span>
      </button>
      <button class="btn" :class="tab === 'packs' ? 'bg-forest text-lemon' : 'btn-ghost'" @click="tab = 'packs'">Packs</button>
    </div>
    <p class="mt-2 text-sm font-semibold text-forest/60">
      Players pay your UPI ID and send the UTR. Match the <b>UTR and amount</b> in your bank or UPI app before approving — approving adds the points at once.
      UPI ID, payee name and on/off are under <router-link to="/settings" class="text-emerald underline">Game config → Coin recharge</router-link>.
    </p>

    <template v-if="tab === 'requests'">
      <form class="mt-4 flex flex-wrap gap-2" @submit.prevent="q.page = 1; load()">
        <select v-model="q.status" class="input w-40" @change="q.page = 1; load()">
          <option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="">All</option>
        </select>
        <input v-model="q.search" class="input max-w-xs" placeholder="UTR, player ID, email, name…" />
        <button class="btn-green">Search</button>
      </form>
      <div class="card mt-4 overflow-x-auto">
        <table class="table">
          <thead><tr><th>#</th><th>Player</th><th>Paid</th><th>Points</th><th>UTR</th><th>To UPI ID</th><th>Submitted</th><th>Status</th><th /></tr></thead>
          <tbody>
            <tr v-for="r in data.items" :key="r.id">
              <td>{{ r.id }}</td>
              <td><router-link :to="`/users/${r.user_id}`" class="font-bold text-emerald">{{ r.display_name }}</router-link><div class="text-xs text-forest/50">{{ r.user_code }} · {{ r.email ?? '—' }}</div></td>
              <td class="font-display text-base font-extrabold">{{ inr(r.price_inr) }}</td>
              <td>{{ fmt(r.coins) }}<span v-if="r.bonus_coins" class="text-emerald"> +{{ fmt(r.bonus_coins) }}</span></td>
              <td class="font-mono text-sm font-bold">{{ r.utr }}</td>
              <td class="text-xs">{{ r.upi_id }}</td>
              <td>{{ dt(r.created_at) }}</td>
              <td>
                <span class="badge capitalize" :class="statusColor[r.status]">{{ r.status }}</span>
                <div v-if="r.status !== 'pending'" class="text-xs text-forest/50">{{ r.admin_name }} · {{ dt(r.decided_at) }}</div>
                <div v-if="r.admin_note" class="max-w-[220px] text-xs text-forest/70">{{ r.admin_note }}</div>
              </td>
              <td class="whitespace-nowrap text-right">
                <template v-if="r.status === 'pending'">
                  <button class="btn-green px-2.5 py-1" @click="deciding = { r, decision: 'approve', note: '' }">Approve</button>
                  <button class="btn-ghost ml-1 px-2.5 py-1 text-red-600" @click="deciding = { r, decision: 'reject', note: '' }">Reject</button>
                </template>
              </td>
            </tr>
            <tr v-if="!data.items.length"><td colspan="9" class="py-6 text-center font-bold text-forest/50">No {{ q.status || '' }} requests</td></tr>
          </tbody>
        </table>
      </div>
      <div class="mt-3 flex items-center justify-between text-sm font-bold">
        <span>{{ fmt(data.total) }} requests</span>
        <div class="flex gap-2">
          <button class="btn-ghost" :disabled="q.page <= 1" @click="q.page--; load()">Prev</button>
          <span class="self-center">Page {{ q.page }}</span>
          <button class="btn-ghost" :disabled="q.page * 25 >= data.total" @click="q.page++; load()">Next</button>
        </div>
      </div>
    </template>

    <template v-else>
      <div class="mt-4 flex justify-end"><button class="btn-primary" @click="editPack()">+ New pack</button></div>
      <div class="card mt-3 overflow-x-auto">
        <table class="table">
          <thead><tr><th>Price</th><th>Points</th><th>Bonus</th><th>Player gets</th><th>Label</th><th>Order</th><th>Status</th><th /></tr></thead>
          <tbody>
            <tr v-for="p in packs" :key="p.id">
              <td class="font-display text-base font-extrabold">{{ inr(p.priceInr) }}</td>
              <td>{{ fmt(p.coins) }}</td><td>{{ fmt(p.bonusCoins) }}</td><td class="font-bold">{{ fmt(p.totalCoins) }}</td>
              <td>{{ p.label ?? '—' }}</td><td>{{ p.sortOrder }}</td>
              <td><span class="badge" :class="p.isActive ? 'bg-emerald/15 text-emerald' : 'bg-forest/10 text-forest/50'">{{ p.isActive ? 'active' : 'hidden' }}</span></td>
              <td class="whitespace-nowrap text-right"><button class="btn-ghost px-2 py-1" @click="editPack(p)">Edit</button> <button class="btn-ghost px-2 py-1 text-red-600" @click="removePack(p)">Delete</button></td>
            </tr>
            <tr v-if="!packs.length"><td colspan="8" class="py-6 text-center font-bold text-forest/50">No packs yet</td></tr>
          </tbody>
        </table>
      </div>
    </template>

    <Modal :open="Boolean(deciding)" :title="deciding?.decision === 'approve' ? 'Approve recharge' : 'Reject recharge'" @close="deciding = null">
      <template v-if="deciding">
        <div class="rounded-xl bg-forest/5 p-3 text-sm font-semibold">
          <p><b>{{ deciding.r.display_name }}</b> ({{ deciding.r.user_code }}) says they paid <b>{{ inr(deciding.r.price_inr) }}</b> to <b>{{ deciding.r.upi_id }}</b>.</p>
          <p class="mt-1">UTR <span class="font-mono font-bold">{{ deciding.r.utr }}</span></p>
        </div>
        <p v-if="deciding.decision === 'approve'" class="mt-3 text-sm font-bold text-emerald">Only approve after you've found this UTR and amount in your statement. {{ fmt(deciding.r.coins + deciding.r.bonus_coins) }} points will be credited now.</p>
        <label class="label mt-3">{{ deciding.decision === 'approve' ? 'Note (optional, internal)' : 'Reason (shown to the player)' }}</label>
        <input v-model.trim="deciding.note" class="input" maxlength="255" :placeholder="deciding.decision === 'reject' ? 'e.g. No payment found for this UTR' : ''" />
        <div class="mt-4 flex justify-end gap-2">
          <button class="btn-ghost" @click="deciding = null">Cancel</button>
          <button v-if="deciding.decision === 'approve'" class="btn-green" :disabled="busy" @click="decide">Approve & credit</button>
          <button v-else class="btn bg-red-600 text-white" :disabled="busy || deciding.note.length < 3" @click="decide">Reject</button>
        </div>
      </template>
    </Modal>

    <Modal :open="Boolean(pack)" :title="pack?.id ? 'Edit pack' : 'New pack'" @close="pack = null">
      <form v-if="pack" class="grid gap-3 sm:grid-cols-2" @submit.prevent="savePack">
        <div><label class="label">Price (₹)</label><input v-model.number="pack.priceInr" type="number" min="1" step="0.01" class="input" required /></div>
        <div><label class="label">Points</label><input v-model.number="pack.coins" type="number" min="1" class="input" required /></div>
        <div><label class="label">Bonus points</label><input v-model.number="pack.bonusCoins" type="number" min="0" class="input" /></div>
        <div><label class="label">Label (optional)</label><input v-model="pack.label" class="input" maxlength="40" placeholder="Popular, Best value…" /></div>
        <div><label class="label">Sort order</label><input v-model.number="pack.sortOrder" type="number" class="input" /></div>
        <label class="flex items-end gap-2 pb-2 text-sm font-bold"><input v-model="pack.isActive" type="checkbox" class="accent-emerald" /> Shown to players</label>
        <p class="text-sm font-semibold text-forest/60 sm:col-span-2">Player gets {{ fmt(pack.coins + pack.bonusCoins) }} points · {{ perRupee }} points per ₹</p>
        <div class="flex justify-end sm:col-span-2"><button class="btn-green" :disabled="busy">Save pack</button></div>
      </form>
    </Modal>
  </div>
</template>
