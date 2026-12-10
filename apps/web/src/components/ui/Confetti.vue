<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

/** Canvas confetti (DOM layer, so the 3D scene stays cheap). Respects reduced motion. */
const props = withDefaults(defineProps<{ count?: number; duration?: number }>(), { count: 140, duration: 3200 });
const canvas = ref<HTMLCanvasElement>();
let raf = 0;

onMounted(() => {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = canvas.value!;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = c.clientWidth * dpr;
  c.height = c.clientHeight * dpr;
  const g = c.getContext('2d')!;
  const colors = ['#FFE600', '#FFD500', '#168A50', '#FFFFFF', '#E8424C', '#2F7DE1'];
  const parts = Array.from({ length: props.count }, () => ({
    x: Math.random() * c.width,
    y: -Math.random() * c.height * 0.5,
    vx: (Math.random() - 0.5) * 3 * dpr,
    vy: (2 + Math.random() * 3) * dpr,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.3,
    w: (6 + Math.random() * 6) * dpr,
    h: (3 + Math.random() * 4) * dpr,
    color: colors[Math.floor(Math.random() * colors.length)],
  }));
  const start = performance.now();
  const frame = (now: number) => {
    const t = now - start;
    g.clearRect(0, 0, c.width, c.height);
    g.globalAlpha = Math.max(0, 1 - Math.max(0, t - props.duration * 0.7) / (props.duration * 0.3));
    for (const p of parts) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.04 * dpr;
      p.r += p.vr;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.r);
      g.fillStyle = p.color;
      g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)));
      g.restore();
    }
    if (t < props.duration) raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
});
onBeforeUnmount(() => cancelAnimationFrame(raf));
</script>

<template>
  <canvas ref="canvas" class="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" />
</template>
