<script setup lang="ts">
withDefaults(defineProps<{ open: boolean; title: string; wide?: boolean }>(), { wide: false });
defineEmits<{ close: [] }>();
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="open" class="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-forest/30 p-4 pt-[8vh] backdrop-blur-sm" @click.self="$emit('close')">
        <div class="card w-full bg-white p-5" :class="wide ? 'max-w-3xl' : 'max-w-lg'" role="dialog" aria-modal="true">
          <div class="mb-4 flex items-center justify-between">
            <h3 class="font-display text-xl font-extrabold">{{ title }}</h3>
            <button class="btn-ghost px-2.5 py-1" aria-label="Close" @click="$emit('close')">✕</button>
          </div>
          <slot />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
