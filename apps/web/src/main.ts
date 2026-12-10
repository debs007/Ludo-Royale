import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { registerSW } from 'virtual:pwa-register';
import App from './App.vue';
import router from './router';
import './styles/main.css';

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.mount('#app');

registerSW({ immediate: true });

// Portrait-first: lock orientation where the platform allows it (installed PWA / TWA, fullscreen).
const lock = () => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> })?.lock?.('portrait').catch(() => undefined);
lock();
document.addEventListener('fullscreenchange', lock);

// Prevent pinch / double-tap zoom gestures from breaking the fixed game layout.
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });
