import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    vue(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'icons/*.png', 'avatars/*.svg', 'banners/*.svg'],
      manifest: {
        name: 'Ludo Royale',
        short_name: 'Ludo Royale',
        description: 'Premium 3D multiplayer Ludo — classic matches, bots and knockout tournaments',
        id: '/',
        start_url: '/?source=pwa',
        scope: '/',
        display: 'fullscreen',
        display_override: ['fullscreen', 'standalone'],
        orientation: 'portrait',
        background_color: '#FFFBEA',
        theme_color: '#FFD500',
        categories: ['games'],
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/socket\.io\//, /^\/uploads\//, /^\/admin(\/|$)/],
        // Never cache API responses: wallet and match data must always be fresh.
        runtimeCaching: [{ urlPattern: /\/uploads\//, handler: 'CacheFirst', options: { cacheName: 'uploads', expiration: { maxEntries: 200, maxAgeSeconds: 7 * 86400 } } }],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Use the engine's TypeScript source directly (same rules code as the server).
      '@ludo/engine': fileURLToPath(new URL('../../packages/engine/src/index.ts', import.meta.url)),
    },
  },
  server: {
    host: true,
    proxy: {
      '/api': 'http://localhost:4000',
      '/uploads': 'http://localhost:4000',
      '/socket.io': { target: 'http://localhost:4100', ws: true },
    },
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 900,
    rollupOptions: { output: { manualChunks: { vue: ['vue', 'vue-router', 'pinia'] } } },
  },
});
