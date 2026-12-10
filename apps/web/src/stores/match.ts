import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { getLegalMoves, type GameEvent, type GameEventsPayload, type GameState, type MatchCompletedPayload, type MatchSnapshot, type PublicGameState } from '@ludo/engine';
import { api, ApiError } from '@/api/http';
import { onReconnect, onServer, send } from '@/api/socket';
import { useApp } from './app';

type Listener = (events: GameEvent[], game: PublicGameState) => void;

/**
 * Client view of a live match. All state comes from the server; the client only sends intents
 * (roll / move) tagged with the state version they were based on.
 */
export const useMatch = defineStore('match', () => {
  const app = useApp();
  const snapshot = shallowRef<MatchSnapshot | null>(null);
  const game = shallowRef<PublicGameState | null>(null);
  const deadline = ref<number | null>(null);
  const result = ref<MatchCompletedPayload | null>(null);
  const cancelled = ref<string | null>(null);
  const pending = ref(false);
  const chat = ref<{ seat: number; text: string; at: number }[]>([]);
  const connected = ref<Record<number, boolean>>({});
  /** Missed turns per seat (3 = out); updated live from player:timeout. */
  const missed = ref<Record<number, number>>({});
  /** True while the game screen is on screen; otherwise the floating rejoin bubble represents the match. */
  const viewing = ref(false);
  const listeners = new Set<Listener>();
  const resyncListeners = new Set<(g: PublicGameState) => void>();

  const matchId = computed(() => snapshot.value?.matchId ?? null);
  const mySeat = computed(() => snapshot.value?.mySeat ?? null);
  const status = computed(() => snapshot.value?.status ?? null);
  const maxMissed = computed(() => snapshot.value?.maxMissedTurns ?? 3);
  const myPlayer = computed(() => (game.value && mySeat.value !== null ? game.value.players[mySeat.value] : null));
  /** Out of the game (3 missed turns or left) but still allowed to watch it to the end. */
  const amOut = computed(() => Boolean(myPlayer.value && !myPlayer.value.active && myPlayer.value.finishedRank === null));
  const spectating = computed(() => Boolean(myPlayer.value && game.value?.phase !== 'finished' && (amOut.value || myPlayer.value.finishedRank !== null)));
  /** A match is in progress for this player (playing or watching) and not over. */
  const inGame = computed(() => Boolean(snapshot.value && (status.value === 'waiting' || status.value === 'active') && game.value?.phase !== 'finished' && !result.value && !cancelled.value));
  const myTurn = computed(() => game.value !== null && mySeat.value !== null && game.value.currentSeat === mySeat.value && game.value.phase !== 'finished' && snapshot.value?.status !== 'waiting');
  const canRoll = computed(() => myTurn.value && game.value?.phase === 'awaiting_roll' && !pending.value);
  const movable = computed(() => {
    if (!myTurn.value || !game.value || game.value.phase !== 'awaiting_move' || pending.value) return [];
    const st = { ...game.value, consecutiveSixes: 0, players: game.value.players.map((p) => ({ ...p, hasCaptured: false })) } as unknown as GameState;
    return [...new Set(getLegalMoves(st, mySeat.value!).map((m) => m.tokenIndex))];
  });
  /** Movable tokens collapsed by board position: tokens sharing a cell are interchangeable. */
  const distinctMoves = computed(() => {
    if (!game.value || mySeat.value === null) return [];
    const tokens = game.value.players[mySeat.value].tokens;
    const seen = new Map<number, number>();
    for (const i of movable.value) if (!seen.has(tokens[i])) seen.set(tokens[i], i);
    return [...seen.values()];
  });

  function reset() {
    snapshot.value = null;
    game.value = null;
    deadline.value = null;
    result.value = null;
    cancelled.value = null;
    chat.value = [];
    connected.value = {};
    missed.value = {};
  }

  function adopt(s: MatchSnapshot) {
    snapshot.value = s;
    game.value = s.game;
    deadline.value = s.turnDeadline;
    connected.value = Object.fromEntries(s.seats.map((x) => [x.seat, x.connected]));
    missed.value = Object.fromEntries(s.seats.map((x) => [x.seat, x.missedTurns]));
  }

  /** Picks up a live match on app start (e.g. after a reload) so the rejoin bubble can show it. */
  async function loadActive() {
    if (snapshot.value) return snapshot.value;
    const r = await api('/matches/active').catch(() => null);
    if (!r?.match?.matchId) return null;
    return join(r.match.matchId).catch(() => null);
  }

  async function join(id: string) {
    if (snapshot.value?.matchId !== id) reset();
    const s = await send<MatchSnapshot>('match:join', { matchId: id });
    if (!s) throw new ApiError('NOT_FOUND', 'Match not found', 404);
    adopt(s);
    resyncListeners.forEach((fn) => fn(s.game));
    return s;
  }

  async function resync() {
    if (!matchId.value) return;
    const s = await send<MatchSnapshot>('match:reconnect', { matchId: matchId.value, lastVersion: game.value?.version ?? 0 });
    if (s) {
      adopt(s);
      resyncListeners.forEach((fn) => fn(s.game));
    }
  }

  async function act(event: 'dice:roll' | 'token:move', extra: Record<string, unknown> = {}) {
    if (!matchId.value || !game.value || pending.value) return;
    pending.value = true;
    try {
      await send(event, { matchId: matchId.value, stateVersion: game.value.version, ...extra });
    } catch (e) {
      const err = e as ApiError;
      if (err.code === 'STALE_STATE') await resync();
      else if (err.code !== 'NOT_YOUR_TURN') app.toast(err.message, 'error');
    } finally {
      pending.value = false;
    }
  }

  const roll = () => act('dice:roll');
  const move = (tokenIndex: number) => act('token:move', { tokenIndex });
  const ready = () => matchId.value && send('match:ready', { matchId: matchId.value }).catch(() => undefined);
  /** Leave the match for good: forfeits if still playing, or stops watching if already out. */
  async function leave() {
    const id = matchId.value;
    if (!id) return;
    try {
      await send('match:leave', { matchId: id });
    } finally {
      if (matchId.value === id) reset();
    }
  }
  const sendChat = (presetId: string) => matchId.value && send('chat:send', { matchId: matchId.value, presetId }).catch((e: ApiError) => app.toast(e.message, 'error'));

  const isCurrent = (env: { matchId?: string }) => env?.matchId && env.matchId === matchId.value;

  onServer<GameEventsPayload>('game:events', (d, env) => {
    if (!isCurrent(env)) return;
    // Out-of-order protection: ignore anything older than what we already have.
    if (game.value && d.game.version < game.value.version) return;
    game.value = d.game;
    deadline.value = d.turnDeadline;
    listeners.forEach((fn) => fn(d.events, d.game));
  });
  onServer<MatchSnapshot>('match:started', (s, env) => {
    if (!isCurrent(env) || !snapshot.value) return;
    snapshot.value = { ...snapshot.value, status: 'active' };
    deadline.value = s.turnDeadline;
  });
  onServer<{ seat: number }>('player:disconnected', (d, env) => isCurrent(env) && (connected.value = { ...connected.value, [d.seat]: false }));
  onServer<{ seat: number }>('player:reconnected', (d, env) => isCurrent(env) && (connected.value = { ...connected.value, [d.seat]: true }));
  onServer<{ seat: number; missedTurns: number; maxMissedTurns: number }>('player:timeout', (d, env) => {
    if (!isCurrent(env)) return;
    missed.value = { ...missed.value, [d.seat]: d.missedTurns };
    if (d.seat !== mySeat.value) return;
    if (d.missedTurns >= d.maxMissedTurns) app.toast(`${d.maxMissedTurns} turns missed — you're out. You can keep watching.`, 'error', 5000);
    else app.toast(`You missed your turn · ${d.maxMissedTurns - d.missedTurns} ${d.maxMissedTurns - d.missedTurns === 1 ? 'life' : 'lives'} left`, 'error', 3500);
  });
  onServer<MatchCompletedPayload>('match:completed', (d, env) => {
    if (!isCurrent(env)) return;
    result.value = d;
    if (!viewing.value) {
      // Finished while the player was elsewhere: the bubble disappears and a toast gives the result.
      const rank = mySeat.value === null ? 0 : d.rankings.indexOf(mySeat.value) + 1;
      const reward = d.rewards.find((r) => r.seat === mySeat.value)?.amount ?? 0;
      if (rank === 1) app.toast(`You won your match!${reward ? ` +${reward.toLocaleString('en-IN')}` : ''}`, 'reward', 5000);
      else if (rank > 0) app.toast(`Your match is over · you finished #${rank}`, 'info', 4500);
      reset();
    }
  });
  onServer<{ reason: string }>('match:cancelled', (d, env) => {
    if (!isCurrent(env)) return;
    cancelled.value = d.reason;
    if (!viewing.value) {
      app.toast('Your match was cancelled · entry returned', 'info', 4500);
      reset();
    }
  });
  onServer<{ seat: number; text: string }>('chat:message', (d, env) => {
    if (!isCurrent(env)) return;
    chat.value = [...chat.value.slice(-5), { ...d, at: Date.now() }];
  });
  onReconnect(() => void resync());

  return {
    snapshot, game, deadline, result, cancelled, pending, chat, connected, missed, viewing,
    matchId, mySeat, status, maxMissed, amOut, spectating, inGame, myTurn, canRoll, movable, distinctMoves,
    join, loadActive, resync, roll, move, ready, leave, sendChat, reset,
    onEvents: (fn: Listener) => (listeners.add(fn), () => listeners.delete(fn)),
    onResync: (fn: (g: PublicGameState) => void) => (resyncListeners.add(fn), () => resyncListeners.delete(fn)),
  };
});
