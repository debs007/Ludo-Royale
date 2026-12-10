<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { renderGoogleButton } from '@/api/google';
import { useApp } from '@/stores/app';

const props = withDefaults(defineProps<{ text?: 'continue_with' | 'signin_with' | 'signup_with' }>(), { text: 'continue_with' });
const emit = defineEmits<{ credential: [string] }>();
const app = useApp();
const el = ref<HTMLElement>();
const state = ref<'loading' | 'ready' | 'unavailable' | 'error'>('loading');
const message = ref('');

onMounted(async () => {
  const clientId = app.config?.googleClientId;
  if (!clientId) {
    state.value = 'unavailable';
    message.value = 'Google sign-in is not configured on this server.';
    return;
  }
  try {
    await renderGoogleButton(el.value!, clientId, (c) => emit('credential', c), { text: props.text });
    state.value = 'ready';
  } catch (e) {
    state.value = 'error';
    message.value = (e as Error).message;
  }
});
</script>

<template>
  <div class="flex min-h-[44px] flex-col items-center justify-center">
    <div ref="el" class="flex justify-center" :class="state !== 'ready' && 'hidden'" />
    <div v-if="state === 'loading'" class="h-11 w-64 animate-pulse rounded-full bg-white/70" aria-label="Loading Google sign-in" />
    <p v-else-if="state !== 'ready'" class="rounded-2xl bg-white/70 px-4 py-2 text-center text-sm font-bold text-forest/70">{{ message }}</p>
  </div>
</template>
