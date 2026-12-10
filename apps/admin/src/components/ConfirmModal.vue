<script setup lang="ts">
import { ref, watch } from 'vue';
import Modal from './Modal.vue';

/**
 * Sensitive-action confirmation: requires a reason (stored in the audit log), optional typed
 * confirmation word, and optional password re-entry.
 */
const props = withDefaults(
  defineProps<{ open: boolean; title: string; message: string; confirmWord?: string; danger?: boolean; askPassword?: boolean; busy?: boolean }>(),
  { danger: true, askPassword: false, busy: false },
);
const emit = defineEmits<{ close: []; confirm: [payload: { reason: string; password?: string }] }>();
const reason = ref('');
const typed = ref('');
const password = ref('');
watch(
  () => props.open,
  (o) => o && ((reason.value = ''), (typed.value = ''), (password.value = '')),
);
</script>

<template>
  <Modal :open="open" :title="title" @close="emit('close')">
    <p class="text-sm font-semibold text-forest/80">{{ message }}</p>
    <label class="label mt-4">Reason (saved to audit log)</label>
    <textarea v-model.trim="reason" class="input" rows="2" placeholder="Why are you doing this?" />
    <template v-if="confirmWord">
      <label class="label mt-3">Type <b class="text-red-600">{{ confirmWord }}</b> to confirm</label>
      <input v-model.trim="typed" class="input" />
    </template>
    <template v-if="askPassword">
      <label class="label mt-3">Your password</label>
      <input v-model="password" type="password" class="input" autocomplete="current-password" />
    </template>
    <div class="mt-5 flex justify-end gap-2">
      <button class="btn-ghost" @click="emit('close')">Cancel</button>
      <button
        :class="danger ? 'btn-danger' : 'btn-green'"
        :disabled="busy || reason.length < 3 || (confirmWord && typed !== confirmWord) || (askPassword && !password)"
        @click="emit('confirm', { reason, password: password || undefined })"
      >
        {{ busy ? 'Working…' : 'Confirm' }}
      </button>
    </div>
  </Modal>
</template>
