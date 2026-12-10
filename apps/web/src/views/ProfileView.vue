<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import PageShell from '@/components/PageShell.vue';
import GoogleButton from '@/components/GoogleButton.vue';
import Avatar from '@/components/ui/Avatar.vue';
import Icon from '@/components/ui/Icon.vue';
import Modal from '@/components/ui/Modal.vue';
import PointsPill from '@/components/ui/PointsPill.vue';
import { api, type ApiError } from '@/api/http';
import { useApp } from '@/stores/app';
import { useAuth } from '@/stores/auth';

const auth = useAuth();
const app = useApp();
const router = useRouter();
const me = computed(() => auth.me);
const tab = ref<'matches' | 'tournaments'>('matches');
const matches = ref<any[]>([]);
const tournaments = ref<any[]>([]);
const editing = ref(false);
const picking = ref(false);
const settingsOpen = ref(false);
const form = ref({ displayName: '', bio: '' });
const effects = ref(localStorage.getItem('ludo.effects') ?? 'full');
const linking = ref(false);

onMounted(async () => {
  await auth.fetchMe();
  const [m, t] = await Promise.all([api('/me/matches?limit=30'), api('/me/tournaments')]);
  matches.value = m.items;
  tournaments.value = t.items;
});

function openEdit() {
  form.value = { displayName: me.value.displayName, bio: me.value.bio ?? '' };
  editing.value = true;
}
async function save(patch: Record<string, unknown>) {
  try {
    auth.me = await api('/me/profile', { method: 'PATCH', body: patch });
    app.toast('Profile updated', 'success');
    editing.value = picking.value = false;
  } catch (e) {
    app.toast((e as ApiError).message, 'error');
  }
}
async function upload(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  try {
    auth.me = await api('/me/avatar', { method: 'POST', form: fd });
    picking.value = false;
    app.toast('Avatar updated', 'success');
  } catch (e) {
    app.toast((e as ApiError).message, 'error');
  }
}
function setEffects(v: string) {
  effects.value = v;
  localStorage.setItem('ludo.effects', v);
  app.toast('Saved — applies to your next match', 'success');
}
async function link(credential: string) {
  linking.value = true;
  try {
    await auth.linkGoogle(credential);
    app.toast('Google account linked — your progress is saved', 'success');
  } catch (e) {
    app.toast((e as ApiError).message, 'error');
  } finally {
    linking.value = false;
  }
}
async function logout() {
  await auth.logout();
  router.replace('/auth');
}
const fmt = (n: number) => Number(n).toLocaleString('en-IN');
</script>

<template>
  <PageShell title="Profile">
    <template #right><button class="grid h-10 w-10 place-items-center rounded-2xl bg-white/70 shadow-glass" aria-label="Settings" @click="settingsOpen = true"><Icon name="settings" /></button></template>
    <template v-if="me">
      <div class="glass liquid flex flex-col items-center p-5 text-center">
        <button class="relative" aria-label="Change avatar" @click="picking = true">
          <Avatar :src="me.avatarUrl" :size="96" ring="#FFD500" glow />
          <span class="absolute bottom-0 right-0 grid h-8 w-8 place-items-center rounded-full bg-forest text-lemon ring-2 ring-white"><Icon name="edit" :size="16" /></span>
        </button>
        <h2 class="mt-3 font-display text-2xl font-extrabold">{{ me.displayName }}</h2>
        <p class="text-sm font-bold text-forest/60">@{{ me.username }} · ID {{ me.userCode }}</p>
        <p v-if="me.bio" class="mt-1 text-sm font-semibold text-forest/70">{{ me.bio }}</p>
        <div class="mt-3 flex gap-2">
          <button class="btn-ghost py-1.5 text-sm" @click="openEdit"><Icon name="edit" :size="16" /> Edit</button>
          <button class="btn-ghost py-1.5 text-sm" @click="router.push('/wallet')"><Icon name="wallet" :size="16" /> Wallet</button>
        </div>
        <div class="mt-3"><PointsPill :value="app.wallet.available" /></div>
        <div v-if="me.isGuest" class="mt-4 w-full rounded-2xl bg-lemon/40 p-3">
          <p class="text-sm font-extrabold">You're playing as a guest</p>
          <p class="mb-3 text-xs font-semibold text-forest/70">Link Google to keep your points, stats and wins if you change phones.</p>
          <div :class="linking && 'pointer-events-none opacity-60'"><GoogleButton text="signin_with" @credential="link" /></div>
        </div>
        <p v-else-if="me.googleLinked" class="mt-3 text-xs font-bold text-forest/60">Signed in with Google · {{ me.email }}</p>
      </div>

      <div class="mt-4 grid grid-cols-3 gap-2">
        <div v-for="[label, value] in [['Matches', me.stats.totalMatches], ['Wins', me.stats.wins], ['Losses', me.stats.losses], ['Win rate', `${me.stats.winRate}%`], ['Earned', fmt(me.stats.pointsEarned)], ['Spent', fmt(me.stats.pointsSpent)], ['Tourneys', me.stats.tournamentsPlayed], ['Titles', me.stats.tournamentsWon], ['Captures', me.stats.captures]]" :key="label as string" class="glass p-3 text-center">
          <p class="font-display text-xl font-extrabold">{{ value }}</p>
          <p class="text-[11px] font-bold text-forest/60">{{ label }}</p>
        </div>
      </div>

      <div class="glass mt-4 grid grid-cols-2 p-1">
        <button v-for="[k, l] in [['matches', 'Match history'], ['tournaments', 'Tournaments']]" :key="k" class="rounded-2xl py-2 font-display font-extrabold" :class="tab === k ? 'bg-forest text-lemon' : 'text-forest/60'" @click="tab = k as typeof tab">{{ l }}</button>
      </div>
      <div v-if="tab === 'matches'" class="mt-3 space-y-2">
        <div v-for="m in matches" :key="m.cursor_id" class="glass flex items-center gap-3 p-3">
          <div class="grid h-10 w-10 place-items-center rounded-xl font-display font-extrabold" :class="m.final_rank === 1 ? 'bg-lemon' : m.status === 'cancelled' ? 'bg-forest/5 text-forest/40' : 'bg-forest/10 text-forest/60'">{{ m.status === 'cancelled' ? '—' : `#${m.final_rank}` }}</div>
          <div class="flex-1"><p class="font-bold">{{ m.category_name ?? 'Tournament match' }}</p><p class="text-xs font-semibold text-forest/60">{{ m.player_count }}P · {{ m.mode }} · {{ new Date(m.ended_at ?? m.started_at).toLocaleDateString() }}</p></div>
          <div class="text-right text-sm font-extrabold"><p v-if="m.reward" class="text-emerald">+{{ fmt(m.reward) }}</p><p v-else-if="m.entry_fee && m.status !== 'cancelled'" class="text-ludo-red">−{{ fmt(m.entry_fee) }}</p><p v-else class="text-forest/40">refunded</p></div>
        </div>
        <p v-if="!matches.length" class="glass p-5 text-center font-bold text-forest/60">No matches played yet.</p>
      </div>
      <div v-else class="mt-3 space-y-2">
        <button v-for="t in tournaments" :key="t.id" class="glass flex w-full items-center gap-3 p-3 text-left" @click="router.push(`/tournaments/${t.id}`)">
          <Icon name="trophy" class="text-mustard" />
          <div class="flex-1"><p class="font-bold">{{ t.name }}</p><p class="text-xs font-semibold capitalize text-forest/60">{{ t.participant_status }}{{ t.final_place ? ` · #${t.final_place}` : '' }}</p></div>
          <span v-if="t.prize" class="font-display font-extrabold text-emerald">+{{ fmt(t.prize) }}</span>
        </button>
        <p v-if="!tournaments.length" class="glass p-5 text-center font-bold text-forest/60">No tournaments yet.</p>
      </div>
    </template>

    <Modal :open="editing" title="Edit profile" @close="editing = false">
      <form class="space-y-3" @submit.prevent="save({ displayName: form.displayName, bio: form.bio || null })">
        <input v-model.trim="form.displayName" class="input" maxlength="40" minlength="2" placeholder="Display name" required />
        <textarea v-model.trim="form.bio" class="input" maxlength="160" rows="2" placeholder="Short bio (optional)" />
        <button class="btn-jelly w-full">Save</button>
      </form>
    </Modal>
    <Modal :open="picking" title="Choose avatar" @close="picking = false">
      <div class="grid grid-cols-4 gap-3">
        <button v-for="a in app.config?.avatars ?? []" :key="a" class="rounded-full active:scale-90" @click="save({ avatarUrl: a })"><Avatar :src="a" :size="62" :ring="me?.avatarUrl === a ? '#168A50' : '#FFFFFF'" /></button>
      </div>
      <label class="btn-ghost mt-4 w-full cursor-pointer">Upload a photo<input type="file" accept="image/png,image/jpeg,image/webp" class="hidden" @change="upload" /></label>
    </Modal>
    <Modal :open="settingsOpen" title="Settings" @close="settingsOpen = false">
      <p class="mb-2 text-sm font-extrabold text-forest/70">Visual effects</p>
      <div class="grid grid-cols-2 gap-1.5">
        <button v-for="[v, l] in [['full', 'Full'], ['reduced', 'Reduced']]" :key="v" class="chip justify-center py-2 text-sm" :class="effects === v ? 'bg-forest text-lemon' : 'bg-white/70 text-forest'" @click="setEffects(v)">{{ l }}</button>
      </div>
      <p class="mt-2 text-xs font-semibold text-forest/60">Reduced turns off particles and glows to save battery on older phones. Animations also follow your device's reduce-motion setting.</p>
      <button class="btn-ghost mt-5 w-full text-ludo-red" @click="logout"><Icon name="logout" /> Log out</button>
    </Modal>
  </PageShell>
</template>
