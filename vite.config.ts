/** Builds the app into dist/ for the home server, and for the iPhone when VITE_HOME_URL names the server's address. */
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy: { '/api': 'http://127.0.0.1:4496', '/files': 'http://127.0.0.1:4496' } },
  test: { environment: 'happy-dom', include: ['src/**/*.test.{ts,tsx}', 'server/**/*.test.ts'], globals: false },
})
