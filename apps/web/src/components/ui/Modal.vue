<script setup lang="ts">
import Icon from './Icon.vue';

withDefaults(defineProps<{ open: boolean; title?: string; dismissible?: boolean; dark?: boolean }>(), { dismissible: true, dark: false });
const emit = defineEmits<{ close: [] }>();
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="open" class="fixed inset-0 z-50 flex items-end justify-center bg-forest/30 p-4 backdrop-blur-md sm:items-center" style="padding-bottom: calc(var(--safe-bottom) + 1rem)" @click.self="dismissible && emit('close')">
        <Transition name="pop" appear>
          <div class="liquid w-full max-w-md p-5" :class="dark ? 'glass-dark text-white' : 'glass'" role="dialog" aria-modal="true">
            <div v-if="title || dismissible" class="mb-3 flex items-center justify-between">
              <h3 class="font-display text-xl font-extrabold">{{ title }}</h3>
              <button v-if="dismissible" class="grid h-9 w-9 place-items-center rounded-full bg-white/60 text-forest active:scale-90" aria-label="Close" @click="emit('close')"><Icon name="close" :size="18" /></button>
            </div>
            <slot />
          </div>
        </Transition>
      </div>
    </Transition>
  </Teleport>
</template>
