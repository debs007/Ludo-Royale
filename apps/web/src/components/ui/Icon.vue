<script setup lang="ts">
import { paths, type IconName } from './icons';

defineProps<{ name: IconName; size?: number | string }>();
</script>

<template>
  <svg :width="size ?? 22" :height="size ?? 22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path :d="paths[name]" /></svg>
</template>
