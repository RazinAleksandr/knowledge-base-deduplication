import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `base` is set by the GitHub Pages build (BASE_PATH=/<repo>/); local dev serves from /.
export default defineConfig({
  base: process.env.BASE_PATH || '/',
  plugins: [react()],
  build: { outDir: 'dist', chunkSizeWarningLimit: 3000 },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@huggingface/transformers'] },
  test: { environment: 'node', include: ['src/**/*.test.ts', 'cli/**/*.test.ts'] },
});
