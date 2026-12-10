<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import PageShell from '@/components/PageShell.vue';
import Avatar from '@/components/ui/Avatar.vue';
import BannerSlider from '@/components/ui/BannerSlider.vue';
import Countdown from '@/components/ui/Countdown.vue';
import Icon from '@/components/ui/Icon.vue';
import PointsPill from '@/components/ui/PointsPill.vue';
import { api, assetUrl, type ApiError } from '@/api/http';
import { useApp } from '@/stores/app';

const router = useRouter();
const app = useApp();
const home = ref<any>(null);
const claiming = ref(false);
const sliders = computed(() => (home.value?.banners ?? []).filter((b: any) => b.placement === 'home_slider'));

async function load() {
  const h = await api('/home');
  home.value = h;
  app.setWallet(h.me.wallet);
  app.unread = h.unreadNotifications;
}
onMounted(() => load().catch((e: ApiError) => app.toast(e.message, 'error')));

async function claim() {
  claiming.value = true;
  try {
    const r = await api('/rewards/daily/claim', { method: 'POST', body: {}, idempotent: true });
    app.toast(`Daily reward +${r.amount} · Day ${r.streak}`, 'reward');
    await load();
  } catch (e) {
    app.toast((e as ApiError).message, 'error');
  } finally {
    claiming.value = false;
  }
}
const fmt = (n: number) => Number(n).toLocaleString('en-IN');
</script>

<template>
  <PageShell>
    <template v-if="home">
      <!-- profile bar -->
      <div class="glass liquid flex items-center gap-3 p-3">
        <button class="flex flex-1 items-center gap-3 text-left" @click="router.push('/profile')">
          <Avatar :src="home.me.avatarUrl" :size="52" ring="#FFD500" />
          <div class="min-w-0">
            <p class="truncate font-display text-lg font-extrabold leading-tight">{{ home.me.displayName }}</p>
            <p class="text-xs font-bold text-forest/60">ID {{ home.me.userCode }}</p>
          </div>
        </button>
        <PointsPill :value="app.wallet.available" />
        <button class="relative grid h-11 w-11 place-items-center rounded-2xl bg-white/80 shadow-glass active:scale-90" aria-label="Notifications" @click="router.push('/notifications')">
          <Icon name="bell" />
          <span v-if="app.unread" class="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-ludo-red px-1 text-[10px] font-extrabold text-white">{{ app.unread > 9 ? '9+' : app.unread }}</span>
        </button>
      </div>

      <div class="mt-4"><BannerSlider :banners="sliders" /></div>

      <!-- modes -->
      <div class="mt-4 grid grid-cols-2 gap-3">
        <button class="glass liquid col-span-2 flex items-center gap-4 overflow-hidden p-4 text-left active:scale-[.98]" @click="router.push({ path: '/play', query: { tab: 'classic' } })">
          <div class="grid h-20 w-20 shrink-0 place-items-center rounded-3xl bg-gradient-to-br from-emerald to-forest text-lemon shadow-glow-green"><Icon name="dice" :size="44" /></div>
          <div class="flex-1">
            <p class="font-display text-2xl font-extrabold leading-tight">Classic Match</p>
            <p class="text-sm font-semibold text-forest/70">2 or 4 players · real opponents</p>
          </div>
          <Icon name="play" :size="28" class="text-emerald" />
        </button>
        <button class="glass liquid flex flex-col gap-2 p-4 text-left active:scale-[.97]" @click="router.push({ path: '/play', query: { tab: 'practice' } })">
          <div class="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-lemon to-mustard text-forest shadow-glow"><Icon name="target" :size="28" /></div>
          <p class="font-display text-lg font-extrabold leading-tight">Practice Match</p>
          <p class="text-xs font-semibold text-forest/70">Free · any time</p>
        </button>
        <button class="glass liquid flex flex-col gap-2 p-4 text-left active:scale-[.97]" @click="router.push('/tournaments')">
          <div class="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-forest to-emerald text-lemon shadow-glow-green"><Icon name="trophy" :size="28" /></div>
          <p class="font-display text-lg font-extrabold leading-tight">Tournament</p>
          <p class="text-xs font-semibold text-forest/70">1v1 knockouts</p>
        </button>
      </div>

      <!-- daily reward -->
      <div class="glass-dark liquid mt-4 flex items-center gap-3 p-4 text-white">
        <div class="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-gradient-to-b from-lemon to-gold text-forest" :class="!home.dailyReward.claimedToday && 'animate-glowpulse'"><Icon name="gift" :size="30" /></div>
        <div class="flex-1">
          <p class="font-display text-lg font-extrabold">Daily reward</p>
          <div class="mt-1 flex gap-1">
            <span v-for="(r, i) in home.dailyReward.schedule" :key="i" class="h-1.5 flex-1 rounded-full" :class="i < home.dailyReward.streak ? 'bg-lemon' : 'bg-white/20'" />
          </div>
          <p class="mt-1 text-xs font-bold text-white/70">{{ home.dailyReward.claimedToday ? `Day ${home.dailyReward.streak} claimed · come back tomorrow` : `Day ${home.dailyReward.streak + 1}: +${home.dailyReward.nextAmount} points` }}</p>
        </div>
        <button class="btn-jelly px-4 py-2 text-base" :disabled="home.dailyReward.claimedToday || claiming" @click="claim">{{ home.dailyReward.claimedToday ? 'Done' : 'Claim' }}</button>
      </div>

      <!-- tournaments -->
      <div v-if="home.featuredTournaments.length" class="mt-5">
        <div class="mb-2 flex items-center justify-between">
          <h2 class="font-display text-xl font-extrabold">Tournaments</h2>
          <button class="text-sm font-bold text-emerald" @click="router.push('/tournaments')">See all</button>
        </div>
        <div class="no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-2">
          <button v-for="t in home.featuredTournaments" :key="t.id" class="glass w-64 shrink-0 overflow-hidden text-left active:scale-[.98]" @click="router.push(`/tournaments/${t.id}`)">
            <div class="relative h-24"><img :src="assetUrl(t.banner_url)" class="h-full w-full object-cover" alt="" /><span class="chip absolute left-2 top-2 bg-forest text-lemon">{{ t.status.replace('_', ' ') }}</span></div>
            <div class="p-3">
              <p class="truncate font-display font-extrabold">{{ t.name }}</p>
              <div class="mt-1 flex items-center justify-between text-xs font-bold text-forest/70">
                <span class="flex items-center gap-1"><Icon name="trophy" :size="14" /> {{ fmt(t.prize_pool) }}</span>
                <span class="flex items-center gap-1"><Icon name="clock" :size="14" /><Countdown :to="t.starts_at" compact /></span>
              </div>
            </div>
          </button>
        </div>
      </div>

      <!-- announcements -->
      <div v-for="a in home.announcements" :key="a.id" class="glass mt-3 flex gap-3 p-3">
        <Icon name="info" class="mt-0.5 shrink-0 text-emerald" />
        <div><p class="font-display font-extrabold">{{ a.title }}</p><p class="text-sm font-semibold text-forest/70">{{ a.body }}</p></div>
      </div>

      <!-- recent matches -->
      <div class="mt-5">
        <div class="mb-2 flex items-center justify-between">
          <h2 class="font-display text-xl font-extrabold">Recent matches</h2>
          <button class="text-sm font-bold text-emerald" @click="router.push('/leaderboard')">Leaderboard</button>
        </div>
        <p v-if="!home.recentMatches.length" class="glass p-4 text-center text-sm font-bold text-forest/60">No matches yet — roll your first dice!</p>
        <div v-for="m in home.recentMatches" :key="m.id" class="glass mb-2 flex items-center gap-3 p-3">
          <div class="grid h-10 w-10 place-items-center rounded-xl font-display text-lg font-extrabold" :class="m.final_rank === 1 ? 'bg-lemon text-forest' : 'bg-forest/10 text-forest/60'">#{{ m.final_rank }}</div>
          <div class="flex-1"><p class="font-bold">{{ m.category_name ?? (m.mode === 'practice' ? 'Practice match' : 'Tournament match') }}</p><p class="text-xs font-semibold text-forest/60">{{ m.player_count }} players · {{ new Date(m.ended_at).toLocaleString() }}</p></div>
          <span v-if="m.reward" class="font-display font-extrabold text-emerald">+{{ fmt(m.reward) }}</span>
        </div>
      </div>
    </template>
    <div v-else class="mt-24 grid place-items-center"><div class="h-12 w-12 animate-spin rounded-full border-4 border-forest/20 border-t-forest" /></div>
  </PageShell>
</template>
