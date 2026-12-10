import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api, session, setExpiredHandler } from '@/api';

export interface AdminMe {
  adminId: number;
  name: string;
  email: string;
  role: string;
  permissions: string[];
}

export const useSession = defineStore('session', () => {
  const me = ref<AdminMe | null>(null);
  const toasts = ref<{ id: number; text: string; kind: 'ok' | 'err' }[]>([]);
  let n = 0;

  function toast(text: string, kind: 'ok' | 'err' = 'ok') {
    const id = ++n;
    toasts.value.push({ id, text, kind });
    setTimeout(() => (toasts.value = toasts.value.filter((t) => t.id !== id)), kind === 'err' ? 6000 : 3000);
  }
  const can = (perm: string) => Boolean(me.value?.permissions.includes(perm));

  async function login(email: string, password: string) {
    const r = await api('/auth/login', { body: { email, password } });
    session.set(r.token);
    me.value = r.admin;
  }
  async function restore() {
    if (!session.token) return false;
    try {
      me.value = await api('/me');
      return true;
    } catch {
      session.clear();
      return false;
    }
  }
  async function logout() {
    await api('/auth/logout', { method: 'POST', body: {} }).catch(() => undefined);
    session.clear();
    me.value = null;
  }
  setExpiredHandler(() => {
    session.clear();
    me.value = null;
    if (!location.pathname.startsWith('/login')) location.assign('/login');
  });
  return { me, toasts, toast, can, login, restore, logout };
});
