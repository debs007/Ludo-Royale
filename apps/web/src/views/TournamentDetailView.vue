<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageShell from '@/components/PageShell.vue';
import Avatar from '@/components/ui/Avatar.vue';
import Countdown from '@/components/ui/Countdown.vue';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import { api, assetUrl, type ApiError } from '@/api/http';
import { onServer } from '@/api/socket';
import { useApp } from '@/stores/app';

const route = useRoute();
const router = useRouter();
const app = useApp();
const id = Number(route.params.id);
const t = ref<any>(null);
const bracket = ref<any>(null);
const participants = ref<any[]>([]);
const tab = ref<'info' | 'bracket' | 'players'>('info');
const confirm = ref<'register' | 'withdraw' | null>(null);
const busy = ref(false);
const offs: (() => void)[] = [];

async function load() {
  t.value = await api(`/tournaments/${id}`);
  if (['registration_closed', 'in_progress', 'completed'].includes(t.value.status)) bracket.value = await api(`/tournaments/${id}/bracket`);
}
onMounted(async () => {
  await load().catch((e: ApiError) => app.toast(e.message, 'error'));
  offs.push(onServer('match:created', (d: any) => d.mode === 'tournament' && router.push(`/game/${d.matchId}`)));
});
onBeforeUnmount(() => offs.forEach((f) => f()));

async function openTab(k: typeof tab.value) {
  tab.value = k;
  if (k === 'players' && !participants.value.length) participants.value = (await api(`/tournaments/${id}/participants`)).items;
  if (k === 'bracket' && !bracket.value) bracket.value = await api(`/tournaments/${id}/bracket`).catch(() => null);
}

async function act() {
  busy.value = true;
  try {
    await api(`/tournaments/${id}/${confirm.value}`, { method: 'POST', body: {}, idempotent: true });
    app.toast(confirm.value === 'register' ? "You're registered! 🎉" : 'Withdrawn · entry refunded', 'success');
    await load();
  } catch (e) {
    app.toast((e as ApiError).message, 'error');
  } finally {
    busy.value = false;
    confirm.value = null;
  }
}
const fmt = (n: number) => Number(n).toLocaleString('en-IN');
const placeIcon = ['🥇', '🥈', '🥉'];
const canRegister = computed(() => t.value?.status === 'registration_open' && !t.value.registered && t.value.participantCount < t.value.maxParticipants);
</script>

<template>
  <PageShell back :title="t?.name ?? 'Tournament'">
    <template v-if="t">
      <div class="glass liquid overflow-hidden">
        <div class="relative h-40">
          <img :src="assetUrl(t.bannerUrl)" class="h-full w-full object-cover" alt="" />
          <div class="absolute inset-0 bg-gradient-to-t from-forest/90 to-transparent" />
          <div class="absolute bottom-3 left-3 right-3 flex items-end justify-between">
            <div><p class="text-xs font-bold text-white/80">Prize pool</p><p class="title-outline text-3xl">{{ fmt(t.prizePool) }}</p></div>
            <div v-if="t.status !== 'completed'" class="text-right"><p class="mb-1 text-xs font-bold text-white/80">{{ t.status === 'registration_open' ? 'Starts in' : 'Starts' }}</p><Countdown :to="t.startsAt" /></div>
          </div>
        </div>
        <div class="p-4">
          <div v-if="t.me" class="mb-3 flex items-center gap-2 rounded-2xl bg-emerald/10 p-3 text-sm font-bold text-emerald">
            <Icon name="check" /> {{ t.me.status === 'eliminated' ? `Eliminated in round ${t.me.eliminated_round}` : t.me.final_place ? `You finished #${t.me.final_place}` : t.me.status === 'refunded' ? 'Entry refunded' : "You're in this tournament" }}
          </div>
          <button v-if="t.nextMatch?.match_id && t.nextMatch.status === 'in_progress'" class="btn-jelly mb-3 w-full animate-glowpulse" @click="router.push(`/game/${t.nextMatch.match_id}`)"><Icon name="play" /> Join your match now</button>
          <button v-if="canRegister" class="btn-jelly w-full" @click="confirm = 'register'">Register · {{ t.entryFee ? `${fmt(t.entryFee)} points` : 'Free' }}</button>
          <button v-else-if="t.registered && t.status === 'registration_open'" class="btn-ghost w-full" @click="confirm = 'withdraw'">Withdraw</button>
          <p v-else-if="t.status === 'registration_open'" class="text-center text-sm font-bold text-forest/60">Tournament is full</p>
        </div>
      </div>

      <div class="glass mt-4 grid grid-cols-3 p-1">
        <button v-for="[k, l] in [['info', 'Details'], ['bracket', 'Bracket'], ['players', 'Players']]" :key="k" class="rounded-2xl py-2 font-display font-extrabold" :class="tab === k ? 'bg-forest text-lemon' : 'text-forest/60'" @click="openTab(k as typeof tab)">{{ l }}</button>
      </div>

      <div v-if="tab === 'info'" class="mt-4 space-y-3">
        <div class="glass p-4">
          <h3 class="font-display text-lg font-extrabold">Prizes</h3>
          <div v-for="p in t.prizes" :key="p.place" class="mt-2 flex items-center justify-between rounded-2xl bg-white/60 px-3 py-2 font-bold">
            <span>{{ placeIcon[p.place - 1] }} {{ ['1st', '2nd', '3rd'][p.place - 1] }} place</span><span class="font-display text-emerald">{{ fmt(p.amount) }}</span>
          </div>
        </div>
        <div v-if="t.winners?.length" class="glass p-4">
          <h3 class="font-display text-lg font-extrabold">Winners</h3>
          <div v-for="w in t.winners" :key="w.place" class="mt-2 flex items-center gap-3"><span class="text-xl">{{ placeIcon[w.place - 1] }}</span><Avatar :src="w.avatar_url" :size="36" /><span class="font-bold">{{ w.name }}</span></div>
        </div>
        <div class="glass grid grid-cols-2 gap-3 p-4 text-sm font-bold">
          <div><p class="text-forest/60">Format</p><p>1v1 knockout</p></div>
          <div><p class="text-forest/60">Players</p><p>{{ t.participantCount }} / {{ t.maxParticipants }}</p></div>
          <div><p class="text-forest/60">Check-in</p><p>{{ t.checkInSeconds }}s to join each match</p></div>
          <div><p class="text-forest/60">Rounds every</p><p>{{ t.roundIntervalMinutes }} min</p></div>
        </div>
        <div v-if="t.description || t.rulesText" class="glass whitespace-pre-line p-4 text-sm font-semibold text-forest/80">{{ t.description }}<br v-if="t.description && t.rulesText" /><br v-if="t.description && t.rulesText" />{{ t.rulesText }}</div>
      </div>

      <div v-else-if="tab === 'bracket'" class="mt-4">
        <p v-if="!bracket?.rounds?.length" class="glass p-6 text-center font-bold text-forest/60">The bracket is drawn when registration closes.</p>
        <div v-else class="no-scrollbar -mx-4 flex gap-4 overflow-x-auto px-4 pb-4">
          <div v-for="r in bracket.rounds" :key="r.round_number" class="w-56 shrink-0">
            <p class="mb-2 font-display font-extrabold">{{ r.name }}</p>
            <div class="space-y-2">
              <div v-for="m in r.matches" :key="m.id" class="glass p-2 text-sm" :class="m.status === 'in_progress' && 'ring-2 ring-lemon'">
                <p v-if="m.isThirdPlace" class="mb-1 text-[11px] font-extrabold text-mustard">3rd place</p>
                <div v-for="side in [m.a, m.b]" :key="side?.id ?? Math.random()" class="flex items-center gap-2 rounded-xl px-1.5 py-1" :class="side && m.winnerId === side.id ? 'bg-emerald/15 font-extrabold' : 'font-semibold'">
                  <template v-if="side"><Avatar :src="side.avatarUrl" :size="22" /><span class="truncate">{{ side.name }}</span><Icon v-if="m.winnerId === side.id" name="check" :size="14" class="ml-auto text-emerald" /></template>
                  <span v-else class="text-forest/40">{{ m.status === 'walkover' ? 'Bye' : 'TBD' }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-else class="mt-4 space-y-2">
        <div v-for="p in participants" :key="p.id" class="glass flex items-center gap-3 p-2.5">
          <Avatar :src="p.avatar_url" :size="38" />
          <div class="flex-1"><p class="font-bold">{{ p.name }}</p><p class="text-xs font-semibold capitalize text-forest/60">{{ p.status }}</p></div>
          <span v-if="p.final_place" class="font-display font-extrabold">#{{ p.final_place }}</span>
        </div>
      </div>
    </template>

    <Modal :open="Boolean(confirm)" :title="confirm === 'register' ? 'Join tournament?' : 'Withdraw?'" @close="confirm = null">
      <p v-if="confirm === 'register'" class="font-semibold text-forest/80"><b>{{ fmt(t?.entryFee ?? 0) }} points</b> will be deducted now. You can withdraw for a full refund until registration closes.</p>
      <p v-else class="font-semibold text-forest/80">Your entry fee is refunded. You can't re-register for this tournament afterwards.</p>
      <button class="btn-jelly mt-4 w-full" :disabled="busy" @click="act">{{ busy ? 'Please wait…' : 'Confirm' }}</button>
    </Modal>
  </PageShell>
</template>
