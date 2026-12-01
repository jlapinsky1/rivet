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
        importScripts: ['sw-reload.js'],
        // Don't let the service worker intercept auth-sensitive routes
        navigateFallbackDenylist: [/^\/login/],
        runtimeCaching: [
          {
            // Let Stripe Connect calls bypass SW entirely (slow external API)
            urlPattern: /\/api\/stripe-/,
            handler: 'NetworkOnly',
          },
          {
            // NetworkFirst for other Netlify Function API calls
            urlPattern: /\/api\//,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-cache',
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 7, // 7 days
              },
              networkTimeoutSeconds: 10,
            },
          },
        ],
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
