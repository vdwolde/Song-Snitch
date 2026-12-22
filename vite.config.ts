import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Frontend dev server proxies /api, /auth, /callback and the /ws WebSocket to the
// Fastify backend. The backend port can be overridden with API_PORT.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // Phones reach the dev server only with BIND_LAN=1, as with the game server. Not `false`: Vite would
    // then listen on ::1 only, and the login redirect goes to 127.0.0.1.
    host: process.env.BIND_LAN === '1' ? true : '127.0.0.1',
    open: '/host',
    proxy: {
      '/api': `http://127.0.0.1:${process.env.API_PORT ?? 5178}`,
      '/auth': `http://127.0.0.1:${process.env.API_PORT ?? 5178}`,
      '/callback': `http://127.0.0.1:${process.env.API_PORT ?? 5178}`,
      '/ws': { target: `ws://127.0.0.1:${process.env.API_PORT ?? 5178}`, ws: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
