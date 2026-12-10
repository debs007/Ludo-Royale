<script setup lang="ts">
import { onMounted, ref } from 'vue';
import Modal from '@/components/Modal.vue';
import { api, dt } from '@/api';
import { useSession } from '@/stores/session';

const s = useSession();
const admins = ref<any[]>([]);
const roles = ref<any[]>([]);
const perms = ref<Record<string, string>>({});
const aForm = ref<any>(null);
const rForm = ref<any>(null);
async function load() {
  const [a, r] = await Promise.all([api('/admins'), api('/roles')]);
  admins.value = a.items;
  roles.value = r.items;
  perms.value = r.permissions;
}
onMounted(load);
async function saveAdmin() {
  try {
    const { id, ...b } = aForm.value;
    if (id) await api(`/admins/${id}`, { method: 'PATCH', body: { name: b.name, roleId: b.roleId, status: b.status, password: b.password || undefined } });
    else await api('/admins', { body: b });
    s.toast('Saved');
    aForm.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  }
}
async function saveRole() {
  try {
    await api('/roles', { body: rForm.value });
    s.toast('Role saved');
    rForm.value = null;
    await load();
  } catch (e) {
    s.toast((e as Error).message, 'err');
  }
}
</script>

<template>
  <div>
    <div class="flex items-center gap-2"><h1 class="h1 flex-1">Admins</h1><button class="btn-primary" @click="aForm = { name: '', email: '', password: '', roleId: roles[0]?.id, status: 'active' }">+ Admin</button></div>
    <div class="card mt-3 overflow-x-auto">
      <table class="table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last login</th><th /></tr></thead>
        <tbody><tr v-for="a in admins" :key="a.id"><td>{{ a.name }}</td><td>{{ a.email }}</td><td>{{ a.role }}</td><td>{{ a.status }}</td><td>{{ dt(a.last_login_at) }}</td>
          <td class="text-right"><button class="btn-ghost px-2 py-1" @click="aForm = { id: a.id, name: a.name, email: a.email, roleId: a.role_id, status: a.status, password: '' }">Edit</button></td></tr></tbody>
      </table>
    </div>
    <div class="mt-8 flex items-center gap-2"><h1 class="h1 flex-1">Roles & permissions</h1><button class="btn-primary" @click="rForm = { name: '', description: '', permissions: [] }">+ Role</button></div>
    <div class="mt-3 grid gap-3 md:grid-cols-2">
      <div v-for="r in roles" :key="r.id" class="card p-4">
        <div class="flex items-center justify-between"><p class="font-display text-lg font-extrabold">{{ r.name }}</p><button v-if="r.name !== 'Super Admin'" class="btn-ghost px-2 py-1" @click="rForm = { id: r.id, name: r.name, description: r.description, permissions: [...r.permissions] }">Edit</button></div>
        <div class="mt-2 flex flex-wrap gap-1"><span v-for="p in r.permissions" :key="p" class="badge bg-forest/5 font-mono">{{ p }}</span></div>
      </div>
    </div>
    <Modal :open="Boolean(aForm)" :title="aForm?.id ? 'Edit admin' : 'New admin'" @close="aForm = null">
      <form v-if="aForm" class="grid gap-3" @submit.prevent="saveAdmin">
        <div><label class="label">Name</label><input v-model.trim="aForm.name" class="input" required /></div>
        <div v-if="!aForm.id"><label class="label">Email</label><input v-model.trim="aForm.email" type="email" class="input" required /></div>
        <div><label class="label">{{ aForm.id ? 'New password (optional)' : 'Password (min 10)' }}</label><input v-model="aForm.password" type="password" class="input" :required="!aForm.id" minlength="10" autocomplete="new-password" /></div>
        <div><label class="label">Role</label><select v-model.number="aForm.roleId" class="input"><option v-for="r in roles" :key="r.id" :value="r.id">{{ r.name }}</option></select></div>
        <div v-if="aForm.id"><label class="label">Status</label><select v-model="aForm.status" class="input"><option>active</option><option>disabled</option></select></div>
        <div class="flex justify-end"><button class="btn-green">Save</button></div>
      </form>
    </Modal>
    <Modal :open="Boolean(rForm)" title="Role" wide @close="rForm = null">
      <form v-if="rForm" class="grid gap-3" @submit.prevent="saveRole">
        <div class="grid grid-cols-2 gap-3"><div><label class="label">Name</label><input v-model.trim="rForm.name" class="input" required /></div><div><label class="label">Description</label><input v-model.trim="rForm.description" class="input" /></div></div>
        <div class="grid gap-1.5 sm:grid-cols-2">
          <label v-for="(desc, key) in perms" :key="key" class="flex items-start gap-2 rounded-lg bg-forest/5 p-2 text-sm"><input v-model="rForm.permissions" type="checkbox" :value="key" class="mt-0.5 accent-emerald" /><span><b class="font-mono text-xs">{{ key }}</b><br /><span class="text-forest/60">{{ desc }}</span></span></label>
        </div>
        <div class="flex justify-end"><button class="btn-green">Save role</button></div>
      </form>
    </Modal>
  </div>
</template>
