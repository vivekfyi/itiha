import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  build: {
    outDir: '../cli/dist',
    emptyOutDir: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      output: {
        entryFileNames: 'mcp-app-entry.js',
      },
    },
  },
});
