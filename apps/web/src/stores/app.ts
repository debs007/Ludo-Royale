import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/http';
import { onServer } from '@/api/socket';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error' | 'reward';
  text: string;
}
export interface Wallet {
  available: number;
  reserved: number;
}

export const useApp = defineStore('app', () => {
  const config = ref<any>(null);
  const wallet = ref<Wallet>({ available: 0, reserved: 0 });
  const unread = ref(0);
  const toasts = ref<Toast[]>([]);
  const lastPointsDelta = ref<{ amount: number; at: number } | null>(null);
  let seq = 0;

  function toast(text: string, kind: Toast['kind'] = 'info', ms = 2800) {
    const id = ++seq;
    toasts.value.push({ id, kind, text });
    setTimeout(() => (toasts.value = toasts.value.filter((t) => t.id !== id)), ms);
  }

  function setWallet(w: Wallet) {
    const delta = w.available - wallet.value.available;
    if (wallet.value.available && delta > 0) lastPointsDelta.value = { amount: delta, at: Date.now() };
    wallet.value = { available: w.available, reserved: w.reserved };
  }

  async function loadConfig() {
    config.value = await api('/config/public', { auth: false });
    return config.value;
  }

  function deviceId() {
    let id = localStorage.getItem('ludo.device');
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem('ludo.device', id);
    }
    return id;
  }

  onServer<Wallet>('wallet:updated', (w) => setWallet(w));
  onServer('notification:new', (n: { title: string; type: string }) => {
    unread.value++;
    toast(n.title, n.type === 'reward' ? 'reward' : 'info');
  });

  return { config, wallet, unread, toasts, lastPointsDelta, toast, setWallet, loadConfig, deviceId };
});
