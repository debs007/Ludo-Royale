<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ImageInput from '@/components/ImageInput.vue';
import { api, fmt } from '@/api';
import { useSession } from '@/stores/session';

const route = useRoute();
const router = useRouter();
const s = useSession();
const id = route.params.id ? Number(route.params.id) : null;
const busy = ref(false);
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const now = Date.now();
const f = ref<any>({
  name: '', bannerUrl: '', description: '', rulesText: '', entryFee: 100, maxParticipants: 64, minParticipants: 4,
  registrationOpensAt: local(new Date(now + 3600_000)), registrationClosesAt: local(new Date(now + 2 * 86400_000)), startsAt: local(new Date(now + 2 * 86400_000 + 1800_000)),
  roundIntervalMinutes: 15, checkInSeconds: 120, maxMatchesPerDay: 500, botFillEnabled: true, botFillDifficulty: 'medium', thirdPlaceMatch: true, isFeatured: false, publish: true,
  prizes: [{ place: 1, amount: 3000 }, { place: 2, amount: 1500 }, { place: 3, amount: 500 }],
});

onMounted(async () => {
  if (!id) return;
  const { tournament: t, prizes } = await api(`/tournaments/${id}`);
  f.value = {
    name: t.name, bannerUrl: t.banner_url, description: t.description, rulesText: t.rules_text, entryFee: Number(t.entry_fee), maxParticipants: t.max_participants, minParticipants: t.min_participants,
    registrationOpensAt: local(new Date(t.registration_opens_at)), registrationClosesAt: local(new Date(t.registration_closes_at)), startsAt: local(new Date(t.starts_at)),
    roundIntervalMinutes: t.round_interval_minutes, checkInSeconds: t.check_in_seconds, maxMatchesPerDay: t.max_matches_per_day, botFillEnabled: Boolean(t.bot_fill_enabled),
    botFillDifficulty: t.bot_fill_difficulty, thirdPlaceMatch: Boolean(t.third_place_match), isFeatured: Boolean(t.is_featured), publish: t.status !== 'draft',
    prizes: prizes.map((p: any) => ({ place: p.place, amount: Number(p.amount) })),
  };
});

const totalPrize = computed(() => f.value.prizes.reduce((a: number, p: any) => a + Number(p.amount || 0), 0));
const maxEntries = computed(() => f.value.entryFee * f.value.maxParticipants);
const rounds = computed(() => Math.ceil(Math.log2(Math.max(2, f.value.maxParticipants))));

async function save() {
  busy.value = true;
  try {
    const body = { ...f.value, bannerUrl: f.value.bannerUrl || null, registrationOpensAt: new Date(f.value.registrationOpensAt).toISOString(), registrationClosesAt: new Date(f.value.registrationClosesAt).toISOString(), startsAt: new Date(f.value.startsAt).toISOString() };
    const r = await api(id ? `/tournaments/${id}` : '/tournaments', { method: id ? 'PUT' : 'POST', body });
    s.toast('Tournament saved');
    router.replace(`/tournaments/${id ?? r.id}`);
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div>
    <router-link to="/tournaments" class="text-sm font-bold text-emerald">← Tournaments</router-link>
    <h1 class="h1 mt-1">{{ id ? 'Edit tournament' : 'New tournament' }}</h1>
    <form class="mt-4 grid gap-4 lg:grid-cols-3" @submit.prevent="save">
      <div class="card grid gap-3 p-4 lg:col-span-2">
        <div><label class="label">Name</label><input v-model.trim="f.name" class="input" required minlength="3" /></div>
        <div><label class="label">Banner</label><ImageInput v-model="f.bannerUrl" kind="tournaments" /></div>
        <div><label class="label">Description</label><textarea v-model="f.description" class="input" rows="3" /></div>
        <div><label class="label">Rules shown to players</label><textarea v-model="f.rulesText" class="input" rows="3" /></div>
        <div class="grid gap-3 sm:grid-cols-3">
          <div><label class="label">Registration opens</label><input v-model="f.registrationOpensAt" type="datetime-local" class="input" required /></div>
          <div><label class="label">Registration closes</label><input v-model="f.registrationClosesAt" type="datetime-local" class="input" required /></div>
          <div><label class="label">Starts</label><input v-model="f.startsAt" type="datetime-local" class="input" required /></div>
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <div><label class="label">Round interval (min)</label><input v-model.number="f.roundIntervalMinutes" type="number" min="2" max="1440" class="input" /></div>
          <div><label class="label">Check-in window (s)</label><input v-model.number="f.checkInSeconds" type="number" min="30" max="900" class="input" /></div>
          <div><label class="label">Max matches per day</label><input v-model.number="f.maxMatchesPerDay" type="number" min="1" max="500" class="input" /></div>
        </div>
        <p class="text-xs font-semibold text-forest/60">Rounds run in order; if a day's match cap is reached, the rest of the round moves to the next day at the same start time. Players who don't join within the check-in window forfeit their match.</p>
      </div>
      <div class="grid content-start gap-4">
        <div class="card grid gap-3 p-4">
          <div class="grid grid-cols-2 gap-3">
            <div><label class="label">Entry fee</label><input v-model.number="f.entryFee" type="number" min="0" class="input" /></div>
            <div><label class="label">Max players</label><input v-model.number="f.maxParticipants" type="number" min="2" max="1000" class="input" /></div>
            <div><label class="label">Min players</label><input v-model.number="f.minParticipants" type="number" min="2" class="input" /></div>
            <div><label class="label">Rounds (max)</label><p class="py-2 font-bold">{{ rounds }}</p></div>
          </div>
          <label class="flex items-center gap-2 text-sm font-bold"><input v-model="f.botFillEnabled" type="checkbox" class="accent-emerald" /> Fill empty seats with bots</label>
          <select v-if="f.botFillEnabled" v-model="f.botFillDifficulty" class="input capitalize"><option v-for="d in ['easy', 'medium', 'hard', 'expert']" :key="d">{{ d }}</option></select>
          <label class="flex items-center gap-2 text-sm font-bold"><input v-model="f.thirdPlaceMatch" type="checkbox" class="accent-emerald" /> Third-place match</label>
          <label class="flex items-center gap-2 text-sm font-bold"><input v-model="f.isFeatured" type="checkbox" class="accent-emerald" /> Featured on home</label>
          <label class="flex items-center gap-2 text-sm font-bold"><input v-model="f.publish" type="checkbox" class="accent-emerald" /> Publish (otherwise draft)</label>
        </div>
        <div class="card grid gap-2 p-4">
          <p class="label">Prizes</p>
          <div v-for="(p, i) in f.prizes" :key="i" class="flex items-center gap-2">
            <span class="w-12 text-sm font-extrabold">#{{ p.place }}</span>
            <input v-model.number="p.amount" type="number" min="0" class="input" />
            <button type="button" class="btn-ghost px-2" @click="f.prizes.splice(i, 1)">✕</button>
          </div>
          <button v-if="f.prizes.length < 3" type="button" class="btn-ghost" @click="f.prizes.push({ place: f.prizes.length + 1, amount: 0 })">+ Add place</button>
          <p class="text-xs font-bold text-forest/60">Total {{ fmt(totalPrize) }} · max entries collected {{ fmt(maxEntries) }}</p>
          <p v-if="f.prizes.some((p: any) => p.place === 3) && !f.thirdPlaceMatch" class="text-xs font-bold text-red-600">A 3rd-place prize needs the third-place match.</p>
        </div>
        <button class="btn-green py-2.5" :disabled="busy">{{ busy ? 'Saving…' : 'Save tournament' }}</button>
      </div>
    </form>
  </div>
</template>
