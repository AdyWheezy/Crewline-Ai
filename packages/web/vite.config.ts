import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Where `npm run dev` finds the server. The browser only ever talks to Vite, so cookies and the origin stay the same. */
const server = process.env.CREWLINE_SERVER ?? 'http://127.0.0.1:4700';

const changes = (file: string): string => fileURLToPath(new URL(`src/features/job/changes/${file}`, import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), tailwindcss()],
  resolve: {
    // The diff library brings hundreds of languages and themes, and a second highlighter. Only what Crewline uses goes in the package.
    alias: [
      { find: /^shiki\/langs$/, replacement: changes('languages.ts') },
      { find: /^(shiki\/(wasm|engine\/oniguruma)|@pierre\/(theming\/themes|highlights\/themes\/loader)|\.\/backends\/highlights\.js)$/, replacement: changes('unused.ts') },
    ],
  },
  worker: { format: 'es' },
  build: { target: 'es2023', manifest: true, sourcemap: false, assetsInlineLimit: 0 },
  server: {
    host: '127.0.0.1', port: Number(process.env.CREWLINE_WEB_PORT ?? 5173),
    // The short form would rewrite Host, and the server refuses a request whose Host and Origin differ.
    proxy: Object.fromEntries(['/api', '/auth', '/files', '/live'].map((at) => [at, { target: server, changeOrigin: false, ws: at === '/live' }])),
  },
});
