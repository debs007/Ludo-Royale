<script setup lang="ts">
import { computed } from 'vue';
import { assetUrl } from '@/api/http';

const props = withDefaults(defineProps<{ src?: string | null; size?: number; ring?: string; online?: boolean | null; glow?: boolean; name?: string }>(), {
  size: 48,
  ring: '#FFFFFF',
  online: null,
  glow: false,
});
const style = computed(() => ({ width: `${props.size}px`, height: `${props.size}px`, boxShadow: `0 0 0 3px ${props.ring}${props.glow ? `, 0 0 18px 4px ${props.ring}` : ''}` }));
</script>

<template>
  <div class="relative shrink-0" :style="{ width: `${size}px`, height: `${size}px` }">
    <img :src="assetUrl(src)" @error="($event.target as HTMLImageElement).src = '/avatars/avatar-01.svg'" :alt="name ?? 'avatar'" class="h-full w-full rounded-full bg-white object-cover transition-shadow" :class="glow && 'animate-glowpulse'" :style="style" draggable="false" />
    <span v-if="online !== null" class="absolute bottom-0 right-0 h-3 w-3 rounded-full ring-2 ring-white" :class="online ? 'bg-emerald' : 'bg-gray-400'" />
  </div>
</template>
