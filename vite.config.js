import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'public',
      filename: 'sw.js',
      injectRegister: null,
      injectManifest: {
        injectionPoint: undefined,
        rollupFormat: 'iife',
      },
      manifest: {
        name: 'Rivet',
        short_name: 'Rivet',
        description: 'Better jobs. Better margins.',
        theme_color: '#142a20',
        background_color: '#142a20',
        display: 'standalone',
        start_url: '/admin',
        scope: '/',
        icons: [
          {
            src: '/pwa-icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
        ],
      },
    }),
  ],
  build: {
    // react-snap bundles Chromium ~69; transpile modern syntax (e.g. ?.) for prerender
    target: 'es2015',
  },
})
