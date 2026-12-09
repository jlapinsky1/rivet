import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // Don't inject manifest into every HTML page - only /dispatch needs PWA
      // but vite-plugin-pwa injects globally; that's fine, non-dispatch pages ignore it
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
      workbox: {
        // Precache all build assets (app shell)
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff2}'],
        // Reload open home-screen windows when a new worker activates.
        // The file lives in public/ and is fetched when the worker installs.
        importScripts: [
          'https://clientcdn.pushengage.com/sdks/service-worker.js',
          'sw-reload.js',
        ],
        // Don't let the service worker intercept auth-sensitive or API routes
        navigateFallbackDenylist: [/^\/login/, /^\/api\//, /^\/quote/],
        runtimeCaching: [
          {
            urlPattern: ({ url, request }) => request.mode === 'navigate' && url.pathname.startsWith('/quote'),
            handler: 'NetworkOnly',
          },
        ],
        // No runtimeCaching for API calls - SW strips auth headers on re-fetch
        // Never cache Supabase auth requests
        navigateFallback: null,
      },
    }),
  ],
  build: {
    // react-snap bundles Chromium ~69; transpile modern syntax (e.g. ?.) for prerender
    target: 'es2015',
  },
})
