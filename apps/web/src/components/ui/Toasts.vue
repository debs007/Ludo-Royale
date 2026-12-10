<script setup lang="ts">
import { useApp } from '@/stores/app';
import { socketStatus } from '@/api/socket';
import Icon from './Icon.vue';

const app = useApp();
const icon = { info: 'info', success: 'check', error: 'info', reward: 'gift' } as const;
</script>

<template>
  <div class="pointer-events-none fixed inset-x-0 top-0 z-[60] flex flex-col items-center gap-2 px-4 safe-top">
    <Transition name="fade">
      <div v-if="socketStatus === 'reconnecting' || socketStatus === 'offline'" class="glass-dark pointer-events-auto flex items-center gap-2 px-4 py-2 text-sm font-bold text-white">
        <Icon name="wifiOff" :size="16" />
        {{ socketStatus === 'offline' ? 'You are offline' : 'Reconnecting…' }}
      </div>
    </Transition>
    <TransitionGroup name="pop">
      <div
        v-for="t in app.toasts"
        :key="t.id"
        class="pointer-events-auto flex max-w-sm items-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-bold shadow-glass"
        :class="{
          'bg-white/90 text-forest': t.kind === 'info',
          'bg-emerald text-white': t.kind === 'success',
          'bg-ludo-red text-white': t.kind === 'error',
          'bg-gradient-to-r from-lemon to-gold text-forest shadow-glow': t.kind === 'reward',
        }"
        role="status"
      >
        <Icon :name="icon[t.kind]" :size="18" />
        <span>{{ t.text }}</span>
      </div>
    </TransitionGroup>
  </div>
</template>
