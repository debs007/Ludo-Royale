<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import ConfirmModal from '@/components/ConfirmModal.vue';
import { api, dt, fmt } from '@/api';
import { useSession } from '@/stores/session';

const route = useRoute();
const s = useSession();
const id = Number(route.params.id);
const t = ref<any>(null);
const prizes = ref<any[]>([]);
const participants = ref<any[]>([]);
const bracket = ref<any>(null);
const tab = ref<'bracket' | 'participants'>('bracket');
const action = ref<'cancel' | 'close' | null>(null);
const busy = ref(false);

async function load() {
  const r = await api(`/tournaments/${id}`);
  t.value = r.tournament;
  prizes.value = r.prizes;
  [participants.value, bracket.value] = await Promise.all([api(`/tournaments/${id}/participants`).then((x) => x.items), api(`/tournaments/${id}/bracket`)]);
}
onMounted(load);

async function run(p: { reason: string }) {
  busy.value = true;
  try {
    if (action.value === 'cancel') {
      const r = await api(`/tournaments/${id}/cancel`, { body: { confirm: true, reason: p.reason }, idempotent: true });
      s.toast(`Cancelled · ${r.refunded} refund(s) issued`);
    } else {
      const r = await api(`/tournaments/${id}/close-registration`, { body: { confirm: true, reason: p.reason } });
      s.toast(`Registration closed (${r.action})`);
    }
    action.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
const mColor: Record<string, string> = { pending: 'bg-forest/5', ready: 'bg-lemon/40', in_progress: 'bg-lemon', completed: 'bg-emerald/15', walkover: 'bg-forest/10', cancelled: 'bg-red-100' };
</script>

<template>
  <div v-if="t">
    <router-link to="/tournaments" class="text-sm font-bold text-emerald">← Tournaments</router-link>
    <div class="mt-1 flex flex-wrap items-center gap-2">
      <h1 class="h1 flex-1">{{ t.name }} <span class="badge bg-lemon/60 align-middle text-sm capitalize">{{ t.status.replace('_', ' ') }}</span></h1>
      <template v-if="s.can('tournaments.manage')">
        <router-link v-if="['draft', 'scheduled', 'registration_open'].includes(t.status)" :to="`/tournaments/${id}/edit`" class="btn-ghost">Edit</router-link>
        <button v-if="['scheduled', 'registration_open'].includes(t.status)" class="btn-ghost" @click="action = 'close'">Close registration now</button>
        <button v-if="!['completed', 'cancelled'].includes(t.status)" class="btn-danger" @click="action = 'cancel'">Cancel & refund</button>
      </template>
    </div>
    <div class="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-6">
      <div v-for="[l, v] in [['Entry', fmt(t.entry_fee)], ['Prize pool', fmt(t.prize_pool)], ['Participants', `${t.participant_count} / ${t.max_participants}`], ['Bracket', t.bracket_size ?? '—'], ['Round', `${t.current_round ?? '—'} / ${t.total_rounds ?? '—'}`], ['Starts', dt(t.starts_at)]]" :key="l" class="card p-3"><p class="text-xs font-extrabold uppercase text-forest/60">{{ l }}</p><p class="font-bold">{{ v }}</p></div>
    </div>
    <div class="mt-3 flex flex-wrap gap-2 text-sm font-bold">
      <span v-for="p in prizes" :key="p.place" class="badge bg-white px-3 py-1 shadow-card">#{{ p.place }}: {{ fmt(p.amount) }} {{ p.awarded_participant_id ? `→ participant ${p.awarded_participant_id}${p.awarded_user_id ? '' : ' (bot, unpaid)'}` : '' }}</span>
      <span v-if="t.cancel_reason" class="badge bg-red-100 px-3 py-1 text-red-700">Cancelled: {{ t.cancel_reason }}</span>
    </div>
    <div class="mt-5 flex gap-2">
      <button v-for="[k, l] in [['bracket', 'Bracket'], ['participants', `Participants (${participants.length})`]]" :key="k" class="btn" :class="tab === k ? 'bg-forest text-lemon' : 'btn-ghost'" @click="tab = k as typeof tab">{{ l }}</button>
    </div>
    <div v-if="tab === 'bracket'" class="mt-3 overflow-x-auto pb-4">
      <p v-if="!bracket?.rounds?.length" class="card p-6 text-center font-bold text-forest/60">Bracket is generated when registration closes.</p>
      <div v-else class="flex gap-4">
        <div v-for="r in bracket.rounds" :key="r.round_number" class="w-60 shrink-0">
          <p class="font-display font-extrabold">{{ r.name }}</p>
          <p class="mb-2 text-xs font-bold text-forest/50">{{ dt(r.scheduled_at) }} · {{ r.status }}</p>
          <div class="space-y-2">
            <div v-for="m in r.matches" :key="m.id" class="card p-2 text-sm" :class="mColor[m.status]">
              <div class="flex justify-between text-[11px] font-extrabold text-forest/60"><span>{{ m.key }}{{ m.isThirdPlace ? ' · 3rd place' : '' }}</span><span>{{ m.status }}</span></div>
              <div v-for="(side, i) in [m.a, m.b]" :key="i" class="flex items-center gap-1.5 py-0.5" :class="side && m.winnerId === side.id && 'font-extrabold text-emerald'">
                <template v-if="side">{{ side.isBot ? '🤖' : '👤' }} <span class="truncate">{{ side.name }}</span></template>
                <span v-else class="text-forest/40">{{ m.status === 'walkover' ? 'bye' : 'TBD' }}</span>
              </div>
              <router-link v-if="m.matchId" :to="`/matches/${m.matchId}`" class="text-[11px] font-bold text-emerald underline">view game</router-link>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div v-else class="card mt-3 overflow-x-auto">
      <table class="table"><thead><tr><th>Seed</th><th>Player</th><th>Type</th><th>Status</th><th>Place</th><th>Out in round</th><th>Registered</th></tr></thead>
        <tbody><tr v-for="p in participants" :key="p.id"><td>{{ p.seed ?? '—' }}</td><td>{{ p.name }} <span class="text-forest/40">{{ p.user_code }}</span></td><td>{{ p.is_bot ? 'Bot' : 'Human' }}</td><td>{{ p.status }}</td><td>{{ p.final_place ?? '—' }}</td><td>{{ p.eliminated_round ?? '—' }}</td><td>{{ dt(p.registered_at) }}</td></tr></tbody>
      </table>
    </div>
    <ConfirmModal
      :open="Boolean(action)"
      :title="action === 'cancel' ? 'Cancel tournament' : 'Close registration'"
      :message="action === 'cancel' ? 'Live tournament games stop, and every human participant gets their entry fee refunded.' : 'Registration closes now: bots fill seats (if enabled) and the bracket is generated.'"
      :confirm-word="action === 'cancel' ? 'CANCEL' : undefined"
      :danger="action === 'cancel'"
      :busy="busy"
      @close="action = null"
      @confirm="run"
    />
  </div>
</template>
