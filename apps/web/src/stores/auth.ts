import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { api, setSessionExpiredHandler, tokens } from '@/api/http';
import { googleSignOut } from '@/api/google';
import { connectSocket, disconnectSocket } from '@/api/socket';
import { useApp } from './app';

interface Session {
  accessToken: string;
  refreshToken: string;
}

export const useAuth = defineStore('auth', () => {
  const me = ref<any>(null);
  const signedIn = computed(() => Boolean(me.value));
  const app = useApp();

  async function adopt(s: Session) {
    tokens.set(s.accessToken, s.refreshToken);
    await fetchMe();
    connectSocket();
  }

  async function fetchMe() {
    me.value = await api('/me');
    app.setWallet(me.value.wallet);
    return me.value;
  }

  /** Restore a saved session on app start (splash). */
  async function restore() {
    if (!tokens.access && !tokens.refresh) return false;
    try {
      await fetchMe();
      connectSocket();
      return true;
    } catch {
      tokens.clear();
      return false;
    }
  }

  /** `credential` is the Google ID token from the Sign in with Google button. */
  const google = async (credential: string) => adopt(await api('/auth/google', { body: { credential, deviceId: app.deviceId() }, auth: false }));
  async function linkGoogle(credential: string) {
    await api('/auth/google/link', { body: { credential } });
    await fetchMe();
  }

  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST', body: {} });
    } catch {
      /* already expired */
    }
    googleSignOut();
    clear();
  }

  function clear() {
    tokens.clear();
    me.value = null;
    disconnectSocket();
  }

  setSessionExpiredHandler(() => {
    if (me.value) {
      clear();
      app.toast('Your session ended. Please sign in again.', 'error');
      window.location.assign('/auth');
    }
  });

  return { me, signedIn, restore, fetchMe, google, linkGoogle, logout };
});
