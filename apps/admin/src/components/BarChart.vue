<script setup lang="ts">
import { computed } from 'vue';

/** Dependency-free SVG bar chart (one or two series). */
const props = withDefaults(defineProps<{ labels: string[]; series: { name: string; values: number[]; color: string }[]; height?: number }>(), { height: 180 });
const max = computed(() => Math.max(1, ...props.series.flatMap((s) => s.values)));
const W = 600;
const groupW = computed(() => W / Math.max(1, props.labels.length));
const barW = computed(() => Math.max(4, (groupW.value - 8) / props.series.length));
</script>

<template>
  <div>
    <svg :viewBox="`0 0 ${W} ${height + 24}`" class="w-full" role="img" :aria-label="series.map((s) => s.name).join(' and ')">
      <line v-for="i in 4" :key="i" x1="0" :x2="W" :y1="height - (height * i) / 4" :y2="height - (height * i) / 4" stroke="#075B37" stroke-opacity="0.08" />
      <g v-for="(l, i) in labels" :key="l">
        <rect
          v-for="(s, k) in series"
          :key="s.name"
          :x="i * groupW + 4 + k * barW"
          :y="height - (s.values[i] / max) * height"
          :width="barW - 2"
          :height="(s.values[i] / max) * height"
          :fill="s.color"
          rx="3"
        >
          <title>{{ l }} · {{ s.name }}: {{ s.values[i] }}</title>
        </rect>
        <text :x="i * groupW + groupW / 2" :y="height + 16" text-anchor="middle" font-size="11" fill="#075B37" fill-opacity="0.6">{{ l.slice(5) }}</text>
      </g>
    </svg>
    <div class="mt-1 flex gap-4 text-xs font-bold">
      <span v-for="s in series" :key="s.name" class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-sm" :style="{ background: s.color }" />{{ s.name }}</span>
    </div>
  </div>
</template>
