<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageShell from '@/components/PageShell.vue';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import PointsPill from '@/components/ui/PointsPill.vue';
import { api, type ApiError } from '@/api/http';
import { useApp } from '@/stores/app';
import { useMatch } from '@/stores/match';

interface Category {
  id: number;
  mode: 'classic' | 'practice';
  name: string;
  entryFee: number;
  playerCount: 2 | 4;
  winnerReward: number;
  runnerUpReward: number;
  prizePool: number;
  difficulty: string | null;
}
const route = useRoute();
const router = useRouter();
const app = useApp();
const match = useMatch();
const tab = ref<'classic' | 'practice'>(route.query.tab === 'practice' ? 'practice' : 'classic');
const players = ref<2 | 4>(2);
const difficulty = ref<string>('all');
const cats = ref<{ classic: Category[]; practice: Category[] }>({ classic: [], practice: [] });
const confirm = ref<Category | null>(null);
const busy = ref(false);

onMounted(async () => {
  const [c, p] = await Promise.all([api('/categories?mode=classic'), api('/categories?mode=practice')]);
  cats.value = { classic: c.items, practice: p.items };
});
watch(tab, (t) => router.replace({ query: { tab: t } }));

const list = computed(() =>
  tab.value === 'classic'
    ? cats.value.classic.filter((c) => c.playerCount === players.value)
    : cats.value.practice.filter((c) => c.playerCount === players.value && (difficulty.value === 'all' || c.difficulty === difficulty.value)),
);
const fmt = (n: number) => n.toLocaleString('en-IN');
const diffColor: Record<string, string> = { easy: 'bg-emerald/15 text-emerald', medium: 'bg-lemon/40 text-forest', hard: 'bg-orange-200 text-orange-800', expert: 'bg-ludo-red/15 text-ludo-red' };

async function start(c: Category) {
  if (c.entryFee > app.wallet.available) return app.toast('Not enough points for this table', 'error');
  busy.value = true;
  try {
    // Starting a new game takes you out of the current one (the server forfeits it), so drop it here too.
    if (c.mode === 'classic') {
      await api('/matchmaking/join', { body: { categoryId: c.id }, idempotent: true });
      match.reset();
      await router.push('/matchmaking');
    } else {
      const r = await api('/matches/practice', { body: { categoryId: c.id }, idempotent: true });
      match.reset();
      await router.push(`/game/${r.matchId}`);
    }
  } catch (e) {
    const err = e as ApiError;
    if (err.code === 'ALREADY_QUEUED') return router.push('/matchmaking');
    app.toast(err.message, 'error');
  } finally {
    busy.value = false;
    confirm.value = null;
  }
}
</script>

<template>
  <PageShell title="Play">
    <template #right><PointsPill :value="app.wallet.available" /></template>

    <div class="glass grid grid-cols-2 p-1">
      <button v-for="t in (['classic', 'practice'] as const)" :key="t" class="flex items-center justify-center gap-2 rounded-2xl py-2.5 font-display text-lg font-extrabold transition-all" :class="tab === t ? 'bg-forest text-lemon shadow-glow-green' : 'text-forest/60'" @click="tab = t">
        <Icon :name="t === 'classic' ? 'users' : 'target'" /> {{ t === 'classic' ? 'Classic' : 'Practice' }}
      </button>
    </div>

    <div class="mt-4 flex items-center gap-2">
      <span class="text-sm font-extrabold text-forest/70">Players</span>
      <button v-for="n in ([2, 4] as const)" :key="n" class="chip px-4 py-1.5 text-sm transition-all" :class="players === n ? 'bg-lemon text-forest shadow-glow' : 'bg-white/60 text-forest/60'" @click="players = n">
        {{ n }} Players
      </button>
    </div>
    <div v-if="tab === 'practice'" class="no-scrollbar mt-3 flex gap-2 overflow-x-auto">
      <button v-for="d in ['all', 'easy', 'medium', 'hard', 'expert']" :key="d" class="chip shrink-0 px-3 py-1.5 text-sm capitalize" :class="difficulty === d ? 'bg-forest text-lemon' : 'bg-white/60 text-forest/70'" @click="difficulty = d">{{ d }}</button>
    </div>

    <TransitionGroup name="pop" tag="div" class="mt-4 space-y-3">
      <div v-for="c in list" :key="c.id" class="glass liquid flex items-center gap-3 p-3.5">
        <div class="grid h-16 w-16 shrink-0 place-items-center rounded-2xl bg-gradient-to-b from-lemon to-mustard text-forest shadow-glow">
          <div class="text-center leading-none"><Icon name="coin" :size="20" class="mx-auto" /><p class="mt-1 font-display text-sm font-extrabold">{{ c.entryFee ? fmt(c.entryFee) : 'FREE' }}</p></div>
        </div>
        <div class="min-w-0 flex-1">
          <p class="truncate font-display text-lg font-extrabold leading-tight">{{ c.name }}</p>
          <p class="text-sm font-bold text-forest/70">
            <template v-if="c.prizePool">Win <span class="text-emerald">{{ fmt(c.winnerReward) }}</span><template v-if="c.runnerUpReward"> · 2nd {{ fmt(c.runnerUpReward) }}</template></template>
            <template v-else>Free · just for practice</template>
          </p>
          <span v-if="c.difficulty && tab === 'practice'" class="chip mt-1 capitalize" :class="diffColor[c.difficulty]">{{ c.difficulty }}</span>
        </div>
        <button class="btn-jelly px-4 py-2" :disabled="busy" @click="c.entryFee ? (confirm = c) : start(c)">Play</button>
      </div>
    </TransitionGroup>
    <p v-if="!list.length" class="glass mt-4 p-6 text-center font-bold text-forest/60">No tables available right now.</p>

    <Modal :open="Boolean(confirm)" title="Join table?" @close="confirm = null">
      <template v-if="confirm">
        <p class="font-semibold text-forest/80"><b>{{ fmt(confirm.entryFee) }} points</b> will be held as your entry fee. If no match starts, they are returned automatically.</p>
        <p v-if="match.inGame" class="mt-2 rounded-2xl bg-ludo-red/10 p-3 text-sm font-bold text-ludo-red">You're still in a match. Joining this table makes you leave it.</p>
        <div class="mt-3 flex items-center justify-between rounded-2xl bg-white/60 p-3 font-bold"><span>Your balance</span><span>{{ fmt(app.wallet.available) }}</span></div>
        <button class="btn-jelly mt-4 w-full" :disabled="busy" @click="start(confirm)">{{ busy ? 'Joining…' : `Pay ${fmt(confirm.entryFee)} & play` }}</button>
      </template>
    </Modal>
  </PageShell>
</template>
