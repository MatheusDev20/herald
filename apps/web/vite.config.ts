import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  server: {
    // The browser only ever talks to one origin, so the session cookie works without CORS.
    proxy: {
      // The trailing slash matters: /api-keys is a page, not an API call.
      '^/api/': {
        target: loadEnv(mode, '.', 'API_').API_URL ?? 'http://127.0.0.1:3000',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
}));
