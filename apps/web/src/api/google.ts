/** Google Identity Services ("Sign in with Google") — returns an ID token the API verifies. */
interface GsiButtonOptions {
  type?: 'standard' | 'icon';
  theme?: 'outline' | 'filled_blue' | 'filled_black';
  size?: 'large' | 'medium' | 'small';
  text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
  shape?: 'rectangular' | 'pill' | 'circle' | 'square';
  logo_alignment?: 'left' | 'center';
  width?: number;
}
interface Gsi {
  accounts: {
    id: {
      initialize(o: { client_id: string; callback: (r: { credential: string }) => void; ux_mode?: 'popup' | 'redirect'; auto_select?: boolean; cancel_on_tap_outside?: boolean; itp_support?: boolean; use_fedcm_for_prompt?: boolean }): void;
      renderButton(el: HTMLElement, o: GsiButtonOptions): void;
      prompt(): void;
      disableAutoSelect(): void;
    };
  };
}
declare global {
  interface Window {
    google?: Gsi;
  }
}

let loading: Promise<Gsi> | null = null;

export function loadGoogle(): Promise<Gsi> {
  if (window.google?.accounts?.id) return Promise.resolve(window.google);
  loading ??= new Promise<Gsi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    s.onload = () => (window.google?.accounts?.id ? resolve(window.google) : reject(new Error('Google sign-in failed to initialise')));
    s.onerror = () => {
      loading = null;
      reject(new Error('Could not reach Google. Check your connection.'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

/** Renders the official Google button into `el`; `onCredential` receives the ID token. */
export async function renderGoogleButton(el: HTMLElement, clientId: string, onCredential: (credential: string) => void, opts: GsiButtonOptions = {}) {
  const g = await loadGoogle();
  g.accounts.id.initialize({ client_id: clientId, callback: (r) => onCredential(r.credential), ux_mode: 'popup', itp_support: true, use_fedcm_for_prompt: true });
  g.accounts.id.renderButton(el, { type: 'standard', theme: 'filled_blue', size: 'large', text: 'continue_with', shape: 'pill', logo_alignment: 'left', width: Math.min(320, el.clientWidth || 300), ...opts });
}

export function googleSignOut() {
  window.google?.accounts?.id?.disableAutoSelect();
}
