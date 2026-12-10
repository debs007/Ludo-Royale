<script setup lang="ts">
import { computed } from 'vue';
import type { MatchCompletedPayload, MatchSnapshot, PublicGameState } from '@ludo/engine';
import Avatar from '@/components/ui/Avatar.vue';
import Confetti from '@/components/ui/Confetti.vue';
import Icon from '@/components/ui/Icon.vue';
import { LUDO_COLORS } from '@/game/palette';

const props = defineProps<{ result: MatchCompletedPayload; snapshot: MatchSnapshot; game: PublicGameState; canPlayAgain: boolean }>();
defineEmits<{ again: []; home: [] }>();

const winner = computed(() => props.snapshot.seats[props.result.winnerSeat]);
const myRank = computed(() => (props.snapshot.mySeat === null ? null : props.result.rankings.indexOf(props.snapshot.mySeat) + 1));
const myReward = computed(() => props.result.rewards.find((r) => r.seat === props.snapshot.mySeat)?.amount ?? 0);
const iWon = computed(() => myRank.value === 1);
const myTokensHome = computed(() => (props.snapshot.mySeat === null ? 0 : props.game.players[props.snapshot.mySeat].tokens.filter((t) => t === 56).length));
const reasonText: Record<string, string> = { finished: '', abandoned: 'Opponent abandoned the match', forfeit: 'A player left the match', duration_limit: 'Time limit reached — ranked by progress' };
</script>

<template>
  <div class="fixed inset-0 z-50 grid place-items-center bg-forest/50 p-5 backdrop-blur-md">
    <Confetti v-if="iWon" />
    <div class="glass liquid relative w-full max-w-sm animate-pop overflow-visible p-6 text-center" :class="iWon && 'shadow-[0_0_60px_rgba(255,230,0,0.8)]'">
      <div class="absolute -top-10 left-1/2 -translate-x-1/2">
        <div class="relative">
          <Icon name="crown" :size="40" class="absolute -top-8 left-1/2 -translate-x-1/2 text-gold drop-shadow-[0_0_10px_rgba(255,213,0,0.9)]" />
          <Avatar :src="winner.avatarUrl" :size="88" :ring="LUDO_COLORS[winner.color]" glow />
        </div>
      </div>
      <p class="mt-12 font-display text-sm font-extrabold uppercase tracking-widest text-forest/60">Winner</p>
      <h2 class="title-outline text-3xl">{{ snapshot.mySeat === winner.seat ? 'You won!' : winner.displayName }}</h2>
      <p v-if="reasonText[result.reason]" class="mt-1 text-sm font-bold text-forest/60">{{ reasonText[result.reason] }}</p>

      <div v-if="myReward > 0" class="mx-auto mt-4 inline-flex items-center gap-2 rounded-2xl bg-gradient-to-b from-lemon to-gold px-5 py-2 font-display text-2xl font-extrabold text-forest shadow-glow">
        <Icon name="coin" :size="26" /> +{{ myReward.toLocaleString('en-IN') }}
      </div>

      <div class="mt-5 grid grid-cols-3 gap-2 text-center">
        <div class="rounded-2xl bg-white/60 p-2"><p class="font-display text-2xl font-extrabold">#{{ myRank ?? '-' }}</p><p class="text-[11px] font-bold text-forest/60">Your place</p></div>
        <div class="rounded-2xl bg-white/60 p-2"><p class="font-display text-2xl font-extrabold">{{ myTokensHome }}/4</p><p class="text-[11px] font-bold text-forest/60">Tokens home</p></div>
        <div class="rounded-2xl bg-white/60 p-2"><p class="font-display text-2xl font-extrabold">{{ game.turn }}</p><p class="text-[11px] font-bold text-forest/60">Turns</p></div>
      </div>

      <ol class="mt-4 space-y-1.5 text-left">
        <li v-for="(seat, i) in result.rankings" :key="seat" class="flex items-center gap-2 rounded-xl bg-white/50 px-3 py-1.5 text-sm font-bold">
          <span class="w-5 font-display">{{ i + 1 }}</span>
          <span class="h-3 w-3 rounded-full" :style="{ background: LUDO_COLORS[snapshot.seats[seat].color] }" />
          <span class="flex-1 truncate">{{ seat === snapshot.mySeat ? 'You' : snapshot.seats[seat].displayName }}</span>
          <span v-if="result.rewards.find((r) => r.seat === seat)?.amount" class="text-emerald">+{{ result.rewards.find((r) => r.seat === seat)!.amount }}</span>
        </li>
      </ol>

      <div class="mt-5 grid gap-2" :class="canPlayAgain ? 'grid-cols-2' : 'grid-cols-1'">
        <button v-if="canPlayAgain" class="btn-jelly" @click="$emit('again')"><Icon name="play" /> Play again</button>
        <button class="btn-green" @click="$emit('home')"><Icon name="home" /> Home</button>
      </div>
    </div>
  </div>
</template>
