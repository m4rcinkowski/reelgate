import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist/public',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        landing: resolve(root, 'index.html'),
        parent: resolve(root, 'parent.html'),
        watch: resolve(root, 'w/index.html'),
      },
    },
  },
});
