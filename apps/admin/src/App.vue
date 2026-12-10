<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NAV } from '@/router';
import { useSession } from '@/stores/session';

const s = useSession();
const route = useRoute();
const router = useRouter();
const open = ref(false);
const nav = computed(() => NAV.filter((n) => s.can(n.perm)));
const isActive = (p: string) => (p === '/' ? route.path === '/' : route.path === p || (route.path.startsWith(`${p}/`) && !nav.value.some((n) => n.path !== p && route.path.startsWith(n.path) && n.path.length > p.length)));
async function logout() {
  await s.logout();
  router.replace('/login');
}
</script>

<template>
  <div v-if="route.meta.public" class="min-h-screen"><router-view /></div>
  <div v-else class="flex min-h-screen">
    <aside class="fixed inset-y-0 left-0 z-30 w-64 -translate-x-full bg-gradient-to-b from-forest to-[#04442A] text-white transition-transform lg:translate-x-0" :class="open && 'translate-x-0'">
      <div class="flex items-center gap-2 px-5 py-5">
        <img src="/favicon.svg" class="h-9 w-9" alt="" />
        <div><p class="font-display text-xl font-extrabold leading-none text-lemon">Ludo Royale</p><p class="text-xs font-bold text-white/60">Admin console</p></div>
      </div>
      <nav class="space-y-0.5 px-3">
        <router-link v-for="n in nav" :key="n.path" :to="n.path" class="flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-bold transition" :class="isActive(n.path) ? 'bg-lemon text-forest shadow-glow' : 'text-white/80 hover:bg-white/10'" @click="open = false">
          <span class="w-5 text-center">{{ n.icon }}</span>{{ n.name }}
        </router-link>
      </nav>
      <div class="absolute inset-x-0 bottom-0 border-t border-white/10 p-4 text-sm">
        <p class="font-bold">{{ s.me?.name }}</p>
        <p class="text-xs text-white/60">{{ s.me?.role }} · {{ s.me?.email }}</p>
        <button class="mt-2 text-xs font-bold text-lemon" @click="logout">Sign out</button>
      </div>
    </aside>
    <div v-if="open" class="fixed inset-0 z-20 bg-black/30 lg:hidden" @click="open = false" />
    <main class="min-w-0 flex-1 lg:ml-64">
      <header class="sticky top-0 z-10 flex items-center gap-3 border-b border-forest/10 bg-cream/80 px-4 py-3 backdrop-blur lg:hidden">
        <button class="btn-ghost px-2.5" aria-label="Menu" @click="open = true">☰</button>
        <p class="font-display text-lg font-extrabold">Ludo Royale Admin</p>
      </header>
      <div class="mx-auto max-w-7xl p-4 lg:p-6"><router-view :key="route.fullPath" /></div>
    </main>
  </div>
  <div class="fixed right-4 top-4 z-50 space-y-2">
    <TransitionGroup name="fade">
      <div v-for="t in s.toasts" :key="t.id" class="max-w-sm rounded-xl px-4 py-2.5 text-sm font-bold shadow-card" :class="t.kind === 'ok' ? 'bg-emerald text-white' : 'bg-red-600 text-white'">{{ t.text }}</div>
    </TransitionGroup>
  </div>
</template>
