<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import PageShell from '@/components/PageShell.vue';
import Icon from '@/components/ui/Icon.vue';
import { api } from '@/api/http';
import { useApp } from '@/stores/app';

const app = useApp();
const router = useRouter();
const items = ref<any[]>([]);
onMounted(async () => {
  const r = await api('/notifications?limit=50');
  items.value = r.items;
  app.unread = r.unread;
});
async function readAll() {
  await api('/notifications/read', { body: { ids: 'all' } });
  items.value = items.value.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() }));
  app.unread = 0;
}
function open(n: any) {
  const d = typeof n.data === 'string' ? JSON.parse(n.data) : n.data ?? {};
  if (d.tournamentId) router.push(`/tournaments/${d.tournamentId}`);
  else if (d.matchId && ['match_found', 'tournament_match_ready'].includes(n.type)) router.push(`/game/${d.matchId}`);
}
const icon = (t: string) => (t.startsWith('tournament') ? 'trophy' : t === 'reward' ? 'gift' : t.startsWith('match') ? 'dice' : 'bell');
</script>

<template>
  <PageShell back title="Inbox">
    <template #right><button v-if="app.unread" class="text-sm font-extrabold text-emerald" @click="readAll">Mark all read</button></template>
    <div class="space-y-2">
      <button v-for="n in items" :key="n.id" class="glass flex w-full gap-3 p-3 text-left" :class="!n.read_at && 'ring-2 ring-lemon'" @click="open(n)">
        <div class="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-forest/10 text-forest"><Icon :name="icon(n.type)" :size="20" /></div>
        <div class="min-w-0 flex-1"><p class="font-bold">{{ n.title }}</p><p v-if="n.body" class="text-sm font-semibold text-forest/70">{{ n.body }}</p><p class="mt-0.5 text-[11px] font-bold text-forest/50">{{ new Date(n.created_at).toLocaleString() }}</p></div>
      </button>
      <p v-if="!items.length" class="glass p-6 text-center font-bold text-forest/60">You're all caught up.</p>
    </div>
  </PageShell>
</template>
