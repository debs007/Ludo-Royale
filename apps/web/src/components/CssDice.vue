<script setup lang="ts">
/** Lightweight CSS 3D dice used on the splash/auth screens (no WebGL needed before login). */
withDefaults(defineProps<{ size?: number }>(), { size: 84 });
const pips: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const faces = [
  { v: 1, t: 'rotateY(0deg)' },
  { v: 6, t: 'rotateY(180deg)' },
  { v: 3, t: 'rotateY(90deg)' },
  { v: 4, t: 'rotateY(-90deg)' },
  { v: 2, t: 'rotateX(90deg)' },
  { v: 5, t: 'rotateX(-90deg)' },
];
</script>

<template>
  <div class="dice-scene" :style="{ width: `${size}px`, height: `${size}px` }">
    <div class="dice-cube">
      <div v-for="f in faces" :key="f.v" class="dice-face" :style="{ transform: `${f.t} translateZ(${size / 2}px)` }">
        <span v-for="i in 9" :key="i" class="pip" :class="{ on: pips[f.v].includes(i - 1), one: f.v === 1 }" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.dice-scene { perspective: 600px; }
.dice-cube { position: relative; width: 100%; height: 100%; transform-style: preserve-3d; animation: tumble 4.5s cubic-bezier(.45,.05,.55,.95) infinite; }
.dice-face {
  position: absolute; inset: 0; display: grid; grid-template-columns: repeat(3, 1fr); padding: 14%;
  border-radius: 22%; background: linear-gradient(135deg, #fff, #fff4c2); box-shadow: inset 0 0 0 2px rgba(7,91,55,.08), inset -6px -8px 14px rgba(232,185,0,.25);
  backface-visibility: hidden;
}
.pip { margin: 12%; border-radius: 50%; }
.pip.on { background: radial-gradient(circle at 35% 35%, #2e7d52, #075b37); }
.pip.on.one { background: radial-gradient(circle at 35% 35%, #ff6b6b, #c62828); transform: scale(1.4); }
@keyframes tumble {
  0% { transform: rotateX(-20deg) rotateY(30deg); }
  25% { transform: rotateX(160deg) rotateY(120deg); }
  50% { transform: rotateX(340deg) rotateY(250deg); }
  75% { transform: rotateX(430deg) rotateY(380deg); }
  100% { transform: rotateX(700deg) rotateY(390deg); }
}
@media (prefers-reduced-motion: reduce) { .dice-cube { animation: none; transform: rotateX(-20deg) rotateY(30deg); } }
</style>
