<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { assetUrl } from '@/api/http';

interface Banner {
  id: number;
  title: string;
  subtitle?: string | null;
  image_url?: string | null;
  link_type: string;
  link_value?: string | null;
}
const props = defineProps<{ banners: Banner[] }>();
const router = useRouter();
const index = ref(0);
let timer: ReturnType<typeof setInterval> | undefined;
let startX = 0;

function go(i: number) {
  if (!props.banners.length) return;
  index.value = (i + props.banners.length) % props.banners.length;
}
function open(b: Banner) {
  if (b.link_type === 'tournament' && b.link_value) router.push(`/tournaments/${b.link_value}`);
  else if (b.link_type === 'screen' && b.link_value) router.push(b.link_value);
  else if (b.link_type === 'url' && b.link_value) window.open(b.link_value, '_blank', 'noopener');
}
onMounted(() => (timer = setInterval(() => go(index.value + 1), 4500)));
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div v-if="banners.length" class="relative overflow-hidden rounded-3xl shadow-glass" @touchstart.passive="startX = $event.touches[0].clientX" @touchend="Math.abs($event.changedTouches[0].clientX - startX) > 40 && go(index + ($event.changedTouches[0].clientX < startX ? 1 : -1))">
    <div class="flex transition-transform duration-500 ease-out" :style="{ transform: `translateX(-${index * 100}%)` }">
      <button v-for="b in banners" :key="b.id" class="relative aspect-[16/7] w-full shrink-0 text-left" @click="open(b)">
        <img :src="assetUrl(b.image_url)" :alt="b.title" class="absolute inset-0 h-full w-full object-cover" draggable="false" />
        <div class="absolute inset-0 bg-gradient-to-r from-forest/80 via-forest/30 to-transparent" />
        <div class="relative flex h-full flex-col justify-end p-4">
          <p class="title-outline text-2xl leading-tight">{{ b.title }}</p>
          <p v-if="b.subtitle" class="mt-0.5 max-w-[75%] text-sm font-bold text-white/90">{{ b.subtitle }}</p>
        </div>
      </button>
    </div>
    <div class="absolute bottom-2 right-3 flex gap-1.5">
      <button v-for="(b, i) in banners" :key="b.id" class="h-2 rounded-full transition-all" :class="i === index ? 'w-5 bg-lemon' : 'w-2 bg-white/60'" :aria-label="`Banner ${i + 1}`" @click="go(i)" />
    </div>
  </div>
</template>
