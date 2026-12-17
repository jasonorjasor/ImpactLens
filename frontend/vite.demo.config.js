import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The demo is a static page. Relative addresses let it live in a folder, as on GitHub Pages.
export default defineConfig({
  root: 'demo',
  base: './',
  plugins: [react()],
  build: { outDir: '../dist-demo', emptyOutDir: true },
})
