<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useSession } from '@/stores/session';

const s = useSession();
const router = useRouter();
const route = useRoute();
const email = ref('');
const password = ref('');
const error = ref('');
const busy = ref(false);
async function submit() {
  busy.value = true;
  error.value = '';
  try {
    await s.login(email.value, password.value);
    router.replace(typeof route.query.next === 'string' ? route.query.next : '/');
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="grid min-h-screen place-items-center bg-gradient-to-br from-lemon via-gold to-cream p-4">
    <form class="card w-full max-w-sm bg-white/85 p-6" @submit.prevent="submit">
      <img src="/favicon.svg" class="mx-auto h-14 w-14" alt="" />
      <h1 class="mt-3 text-center font-display text-3xl font-extrabold">Admin console</h1>
      <p class="text-center text-sm font-bold text-forest/60">Ludo Royale</p>
      <label class="label mt-6">Email</label>
      <input v-model.trim="email" type="email" class="input" autocomplete="username" required />
      <label class="label mt-3">Password</label>
      <input v-model="password" type="password" class="input" autocomplete="current-password" required />
      <p v-if="error" class="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-bold text-red-700" role="alert">{{ error }}</p>
      <button class="btn-primary mt-5 w-full py-2.5 text-base" :disabled="busy">{{ busy ? 'Signing in…' : 'Sign in' }}</button>
      <p class="mt-4 text-center text-xs font-semibold text-forest/50">Accounts lock for 15 minutes after 5 failed attempts. All actions are audited.</p>
    </form>
  </div>
</template>
