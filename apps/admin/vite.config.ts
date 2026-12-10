import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  // '/' when the admin panel has its own subdomain (admin.example.com). To serve it at https://<domain>/admin
  // instead (deploy/nginx/ludo.conf), build with ADMIN_BASE=/admin/.
  base: process.env.ADMIN_BASE || '/',
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 5174, proxy: { '/api': 'http://localhost:4000', '/uploads': 'http://localhost:4000', '/avatars': 'http://localhost:5173', '/banners': 'http://localhost:5173' } },
});
