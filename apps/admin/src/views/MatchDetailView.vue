<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import ConfirmModal from '@/components/ConfirmModal.vue';
import { api, dt, fmt } from '@/api';
import { useSession } from '@/stores/session';

const route = useRoute();
const s = useSession();
const d = ref<any>(null);
const cancelOpen = ref(false);
const busy = ref(false);
const load = async () => (d.value = await api(`/matches/${route.params.id}`));
onMounted(load);
async function cancel(p: { reason: string }) {
  busy.value = true;
  try {
    const r = await api(`/matches/${route.params.id}/cancel`, { body: { confirm: true, reason: p.reason } });
    s.toast(`Cancelled · refunded ${r.refundedUsers} player(s)`);
    cancelOpen.value = false;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
const summarize = (e: any) => {
  const p = typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload;
  switch (p.type) {
    case 'dice_rolled': return `rolled ${p.value}`;
    case 'token_moved': return `token ${p.tokenIndex}: ${p.from} → ${p.to}`;
    case 'token_captured': return `captured seat ${p.seat} token ${p.tokenIndex}`;
    case 'turn_changed': return `turn → seat ${p.seat} (${p.reason})`;
    case 'extra_turn': return `extra turn (${p.reason})`;
    case 'game_over': return `game over · winner seat ${p.winnerSeat}`;
    case 'player_forfeited': return `seat ${p.seat} forfeited (${p.reason})`;
    default: return p.type;
  }
};
</script>

<template>
  <div v-if="d">
    <router-link to="/matches" class="text-sm font-bold text-emerald">← Matches</router-link>
    <div class="mt-1 flex flex-wrap items-center gap-3">
      <h1 class="h1 flex-1">Match <span class="font-mono text-lg">{{ d.match.id }}</span></h1>
      <button v-if="s.can('matches.manage') && d.match.settlement_status === 'pending'" class="btn-danger" @click="cancelOpen = true">Cancel & refund</button>
    </div>
    <div class="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-6">
      <div v-for="[l, v] in [['Mode', d.match.mode], ['Status', d.match.status], ['Table', d.match.category_name ?? '—'], ['Entry', fmt(d.match.entry_fee)], ['Settlement', d.match.settlement_status], ['End reason', d.match.end_reason ?? '—']]" :key="l" class="card p-3"><p class="text-xs font-extrabold uppercase text-forest/60">{{ l }}</p><p class="font-bold">{{ v }}</p></div>
    </div>
    <div class="card mt-4 overflow-x-auto">
      <table class="table"><thead><tr><th>Seat</th><th>Color</th><th>Player</th><th>Type</th><th>Rank</th><th>Reward</th><th>Captures</th><th>Home</th><th>Missed turns</th><th>Bot takeover</th><th>Status</th></tr></thead>
        <tbody><tr v-for="p in d.players" :key="p.seat"><td>{{ p.seat }}</td><td class="capitalize">{{ p.color }}</td>
          <td><router-link v-if="p.user_id" :to="`/users/${p.user_id}`" class="text-emerald underline">{{ p.display_name }}</router-link><span v-else>{{ p.display_name }}</span></td>
          <td>{{ p.is_bot ? 'Bot' : 'Human' }}</td><td>{{ p.final_rank ?? '—' }}</td><td>{{ fmt(p.reward) }}</td><td>{{ p.captures }}</td><td>{{ p.tokens_finished }}</td><td>{{ p.missed_turns }}</td><td>{{ p.bot_takeover ? 'Yes' : 'No' }}</td><td>{{ p.status }}</td></tr></tbody>
      </table>
    </div>
    <div v-if="d.live" class="card mt-4 p-4 text-sm font-semibold">
      <p class="font-display text-lg font-extrabold">Live state · v{{ d.live.stateVersion }}</p>
      <p>Turn: seat {{ d.live.game.currentSeat }} · phase {{ d.live.game.phase }} · dice {{ d.live.game.dice ?? '—' }} · deadline {{ d.live.turnDeadline ? new Date(d.live.turnDeadline).toLocaleTimeString() : '—' }}</p>
      <p v-for="pl in d.live.game.players" :key="pl.seat" class="font-mono text-xs">seat {{ pl.seat }} ({{ pl.color }}): {{ pl.tokens.join(', ') }}</p>
    </div>
    <h2 class="mt-5 font-display text-xl font-extrabold">Event log ({{ d.events.length }})</h2>
    <p class="text-sm font-semibold text-forest/60">Every accepted action with its state version — the audit trail for disputes and anti-cheat review.</p>
    <div class="card mt-2 max-h-[60vh] overflow-auto">
      <table class="table"><thead><tr><th>v</th><th>#</th><th>Actor</th><th>Seat</th><th>Event</th><th>Detail</th><th>Action id</th><th>Time</th></tr></thead>
        <tbody><tr v-for="e in d.events" :key="`${e.state_version}-${e.event_index}`"><td>{{ e.state_version }}</td><td>{{ e.event_index }}</td><td>{{ e.actor }}</td><td>{{ e.seat ?? '—' }}</td><td>{{ e.event_type }}</td><td>{{ summarize(e) }}</td><td class="font-mono text-xs">{{ e.action_id?.slice(0, 8) ?? '—' }}</td><td>{{ dt(e.created_at) }}</td></tr></tbody>
      </table>
    </div>
    <ConfirmModal :open="cancelOpen" title="Cancel match" message="The match ends immediately and every player's entry hold is released back to their wallet." confirm-word="CANCEL" :busy="busy" @close="cancelOpen = false" @confirm="cancel" />
  </div>
</template>
