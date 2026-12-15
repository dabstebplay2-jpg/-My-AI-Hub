import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5173, strictPort: true, watch: { ignored: ['**/src-tauri/**','**/artifacts/**'] } },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        // Keep shared renderers cacheable while document readers and the workbench stay lazy.
        manualChunks(id) {
          if (/\/node_modules\/(react|react-dom|framer-motion|lucide-react)\//.test(id)) return 'ui';
          if (/\/node_modules\/(react-markdown|remark-[^/]+|rehype-[^/]+|unified|katex)\//.test(id)) return 'markdown';
          if (/\/node_modules\/(highlight\.js|lowlight|parse5|yaml)\//.test(id)) return 'parsers';
          if (id.includes('/src/core/research/')) return 'research';
        },
      },
    },
  },
});
