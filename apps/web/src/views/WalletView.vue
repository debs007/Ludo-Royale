<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import PageShell from '@/components/PageShell.vue';
import Icon from '@/components/ui/Icon.vue';
import { api } from '@/api/http';
import { useApp } from '@/stores/app';

const app = useApp();
const router = useRouter();
const items = ref<any[]>([]);
const more = ref(true);
const loading = ref(false);
async function load() {
  if (loading.value || !more.value) return;
  loading.value = true;
  const last = items.value[items.value.length - 1];
  const r = await api(`/me/transactions?limit=30${last ? `&before=${last.id}` : ''}`);
  items.value.push(...r.items);
  more.value = r.items.length === 30;
  loading.value = false;
}
onMounted(async () => {
  app.setWallet(await api('/me/wallet'));
  await load();
});
const LABELS: Record<string, string> = {
  signup_bonus: 'Welcome bonus', daily_reward: 'Daily reward', match_entry_reserve: 'Entry fee held', match_entry_release: 'Entry refunded',
  match_entry_capture: 'Entry fee paid', match_reward: 'Match reward', tournament_entry: 'Tournament entry', tournament_prize: 'Tournament prize',
  tournament_refund: 'Tournament refund', admin_credit: 'Bonus', admin_debit: 'Adjustment', recharge: 'Recharge',
};
const sign = (t: any) => (['credit', 'release'].includes(t.direction) ? '+' : t.direction === 'reserve' || t.direction === 'capture' || t.direction === 'debit' ? '−' : '');
const fmt = (n: number) => Number(n).toLocaleString('en-IN');
</script>

<template>
  <PageShell back title="Wallet">
    <div class="glass-dark liquid p-5 text-white">
      <p class="text-sm font-bold text-white/70">Available points</p>
      <p class="title-outline text-5xl">{{ fmt(app.wallet.available) }}</p>
      <p v-if="app.wallet.reserved" class="mt-1 text-sm font-bold text-lemon">{{ fmt(app.wallet.reserved) }} held for a match in progress</p>
      <button v-if="app.config?.rechargeEnabled" class="btn-jelly mt-4 w-full" @click="router.push('/wallet/recharge')"><Icon name="plus" /> Recharge</button>
      <p class="mt-3 text-xs font-semibold text-white/60">Points are virtual and can't be withdrawn or exchanged for cash.</p>
    </div>
    <h2 class="mt-5 font-display text-xl font-extrabold">History</h2>
    <div class="mt-2 space-y-2">
      <div v-for="t in items" :key="t.id" class="glass flex items-center gap-3 p-3">
        <div class="grid h-10 w-10 place-items-center rounded-xl" :class="sign(t) === '+' ? 'bg-emerald/15 text-emerald' : 'bg-forest/10 text-forest/60'"><Icon :name="t.type === 'recharge' ? 'coin' : t.type.includes('tournament') ? 'trophy' : t.type.includes('match') ? 'dice' : 'gift'" :size="20" /></div>
        <div class="min-w-0 flex-1"><p class="truncate font-bold">{{ LABELS[t.type] ?? t.type }}</p><p class="truncate text-xs font-semibold text-forest/60">{{ t.description }} · {{ new Date(t.created_at).toLocaleString() }}</p></div>
        <p class="font-display font-extrabold" :class="sign(t) === '+' ? 'text-emerald' : 'text-forest/70'">{{ sign(t) }}{{ fmt(t.amount) }}</p>
      </div>
      <button v-if="more" class="btn-ghost w-full" :disabled="loading" @click="load">{{ loading ? 'Loading…' : 'Load more' }}</button>
    </div>
  </PageShell>
</template>
