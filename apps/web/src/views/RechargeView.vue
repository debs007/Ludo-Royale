<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import PageShell from '@/components/PageShell.vue';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import { api, type ApiError } from '@/api/http';
import { onServer } from '@/api/socket';
import { useApp } from '@/stores/app';
import { useAuth } from '@/stores/auth';

interface Pack {
  id: number;
  coins: number;
  bonusCoins: number;
  totalCoins: number;
  priceInr: number;
  label: string | null;
}
interface RechargeRequest {
  id: number;
  totalCoins: number;
  priceInr: number;
  utr: string;
  status: 'pending' | 'approved' | 'rejected';
  note: string | null;
  createdAt: string;
}
interface Options {
  enabled: boolean;
  upiId: string | null;
  payeeName: string | null;
  instructions: string;
  packs: Pack[];
  requests: RechargeRequest[];
}

const app = useApp();
const auth = useAuth();
const opts = ref<Options | null>(null);
const selected = ref<Pack | null>(null);
const utr = ref('');
const submitting = ref(false);
const formError = ref('');
const qr = ref('');
const offs: (() => void)[] = [];

async function load() {
  opts.value = await api('/recharge');
}
onMounted(async () => {
  await load().catch((e: ApiError) => app.toast(e.message, 'error'));
  // Refresh the list when an admin approves or rejects one of our requests.
  offs.push(onServer<{ data?: { rechargeId?: number } }>('notification:new', (n) => n?.data?.rechargeId && void load()));
});
onBeforeUnmount(() => offs.forEach((f) => f()));

/** UPI deep link: opens GPay / PhonePe / Paytm with the payee and exact amount filled in. */
const upiLink = computed(() => {
  if (!opts.value?.upiId || !selected.value) return '';
  const p = new URLSearchParams({
    pa: opts.value.upiId,
    pn: opts.value.payeeName || 'Ludo Royale',
    am: selected.value.priceInr.toFixed(2),
    cu: 'INR',
    tn: `Ludo ${auth.me?.userCode ?? ''}`.trim(),
  });
  return `upi://pay?${p.toString()}`;
});

watch(upiLink, async (link) => {
  qr.value = '';
  if (!link) return;
  const QR = await import('qrcode');
  qr.value = await QR.toDataURL(link, { width: 420, margin: 1, color: { dark: '#075B37', light: '#FFFFFF' } });
});

function choose(p: Pack) {
  selected.value = p;
  utr.value = '';
  formError.value = '';
}

const cleanUtr = computed(() => utr.value.replace(/[\s-]/g, '').toUpperCase());
const utrValid = computed(() => /^[A-Z0-9]{10,22}$/.test(cleanUtr.value));

async function submit() {
  if (!selected.value || !utrValid.value) return;
  submitting.value = true;
  formError.value = '';
  try {
    await api('/recharge/requests', { body: { packId: selected.value.id, utr: cleanUtr.value }, idempotent: true });
    app.toast('Submitted · points are added once your payment is verified', 'success', 4500);
    selected.value = null;
    await load();
  } catch (e) {
    formError.value = (e as ApiError).message;
  } finally {
    submitting.value = false;
  }
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    app.toast(`${what} copied`, 'success', 1500);
  } catch {
    app.toast(text, 'info', 4000);
  }
}

const fmt = (n: number) => Number(n).toLocaleString('en-IN');
const inr = (n: number) => `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
const statusStyle: Record<RechargeRequest['status'], string> = {
  pending: 'bg-lemon/50 text-forest',
  approved: 'bg-emerald/15 text-emerald',
  rejected: 'bg-ludo-red/15 text-ludo-red',
};
const statusText: Record<RechargeRequest['status'], string> = { pending: 'Checking payment', approved: 'Added', rejected: 'Not approved' };
</script>

<template>
  <PageShell back title="Recharge">
    <div class="glass-dark liquid flex items-center gap-3 p-4 text-white">
      <div class="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-b from-lemon to-gold text-forest"><Icon name="coin" :size="28" /></div>
      <div>
        <p class="text-xs font-bold text-white/70">Your balance</p>
        <p class="font-display text-3xl font-extrabold leading-none text-lemon">{{ fmt(app.wallet.available) }}</p>
      </div>
    </div>

    <template v-if="opts">
      <p v-if="!opts.enabled" class="glass mt-4 p-6 text-center font-bold text-forest/70">Recharge isn't available right now. Please check back later.</p>

      <template v-else>
        <h2 class="mt-5 font-display text-xl font-extrabold">Choose a pack</h2>
        <div class="mt-2 grid grid-cols-2 gap-3">
          <button v-for="p in opts.packs" :key="p.id" class="glass liquid relative flex flex-col items-center gap-1 p-4 text-center active:scale-[.97]" @click="choose(p)">
            <span v-if="p.label" class="chip absolute right-2 top-2 whitespace-nowrap bg-ludo-red px-2 py-0.5 text-[10px] text-white shadow">{{ p.label }}</span>
            <Icon name="coin" :size="30" class="text-mustard" />
            <p class="font-display text-2xl font-extrabold leading-none">{{ fmt(p.totalCoins) }}</p>
            <p v-if="p.bonusCoins" class="text-[11px] font-extrabold text-emerald">{{ fmt(p.coins) }} + {{ fmt(p.bonusCoins) }} bonus</p>
            <p v-else class="text-[11px] font-bold text-forest/50">points</p>
            <span class="btn-jelly mt-2 w-full px-3 py-1.5 text-base">{{ inr(p.priceInr) }}</span>
          </button>
        </div>
        <p v-if="!opts.packs.length" class="glass mt-2 p-5 text-center font-bold text-forest/60">No packs right now.</p>
      </template>

      <template v-if="opts.requests.length">
        <h2 class="mt-6 font-display text-xl font-extrabold">Your recharges</h2>
        <div class="mt-2 space-y-2">
          <div v-for="r in opts.requests" :key="r.id" class="glass flex items-center gap-3 p-3">
            <div class="min-w-0 flex-1">
              <p class="font-bold">{{ fmt(r.totalCoins) }} points · {{ inr(r.priceInr) }}</p>
              <p class="truncate text-xs font-semibold text-forest/60">UTR {{ r.utr }} · {{ new Date(r.createdAt).toLocaleString() }}</p>
              <p v-if="r.status === 'rejected' && r.note" class="mt-0.5 text-xs font-bold text-ludo-red">{{ r.note }}</p>
            </div>
            <span class="chip shrink-0" :class="statusStyle[r.status]">{{ statusText[r.status] }}</span>
          </div>
        </div>
      </template>
    </template>

    <Modal :open="Boolean(selected)" :title="selected ? `Pay ${inr(selected.priceInr)}` : ''" @close="selected = null">
      <div v-if="selected && opts" class="no-scrollbar -mx-1 max-h-[72vh] overflow-y-auto px-1">
        <p class="text-sm font-semibold text-forest/80">You get <b>{{ fmt(selected.totalCoins) }} points</b>{{ selected.bonusCoins ? ` (incl. ${fmt(selected.bonusCoins)} bonus)` : '' }}.</p>

        <div class="mt-3 flex flex-col items-center rounded-3xl bg-white p-3 shadow-glass">
          <img v-if="qr" :src="qr" alt="UPI QR code for this payment" class="h-52 w-52" />
          <div v-else class="h-52 w-52 animate-pulse rounded-2xl bg-forest/10" />
          <p class="mt-1 text-xs font-bold text-forest/60">Scan with any UPI app</p>
        </div>
        <a :href="upiLink" class="btn-green mt-3 w-full">Pay with UPI app</a>

        <div class="mt-3 space-y-2">
          <div class="flex items-center justify-between gap-2 rounded-2xl bg-white/70 px-3 py-2">
            <div class="min-w-0"><p class="text-[11px] font-bold text-forest/60">UPI ID</p><p class="truncate font-display font-extrabold">{{ opts.upiId }}</p></div>
            <button class="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-forest/10 text-forest active:scale-90" aria-label="Copy UPI ID" @click="copy(opts.upiId!, 'UPI ID')"><Icon name="copy" :size="18" /></button>
          </div>
          <div class="flex items-center justify-between gap-2 rounded-2xl bg-white/70 px-3 py-2">
            <div><p class="text-[11px] font-bold text-forest/60">Exact amount</p><p class="font-display font-extrabold">{{ inr(selected.priceInr) }}</p></div>
            <button class="grid h-9 w-9 place-items-center rounded-xl bg-forest/10 text-forest active:scale-90" aria-label="Copy amount" @click="copy(selected.priceInr.toFixed(2), 'Amount')"><Icon name="copy" :size="18" /></button>
          </div>
        </div>
        <p class="mt-3 text-xs font-semibold text-forest/70">{{ opts.instructions }}</p>

        <label class="mt-3 block text-sm font-extrabold" for="utr">UTR / transaction ID</label>
        <input id="utr" v-model="utr" class="input mt-1 font-display tracking-wider" inputmode="numeric" autocomplete="off" maxlength="26" placeholder="e.g. 412345678901" />
        <p v-if="utr && !utrValid" class="mt-1 text-xs font-bold text-forest/60">Usually 12 digits — find it in your UPI app's payment details.</p>
        <p v-if="formError" class="mt-2 rounded-xl bg-ludo-red/10 px-3 py-2 text-sm font-bold text-ludo-red" role="alert">{{ formError }}</p>
        <button class="btn-jelly mt-3 w-full" :disabled="!utrValid || submitting" @click="submit">{{ submitting ? 'Submitting…' : "I've paid — submit" }}</button>
      </div>
    </Modal>
  </PageShell>
</template>
