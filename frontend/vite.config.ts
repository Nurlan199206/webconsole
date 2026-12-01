import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: { outDir: '../backend/web/dist', emptyOutDir: true, chunkSizeWarningLimit: 700 },
  server: {
    // Host is preserved so that the backend Origin check passes.
    proxy: { '/api': { target: 'http://127.0.0.1:9000', changeOrigin: false, ws: true } },
  },
})
