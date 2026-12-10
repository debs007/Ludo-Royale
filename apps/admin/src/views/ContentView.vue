<script setup lang="ts">
import { onMounted, ref } from 'vue';
import ImageInput from '@/components/ImageInput.vue';
import Modal from '@/components/Modal.vue';
import { api, dt } from '@/api';
import { useSession } from '@/stores/session';

const s = useSession();
const banners = ref<any[]>([]);
const news = ref<any[]>([]);
const bForm = ref<any>(null);
const nForm = ref<any>(null);
const local = (d: any) => (d ? new Date(new Date(d).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
const iso = (v: string) => (v ? new Date(v).toISOString() : null);

async function load() {
  [banners.value, news.value] = await Promise.all([api('/banners').then((r) => r.items), api('/announcements').then((r) => r.items)]);
}
onMounted(load);

function openBanner(b?: any) {
  bForm.value = b
    ? { id: b.id, title: b.title, subtitle: b.subtitle, imageUrl: b.image_url, placement: b.placement, linkType: b.link_type, linkValue: b.link_value, sortOrder: b.sort_order, startsAt: local(b.starts_at), endsAt: local(b.ends_at), status: b.status }
    : { title: '', subtitle: '', imageUrl: '', placement: 'home_slider', linkType: 'none', linkValue: '', sortOrder: 0, startsAt: '', endsAt: '', status: 'active' };
}
function openNews(n?: any) {
  nForm.value = n ? { id: n.id, title: n.title, body: n.body, level: n.level, startsAt: local(n.starts_at), endsAt: local(n.ends_at), status: n.status } : { title: '', body: '', level: 'info', startsAt: '', endsAt: '', status: 'active' };
}
async function save(kind: 'banners' | 'announcements', form: any) {
  try {
    const { id, ...b } = form;
    await api(id ? `/${kind}/${id}` : `/${kind}`, { method: id ? 'PUT' : 'POST', body: { ...b, startsAt: iso(b.startsAt), endsAt: iso(b.endsAt), imageUrl: b.imageUrl || null, linkValue: b.linkValue || null } });
    s.toast('Saved');
    bForm.value = nForm.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  }
}
async function remove(kind: string, id: number) {
  if (!confirm('Delete this item?')) return;
  await api(`/${kind}/${id}`, { method: 'DELETE' });
  await load();
}
</script>

<template>
  <div>
    <div class="flex items-center gap-2"><h1 class="h1 flex-1">Banners & sliders</h1><button class="btn-primary" @click="openBanner()">+ Banner</button></div>
    <div class="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <div v-for="b in banners" :key="b.id" class="card overflow-hidden">
        <img :src="b.image_url ?? '/favicon.svg'" class="h-28 w-full bg-forest/10 object-cover" alt="" />
        <div class="p-3 text-sm">
          <p class="font-display text-lg font-extrabold">{{ b.title }}</p>
          <p class="font-semibold text-forest/60">{{ b.subtitle }}</p>
          <p class="mt-1 text-xs font-bold">{{ b.placement }} · {{ b.link_type }}{{ b.link_value ? ` → ${b.link_value}` : '' }} · {{ b.status }}</p>
          <div class="mt-2 flex gap-2"><button class="btn-ghost px-2 py-1" @click="openBanner(b)">Edit</button><button class="btn-ghost px-2 py-1 text-red-600" @click="remove('banners', b.id)">Delete</button></div>
        </div>
      </div>
    </div>
    <div class="mt-8 flex items-center gap-2"><h1 class="h1 flex-1">Announcements</h1><button class="btn-primary" @click="openNews()">+ Announcement</button></div>
    <div class="card mt-3 overflow-x-auto">
      <table class="table"><thead><tr><th>Title</th><th>Level</th><th>Status</th><th>Window</th><th /></tr></thead>
        <tbody><tr v-for="n in news" :key="n.id"><td class="whitespace-normal"><b>{{ n.title }}</b><br /><span class="text-forest/60">{{ n.body }}</span></td><td>{{ n.level }}</td><td>{{ n.status }}</td><td class="text-xs">{{ dt(n.starts_at) }} → {{ dt(n.ends_at) }}</td>
          <td class="text-right"><button class="btn-ghost px-2 py-1" @click="openNews(n)">Edit</button> <button class="btn-ghost px-2 py-1 text-red-600" @click="remove('announcements', n.id)">Delete</button></td></tr></tbody>
      </table>
    </div>

    <Modal :open="Boolean(bForm)" title="Banner" @close="bForm = null">
      <form v-if="bForm" class="grid gap-3" @submit.prevent="save('banners', bForm)">
        <div><label class="label">Title</label><input v-model.trim="bForm.title" class="input" required /></div>
        <div><label class="label">Subtitle</label><input v-model.trim="bForm.subtitle" class="input" /></div>
        <div><label class="label">Image (16:7 recommended)</label><ImageInput v-model="bForm.imageUrl" kind="banners" /></div>
        <div class="grid grid-cols-2 gap-3">
          <div><label class="label">Placement</label><select v-model="bForm.placement" class="input"><option value="home_slider">Home slider</option><option value="home_promo">Home promo</option><option value="tournament">Tournament</option></select></div>
          <div><label class="label">Link</label><select v-model="bForm.linkType" class="input"><option value="none">None</option><option value="tournament">Tournament id</option><option value="screen">App screen</option><option value="url">External URL</option></select></div>
        </div>
        <div v-if="bForm.linkType !== 'none'"><label class="label">Link value</label><input v-model.trim="bForm.linkValue" class="input" :placeholder="bForm.linkType === 'screen' ? '/play' : bForm.linkType === 'tournament' ? '12' : 'https://…'" /></div>
        <div class="grid grid-cols-3 gap-3">
          <div><label class="label">Starts</label><input v-model="bForm.startsAt" type="datetime-local" class="input" /></div>
          <div><label class="label">Ends</label><input v-model="bForm.endsAt" type="datetime-local" class="input" /></div>
          <div><label class="label">Order</label><input v-model.number="bForm.sortOrder" type="number" class="input" /></div>
        </div>
        <div><label class="label">Status</label><select v-model="bForm.status" class="input"><option>active</option><option>inactive</option></select></div>
        <div class="flex justify-end"><button class="btn-green">Save</button></div>
      </form>
    </Modal>
    <Modal :open="Boolean(nForm)" title="Announcement" @close="nForm = null">
      <form v-if="nForm" class="grid gap-3" @submit.prevent="save('announcements', nForm)">
        <div><label class="label">Title</label><input v-model.trim="nForm.title" class="input" required /></div>
        <div><label class="label">Message</label><textarea v-model.trim="nForm.body" class="input" rows="4" required /></div>
        <div class="grid grid-cols-3 gap-3">
          <div><label class="label">Level</label><select v-model="nForm.level" class="input"><option>info</option><option>promo</option><option>warning</option></select></div>
          <div><label class="label">Starts</label><input v-model="nForm.startsAt" type="datetime-local" class="input" /></div>
          <div><label class="label">Ends</label><input v-model="nForm.endsAt" type="datetime-local" class="input" /></div>
        </div>
        <div><label class="label">Status</label><select v-model="nForm.status" class="input"><option>active</option><option>inactive</option></select></div>
        <div class="flex justify-end"><button class="btn-green">Save</button></div>
      </form>
    </Modal>
  </div>
</template>
