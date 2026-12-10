<script setup lang="ts">
import { ref } from 'vue';
import { api } from '@/api';
import { useSession } from '@/stores/session';

/** URL field + upload button (uploads go through the API's magic-byte image check). */
const model = defineModel<string | null>();
const props = defineProps<{ kind: 'bots' | 'banners' | 'tournaments'; uploadPath?: string }>();
const s = useSession();
const busy = ref(false);
async function upload(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  const fd = new FormData();
  fd.append('file', f);
  busy.value = true;
  try {
    model.value = (await api(props.uploadPath ?? `/uploads/${props.kind}`, { form: fd })).url;
  } catch (err) {
    s.toast((err as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="flex items-center gap-2">
    <img v-if="model" :src="model" class="h-10 w-10 rounded-lg border border-forest/10 object-cover" alt="" />
    <input v-model.trim="model" class="input" placeholder="https://… or upload" />
    <label class="btn-ghost shrink-0 cursor-pointer">{{ busy ? '…' : 'Upload' }}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="hidden" @change="upload" /></label>
  </div>
</template>
