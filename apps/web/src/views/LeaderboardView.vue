<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import PageShell from '@/components/PageShell.vue';
import Avatar from '@/components/ui/Avatar.vue';
import Icon from '@/components/ui/Icon.vue';
import { api } from '@/api/http';
import { useAuth } from '@/stores/auth';

const auth = useAuth();
const period = ref<'weekly' | 'alltime'>('weekly');
const data = ref<any>(null);
const load = async () => (data.value = await api(`/leaderboard?period=${period.value}`));
onMounted(load);
watch(period, load);
const fmt = (n: number) => Number(n).toLocaleString('en-IN');
const podium = [1, 0, 2];
</script>

<template>
  <PageShell title="Leaderboard">
    <div class="glass grid grid-cols-2 p-1">
      <button v-for="[k, l] in [['weekly', 'This week'], ['alltime', 'All time']]" :key="k" class="rounded-2xl py-2 font-display font-extrabold" :class="period === k ? 'bg-forest text-lemon' : 'text-forest/60'" @click="period = k as typeof period">{{ l }}</button>
    </div>
    <template v-if="data">
      <div v-if="data.items.length" class="mt-6 flex items-end justify-center gap-3">
        <div v-for="i in podium" :key="i" class="flex flex-col items-center" :class="!data.items[i] && 'invisible'">
          <Icon v-if="i === 0" name="crown" :size="30" class="text-gold drop-shadow-[0_0_8px_rgba(255,213,0,.9)]" />
          <Avatar :src="data.items[i]?.avatarUrl" :size="i === 0 ? 76 : 60" :ring="i === 0 ? '#FFD500' : i === 1 ? '#D9D9D9' : '#E3A35C'" :glow="i === 0" />
          <p class="mt-1 max-w-[90px] truncate text-sm font-extrabold">{{ data.items[i]?.displayName }}</p>
          <div class="mt-1 grid w-24 place-items-center rounded-t-2xl bg-gradient-to-b from-lemon to-mustard text-forest shadow-glow" :style="{ height: `${[96, 72, 56][i]}px` }">
            <p class="font-display text-3xl font-extrabold">{{ i + 1 }}</p>
            <p class="-mt-3 text-xs font-bold">{{ data.items[i]?.wins }} wins</p>
          </div>
        </div>
      </div>
      <div class="mt-4 space-y-2">
        <div v-for="e in data.items.slice(3)" :key="e.userId" class="glass flex items-center gap-3 p-2.5" :class="e.userId === auth.me?.id && 'ring-2 ring-emerald'">
          <span class="w-7 text-center font-display text-lg font-extrabold text-forest/60">{{ e.rank }}</span>
          <Avatar :src="e.avatarUrl" :size="38" />
          <p class="flex-1 truncate font-bold">{{ e.displayName }}</p>
          <div class="text-right"><p class="font-display font-extrabold">{{ e.wins }} wins</p><p class="text-xs font-bold text-emerald">{{ fmt(e.points) }} pts</p></div>
        </div>
        <p v-if="!data.items.length" class="glass p-6 text-center font-bold text-forest/60">No winners yet this period — be the first!</p>
      </div>
      <div v-if="data.me" class="glass-dark sticky bottom-0 mt-4 flex items-center gap-3 p-3 text-white">
        <span class="font-display text-lg font-extrabold text-lemon">{{ data.me.rank ? `#${data.me.rank}` : '—' }}</span>
        <Avatar :src="auth.me?.avatarUrl" :size="38" ring="#FFE600" />
        <p class="flex-1 font-bold">You</p>
        <p class="font-display font-extrabold">{{ data.me.wins }} wins · {{ fmt(data.me.points) }} pts</p>
      </div>
    </template>
  </PageShell>
</template>
