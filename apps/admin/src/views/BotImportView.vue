<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, download, dt, fmt } from '@/api';
import { useSession } from '@/stores/session';

const s = useSession();
const file = ref<File | null>(null);
const verifyImages = ref(false);
const preview = ref<any>(null);
const result = ref<any>(null);
const history = ref<any[]>([]);
const busy = ref(false);
const loadHistory = async () => (history.value = (await api('/bots/imports')).items);
onMounted(loadHistory);

async function upload() {
  if (!file.value) return;
  busy.value = true;
  preview.value = result.value = null;
  try {
    const fd = new FormData();
    fd.append('verifyImages', String(verifyImages.value));
    fd.append('file', file.value);
    preview.value = await api('/bots/import/preview', { form: fd });
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
async function commit() {
  busy.value = true;
  try {
    result.value = await api(`/bots/import/${preview.value.importId}/commit`, { body: {} });
    s.toast(`Imported ${result.value.imported} bots`);
    await loadHistory();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div>
    <router-link to="/bots" class="text-sm font-bold text-emerald">← Bots</router-link>
    <h1 class="h1 mt-1">Bot CSV import</h1>
    <div class="card mt-4 p-4">
      <p class="text-sm font-semibold text-forest/80">Required columns: <code class="rounded bg-forest/5 px-1">bot_name, image_url, description, difficulty, winning_potency, status</code> (optional: <code class="rounded bg-forest/5 px-1">playing_style</code>). Potency must be 10–100; difficulty easy/medium/hard/expert; status active/inactive. Valid rows import even if others fail.</p>
      <div class="mt-3 flex flex-wrap items-center gap-3">
        <input type="file" accept=".csv,text/csv" class="text-sm font-semibold" @change="file = ($event.target as HTMLInputElement).files?.[0] ?? null" />
        <label class="flex items-center gap-2 text-sm font-bold"><input v-model="verifyImages" type="checkbox" class="accent-emerald" /> Check that image URLs load (slower)</label>
        <button class="btn-primary" :disabled="!file || busy" @click="upload">{{ busy && !preview ? 'Validating…' : 'Validate & preview' }}</button>
        <button class="btn-ghost" @click="download('/bots/sample.csv', 'bots-sample.csv')">Download sample CSV</button>
      </div>
    </div>

    <template v-if="preview">
      <div class="mt-4 grid grid-cols-3 gap-3">
        <div class="card p-3"><p class="text-xs font-extrabold uppercase text-forest/60">Rows</p><p class="font-display text-2xl font-extrabold">{{ fmt(preview.totalRows) }}</p></div>
        <div class="card p-3"><p class="text-xs font-extrabold uppercase text-emerald">Valid</p><p class="font-display text-2xl font-extrabold text-emerald">{{ fmt(preview.validCount) }}</p></div>
        <div class="card p-3"><p class="text-xs font-extrabold uppercase text-red-600">Failed</p><p class="font-display text-2xl font-extrabold text-red-600">{{ fmt(preview.failedCount) }}</p></div>
      </div>
      <div class="mt-3 flex flex-wrap gap-2">
        <button v-if="!result" class="btn-green" :disabled="busy || !preview.validCount" @click="commit">Import {{ preview.validCount }} valid bot(s)</button>
        <button v-if="preview.failedCount" class="btn-ghost" @click="download(`/bots/imports/${preview.importId}/failed.csv`, 'failed-rows.csv')">Download failed rows</button>
        <span v-if="result" class="badge bg-emerald/15 px-3 py-1.5 text-emerald">✓ Imported {{ result.imported }} · failed {{ result.failed }}</span>
      </div>
      <div v-if="preview.errors.length" class="card mt-4 overflow-x-auto">
        <p class="px-3 pt-3 font-display text-lg font-extrabold text-red-600">Validation errors</p>
        <table class="table"><thead><tr><th>Row</th><th>Field</th><th>Problem</th></tr></thead>
          <tbody><tr v-for="(e, i) in preview.errors" :key="i"><td>{{ e.row }}</td><td class="font-mono text-xs">{{ e.field }}</td><td class="whitespace-normal">{{ e.message }}</td></tr></tbody>
        </table>
      </div>
      <div v-if="preview.preview.length" class="card mt-4 overflow-x-auto">
        <p class="px-3 pt-3 font-display text-lg font-extrabold">Preview (valid rows)</p>
        <table class="table"><thead><tr><th>Row</th><th>Image</th><th>Name</th><th>Difficulty</th><th>Potency</th><th>Style</th><th>Status</th><th>Description</th></tr></thead>
          <tbody><tr v-for="b in preview.preview" :key="b.row"><td>{{ b.row }}</td><td><img :src="b.avatarUrl" class="h-7 w-7 rounded-full object-cover" alt="" /></td><td>{{ b.name }}</td><td class="capitalize">{{ b.difficulty }}</td><td>{{ b.winningPotency }}</td><td>{{ b.playingStyle }}</td><td>{{ b.status }}</td><td>{{ b.description }}</td></tr></tbody>
        </table>
      </div>
    </template>

    <h2 class="mt-6 font-display text-xl font-extrabold">Import history</h2>
    <div class="card mt-2 overflow-x-auto">
      <table class="table"><thead><tr><th>#</th><th>File</th><th>Rows</th><th>Imported</th><th>Failed</th><th>Status</th><th>By</th><th>When</th><th /></tr></thead>
        <tbody><tr v-for="h in history" :key="h.id"><td>{{ h.id }}</td><td>{{ h.filename }}</td><td>{{ h.total_rows }}</td><td>{{ h.imported_rows }}</td><td>{{ h.failed_rows }}</td><td>{{ h.status }}</td><td>{{ h.admin_name ?? '—' }}</td><td>{{ dt(h.created_at) }}</td>
          <td><button v-if="h.failed_rows" class="btn-ghost px-2 py-1" @click="download(`/bots/imports/${h.id}/failed.csv`, `failed-${h.id}.csv`)">Failed CSV</button></td></tr></tbody>
      </table>
    </div>
  </div>
</template>
