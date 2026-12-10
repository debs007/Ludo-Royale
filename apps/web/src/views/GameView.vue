<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { COLORS, QUICK_CHAT_PRESETS, type Color, type MatchSeatInfo } from '@ludo/engine';
import PlayerPanel from '@/components/game/PlayerPanel.vue';
import ResultModal from '@/components/game/ResultModal.vue';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import { GameController } from '@/game/GameController';
import { api, type ApiError } from '@/api/http';
import { useApp } from '@/stores/app';
import { useMatch } from '@/stores/match';

type Corner = 'tl' | 'tr' | 'bl' | 'br';
const route = useRoute();
const router = useRouter();
const app = useApp();
const match = useMatch();
const container = ref<HTMLElement>();
const controller = shallowRef<GameController | null>(null);
const animating = ref(false);
const showResult = ref(false);
const chatOpen = ref(false);
const loadError = ref('');
const autoMove = ref(localStorage.getItem('ludo.autoMove') !== 'false');
const offs: (() => void)[] = [];

const anim = computed(() => app.config?.animation ?? { diceRollMs: 900, tokenStepMs: 150 });
const turnMs = computed(() => (app.config?.turnTimeoutSeconds ?? 15) * 1000);
const seats = computed<MatchSeatInfo[]>(() => match.snapshot?.seats ?? []);
const waiting = computed(() => match.snapshot?.status === 'waiting');

/** Screen corner for each seat, matching the board rotation (own yard bottom-left, clockwise order). */
const corners = computed(() => {
  const mine: Color = match.mySeat !== null ? seats.value[match.mySeat].color : 'blue';
  const k = COLORS.indexOf(mine);
  const cw: Corner[] = ['tl', 'tr', 'br', 'bl'];
  const out: Partial<Record<Corner, MatchSeatInfo>> = {};
  for (const s of seats.value) out[cw[(COLORS.indexOf(s.color) - k + 3) % 4]] = s;
  return out;
});
const bubbles = ref<Record<number, string>>({});
watch(
  () => match.chat.length,
  () => {
    const last = match.chat[match.chat.length - 1];
    if (!last) return;
    bubbles.value = { ...bubbles.value, [last.seat]: last.text };
    setTimeout(() => {
      if (bubbles.value[last.seat] === last.text) bubbles.value = { ...bubbles.value, [last.seat]: '' };
    }, 3000);
  },
);

function panelProps(s: MatchSeatInfo, align: 'left' | 'right') {
  const p = match.game?.players[s.seat];
  return {
    seat: s,
    align,
    active: !waiting.value && match.game?.currentSeat === s.seat && match.game?.phase !== 'finished',
    deadline: match.deadline,
    totalMs: turnMs.value,
    connected: match.connected[s.seat] ?? true,
    missed: match.missed[s.seat] ?? 0,
    maxMissed: match.maxMissed,
    finishedRank: p?.finishedRank ?? null,
    forfeited: p ? !p.active : false,
    home: p ? p.tokens.filter((t) => t === 56).length : 0,
    me: s.seat === match.mySeat,
    bubble: bubbles.value[s.seat] || null,
  };
}

function mount() {
  if (!container.value || !match.snapshot || !match.game) return;
  controller.value?.dispose();
  controller.value = new GameController({
    container: container.value,
    seatColors: seats.value.map((s) => s.color),
    mySeat: match.mySeat,
    tokensPerPlayer: match.game.rules.tokensPerPlayer,
    animation: anim.value,
    onTokenTap: (i) => void match.move(i),
    onDiceTap: () => void match.roll(),
    onBusyChange: (b) => (animating.value = b),
  });
  controller.value.init(match.game, true);
  syncInteractive();
}

function syncInteractive() {
  controller.value?.setInteractive(match.canRoll, match.movable);
}

onMounted(async () => {
  match.viewing = true;
  try {
    await match.join(String(route.params.id));
  } catch (e) {
    loadError.value = (e as ApiError).message;
    return;
  }
  mount();
  offs.push(match.onEvents((events, game) => controller.value?.push(events, game)));
  offs.push(match.onResync((g) => controller.value?.init(g)));
  if (waiting.value) void match.ready();
});
onBeforeUnmount(() => {
  match.viewing = false;
  // A finished match has nothing to come back to; a live one stays in the store for the rejoin bubble.
  if (match.result || match.cancelled || match.game?.phase === 'finished') match.reset();
  offs.forEach((f) => f());
  controller.value?.dispose();
  controller.value = null;
});

watch(() => [match.canRoll, match.movable, animating.value], syncInteractive);
// Auto-move when there is effectively one choice (one token, or all movable tokens on the same cell).
watch(
  () => [match.distinctMoves, animating.value] as const,
  ([mv, busy]) => {
    if (!autoMove.value || busy || mv.length !== 1) return;
    const idx = mv[0];
    const version = match.game?.version;
    setTimeout(() => match.game?.version === version && match.distinctMoves[0] === idx && !animating.value && match.move(idx), 350);
  },
);
// Show results after the final animations have played.
watch(
  () => [match.result, animating.value] as const,
  ([r, busy]) => {
    if (r && !busy) setTimeout(() => (showResult.value = true), 600);
  },
);
watch(autoMove, (v) => localStorage.setItem('ludo.autoMove', String(v)));

/** Back from a live match just steps out: the match keeps running and a floating bubble brings you back. */
function minimize() {
  router.replace('/');
}

/** Already out (or finished) and watching: stop watching. */
async function stopWatching() {
  await match.leave().catch(() => undefined);
  router.replace('/');
}

async function playAgain() {
  const cat = match.snapshot?.categoryId;
  const mode = match.snapshot?.mode;
  match.reset();
  showResult.value = false;
  if (!cat || mode === 'tournament') return router.replace('/');
  try {
    if (mode === 'practice') {
      const r = await api('/matches/practice', { body: { categoryId: cat }, idempotent: true });
      return router.replace(`/game/${r.matchId}`);
    }
    await api('/matchmaking/join', { body: { categoryId: cat }, idempotent: true });
    router.replace('/matchmaking');
  } catch (e) {
    app.toast((e as ApiError).message, 'error');
    router.replace('/play');
  }
}

function goHome() {
  match.reset();
  router.replace('/');
}
const fmt = (n: number) => n.toLocaleString('en-IN');
</script>

<template>
  <div class="game-bg relative flex h-full flex-col overflow-hidden text-white">
    <!-- top bar -->
    <header class="safe-top flex items-center gap-2 px-3 pb-1">
      <button class="grid h-10 w-10 place-items-center rounded-2xl bg-white/10 active:scale-90" aria-label="Back" @click="match.game?.phase === 'finished' || match.result || loadError ? goHome() : minimize()"><Icon name="back" /></button>
      <div class="flex-1 text-center">
        <p class="font-display text-base font-extrabold leading-tight text-lemon">{{ match.snapshot?.categoryName ?? 'Ludo' }}</p>
        <p v-if="match.snapshot?.prizePool" class="text-xs font-bold text-white/70">Prize {{ fmt(match.snapshot.prizePool) }} · Entry {{ fmt(match.snapshot.entryFee) }}</p>
        <p v-else class="text-xs font-bold text-white/70">{{ match.snapshot?.mode === 'tournament' ? 'Tournament match' : 'Practice match' }}</p>
      </div>
      <button class="grid h-10 w-10 place-items-center rounded-2xl bg-white/10 active:scale-90" :aria-label="autoMove ? 'Disable auto-move' : 'Enable auto-move'" :class="autoMove && 'text-lemon'" @click="autoMove = !autoMove"><Icon name="fire" :size="20" /></button>
    </header>

    <!-- top players -->
    <div class="flex justify-between px-3">
      <PlayerPanel v-if="corners.tl" v-bind="panelProps(corners.tl, 'left')" />
      <span v-else />
      <PlayerPanel v-if="corners.tr" v-bind="panelProps(corners.tr, 'right')" />
    </div>

    <!-- 3D board -->
    <div ref="container" class="relative mx-2 min-h-0 flex-1" aria-label="Ludo board">
      <Transition name="fade">
        <div v-if="waiting" class="absolute inset-0 z-10 grid place-items-center">
          <div class="glass-dark px-6 py-4 text-center">
            <div class="mx-auto mb-2 h-8 w-8 animate-spin rounded-full border-4 border-white/20 border-t-lemon" />
            <p class="font-display text-lg font-extrabold">{{ match.snapshot?.mode === 'tournament' ? 'Waiting for your opponent to check in…' : 'Get ready…' }}</p>
          </div>
        </div>
      </Transition>
      <div v-if="loadError" class="absolute inset-0 grid place-items-center p-6 text-center">
        <div class="glass-dark p-5"><p class="font-bold">{{ loadError }}</p><button class="btn-jelly mt-3" @click="goHome">Back home</button></div>
      </div>
    </div>

    <!-- bottom players -->
    <div class="flex justify-between px-3">
      <PlayerPanel v-if="corners.bl" v-bind="panelProps(corners.bl, 'left')" />
      <span v-else />
      <PlayerPanel v-if="corners.br" v-bind="panelProps(corners.br, 'right')" />
    </div>

    <!-- out / finished: keep watching until the match ends -->
    <div v-if="match.spectating" class="safe-bottom flex items-center gap-3 px-4 pt-2">
      <div class="glass-dark flex flex-1 items-center gap-3 px-4 py-3">
        <Icon name="eye" :size="24" class="shrink-0 text-lemon" />
        <div class="min-w-0">
          <p class="font-display font-extrabold leading-tight">{{ match.amOut ? "You're out" : 'You finished!' }}</p>
          <p class="text-xs font-bold text-white/70">Watching the rest of the match</p>
        </div>
      </div>
      <button class="btn-ghost !border-white/30 !bg-white/10 !text-white" @click="stopWatching">Leave</button>
    </div>

    <!-- controls -->
    <div v-else class="safe-bottom flex items-center justify-between gap-3 px-4 pt-2">
      <div class="relative">
        <button class="grid h-12 w-12 place-items-center rounded-2xl bg-white/10 active:scale-90" aria-label="Quick chat" @click="chatOpen = !chatOpen"><Icon name="chat" /></button>
        <Transition name="pop">
          <div v-if="chatOpen" class="glass-dark absolute bottom-14 left-0 z-20 grid w-56 grid-cols-2 gap-1.5 p-2">
            <button v-for="(text, id) in QUICK_CHAT_PRESETS" :key="id" class="rounded-xl bg-white/10 px-2 py-1.5 text-xs font-bold active:scale-95" @click="match.sendChat(String(id)); chatOpen = false">{{ text }}</button>
          </div>
        </Transition>
      </div>
      <button
        class="btn-jelly h-16 flex-1 text-2xl transition-all"
        :class="match.canRoll && !animating ? 'animate-glowpulse' : 'opacity-60'"
        :disabled="!match.canRoll || animating"
        @click="match.roll()"
      >
        <Icon name="dice" :size="30" />
        {{ match.canRoll && !animating ? 'ROLL' : match.myTurn && match.movable.length ? 'Tap a token' : match.myTurn ? '…' : 'Waiting' }}
      </button>
      <div class="grid h-12 w-12 place-items-center rounded-2xl bg-white/10 font-display text-2xl font-extrabold text-lemon" aria-label="Last dice">{{ match.game?.dice ?? '–' }}</div>
    </div>

    <ResultModal v-if="showResult && match.result && match.snapshot && match.game" :result="match.result" :snapshot="match.snapshot" :game="match.game" :can-play-again="match.snapshot.mode !== 'tournament'" @again="playAgain" @home="goHome" />

    <Modal :open="Boolean(match.cancelled)" title="Match cancelled" :dismissible="false">
      <p class="font-semibold text-forest/80">This match was cancelled ({{ match.cancelled }}). Any entry points have been returned.</p>
      <button class="btn-jelly mt-4 w-full" @click="goHome">Back home</button>
    </Modal>
  </div>
</template>
