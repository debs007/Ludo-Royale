<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '@/components/ui/Icon.vue';
import { LUDO_COLORS } from '@/game/palette';
import { useApp } from '@/stores/app';
import { useAuth } from '@/stores/auth';
import { useMatch } from '@/stores/match';

/**
 * Floating "rejoin" bubble for a live match the player stepped out of.
 * Tap → back to the board. Drag onto the bin at the bottom → leave the match (forfeit, or stop watching).
 * It disappears by itself when the match ends.
 */
const SIZE = 66;
const EDGE = 10;
const HIDDEN_ON = new Set(['game', 'auth', 'splash', 'matchmaking']);

const route = useRoute();
const router = useRouter();
const app = useApp();
const auth = useAuth();
const match = useMatch();

const visible = computed(() => auth.signedIn && match.inGame && !match.viewing && !HIDDEN_ON.has(String(route.name ?? '')));
const myColor = computed(() => {
  const s = match.snapshot?.seats.find((x) => x.seat === match.mySeat);
  return s ? LUDO_COLORS[s.color] : '#FFE600';
});
const label = computed(() => {
  if (match.status === 'waiting') return 'Starting…';
  if (match.spectating) return 'Watching';
  if (match.myTurn) return 'Your turn!';
  return 'Live match';
});

// Load a match that was already running when the app opened (reload, reopened PWA).
watch(
  () => auth.signedIn,
  (v) => v && void match.loadActive(),
  { immediate: true },
);

// ── position & dragging ──
const vw = () => window.innerWidth;
const vh = () => window.innerHeight;
const pos = ref({ x: vw() - SIZE - EDGE, y: vh() - SIZE - 120 });
const dragging = ref(false);
const settling = ref(false);
const overBin = ref(false);
let start: { px: number; py: number; x: number; y: number; id: number } | null = null;
let moved = false;

// The bin sits just above the bottom navigation bar.
const binCenter = () => ({ x: vw() / 2, y: vh() - 170 });
function isOverBin(x: number, y: number) {
  const b = binCenter();
  return Math.hypot(x + SIZE / 2 - b.x, y + SIZE / 2 - b.y) < 70;
}
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function onDown(e: PointerEvent) {
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  start = { px: e.clientX, py: e.clientY, x: pos.value.x, y: pos.value.y, id: e.pointerId };
  moved = false;
  settling.value = false;
}
function onMove(e: PointerEvent) {
  if (!start || e.pointerId !== start.id) return;
  const dx = e.clientX - start.px;
  const dy = e.clientY - start.py;
  if (!moved && Math.hypot(dx, dy) < 6) return;
  moved = true;
  dragging.value = true;
  const x = clamp(start.x + dx, 0, vw() - SIZE);
  const y = clamp(start.y + dy, 0, vh() - SIZE);
  pos.value = { x, y };
  const over = isOverBin(x, y);
  if (over && !overBin.value) navigator.vibrate?.(15);
  overBin.value = over;
}
async function onUp(e: PointerEvent) {
  if (!start || e.pointerId !== start.id) return;
  start = null;
  if (!moved) return rejoin();
  dragging.value = false;
  if (overBin.value) {
    overBin.value = false;
    return leave();
  }
  // Snap to the nearest side, like a chat head.
  settling.value = true;
  const x = pos.value.x + SIZE / 2 < vw() / 2 ? EDGE : vw() - SIZE - EDGE;
  pos.value = { x, y: clamp(pos.value.y, 70, vh() - SIZE - 100) };
}
function onCancel() {
  start = null;
  dragging.value = false;
  overBin.value = false;
}

function rejoin() {
  if (match.matchId) router.push(`/game/${match.matchId}`);
}

async function leave() {
  const forfeit = !match.spectating && match.status !== null;
  const fee = match.snapshot?.entryFee ?? 0;
  try {
    await match.leave();
    app.toast(forfeit ? `You left the match${fee ? ' · entry fee forfeited' : ''}` : 'Stopped watching', 'info', 3500);
  } catch {
    app.toast('Could not leave the match, try again', 'error');
  }
  pos.value = { x: vw() - SIZE - EDGE, y: vh() - SIZE - 120 };
}

// ── turn timer ring ──
const now = ref(Date.now());
let raf = 0;
const loop = () => {
  now.value = Date.now();
  raf = requestAnimationFrame(loop);
};
watch(
  () => visible.value && match.myTurn,
  (on) => {
    cancelAnimationFrame(raf);
    if (on) raf = requestAnimationFrame(loop);
  },
  { immediate: true },
);
onBeforeUnmount(() => cancelAnimationFrame(raf));
const turnMs = computed(() => (app.config?.turnTimeoutSeconds ?? 15) * 1000);
const progress = computed(() => (match.myTurn && match.deadline ? clamp((match.deadline - now.value) / turnMs.value, 0, 1) : 0));
const R = 30;
const C = 2 * Math.PI * R;

const onResize = () => (pos.value = { x: clamp(pos.value.x, 0, vw() - SIZE), y: clamp(pos.value.y, 0, vh() - SIZE) });
window.addEventListener('resize', onResize);
onBeforeUnmount(() => window.removeEventListener('resize', onResize));
</script>

<template>
  <Teleport to="body">
    <!-- leave target -->
    <Transition name="fade">
      <div v-if="visible && dragging" class="pointer-events-none fixed inset-x-0 bottom-0 z-[44] flex flex-col items-center bg-gradient-to-t from-black/50 via-black/25 to-transparent pb-[calc(env(safe-area-inset-bottom)+100px)] pt-24">
        <div class="grid h-[84px] w-[84px] place-items-center rounded-full border-4 border-white/80 text-white transition-all duration-150" :class="overBin ? 'scale-125 bg-ludo-red shadow-[0_0_30px_8px_rgba(232,66,76,.6)]' : 'bg-black/30'">
          <Icon name="close" :size="38" />
        </div>
        <p class="mt-2 font-display text-sm font-extrabold text-white drop-shadow">{{ match.spectating ? 'Release to stop watching' : 'Release to leave the match' }}</p>
      </div>
    </Transition>

    <!-- bubble (the pop animation sits on the inner element so it doesn't fight the drag transform) -->
      <div
        v-if="visible"
        class="fixed left-0 top-0 z-[45] touch-none select-none"
        :class="settling && 'transition-transform duration-300 ease-out'"
        :style="{ transform: `translate(${pos.x}px, ${pos.y}px)` }"
        role="button"
        tabindex="0"
        :aria-label="`${label} — tap to return to the match, drag to the bottom to leave`"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointercancel="onCancel"
        @keydown.enter="rejoin"
        @transitionend="settling = false"
      >
        <Transition name="pop" appear>
        <div class="relative grid place-items-center rounded-full transition-transform" :style="{ width: `${SIZE}px`, height: `${SIZE}px` }" :class="[dragging && 'scale-110', overBin && 'scale-90 opacity-80']">
          <span v-if="match.myTurn && !dragging" class="absolute inset-0 animate-ping rounded-full bg-lemon/50" />
          <svg class="absolute inset-0 -rotate-90" viewBox="0 0 66 66" aria-hidden="true">
            <circle cx="33" cy="33" :r="R" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="4" />
            <circle v-if="match.myTurn" cx="33" cy="33" :r="R" fill="none" :stroke="progress < 0.3 ? '#E8424C' : '#FFE600'" stroke-width="4" stroke-linecap="round" :stroke-dasharray="C" :stroke-dashoffset="C * (1 - progress)" />
          </svg>
          <div class="grid h-[54px] w-[54px] place-items-center rounded-full bg-gradient-to-br from-emerald to-forest text-lemon shadow-[0_8px_22px_rgba(7,91,55,.45)]" :style="{ boxShadow: `0 0 0 3px ${myColor}, 0 8px 22px rgba(7,91,55,.45)` }">
            <Icon :name="match.spectating ? 'eye' : 'dice'" :size="28" />
          </div>
          <span class="absolute -top-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full px-2 py-0.5 font-display text-[10px] font-extrabold shadow" :class="match.myTurn ? 'bg-lemon text-forest' : 'bg-forest text-lemon'">{{ label }}</span>
        </div>
        </Transition>
      </div>
  </Teleport>
</template>
