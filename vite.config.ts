import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'
import { releaseConfigGuard } from './scripts/release-config.ts'

export default defineConfig({
  plugins: [releaseConfigGuard(), react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  build: {
    sourcemap: false,
    // `dist/.vite/manifest.json` is the only reliable description of the real
    // boot graph: `src/main.tsx` awaits `import('./App')` and
    // `import('./config/firebase')` before the first render, so those dynamic
    // imports are boot-blocking and their chunk edges cannot be recovered from
    // the entry JS alone. scripts/check-boot-budget.mjs reads this file; without
    // it the guard cannot tell a pre-render await from a lazy route split.
    manifest: true,
    // Warn on chunks over 800kB so admin-bundle regressions surface again
    // (heavy chart pages are React.lazy code-split; initial load stays lean).
    chunkSizeWarningLimit: 800,
    rolldownOptions: {
      output: {
        // NOTE: there is deliberately no `vendor-charts` group here. Forcing
        // recharts/d3/decimal.js into one named chunk made the entry import
        // that chunk unconditionally, so ~430 kB (~121 kB gzipped) of charts
        // shipped on the first-paint path even though every chart page is
        // React.lazy. Letting rolldown split recharts by subpath instead keeps
        // it in the lazy chunks only: measured total JS is +0.15% (a handful of
        // small per-component chunks) for -121 kB gzipped at boot.
        advancedChunks: {
          groups: [
            // `firebase/app-check` is the ONLY Firebase product reached through
            // a dynamic import (`initAppCheck()` in src/config/firebase.ts).
            // The three products reached statically from that same module — app,
            // auth, firestore — cannot be kept off the boot path by any chunk
            // group, because `src/config/firebase.ts` itself is
            // fetched at boot and imports them statically. Splitting those three
            // per product was measured (2026-12): boot JS 441.3 -> 443.5 kB
            // gzip (worse, per-chunk gzip loses shared context), total JS
            // 842.8 -> 845.1 kB gzip, +5 chunks. They stay in one chunk.
            //
            // App Check is different: the broad `(firebase|@firebase)` test
            // silently hoisted app-check out of its lazy chunk into the boot
            // chunk, so every session parsed 14.2 kB it only needs once
            // `initAppCheck()` runs (and never needs on native, where App Check
            // goes through @capacitor-firebase/app-check). A higher-priority
            // group restores the lazy chunk: boot 445.8 -> 441.3 kB gzip.
            // `includeDependenciesRecursively: false` is REQUIRED — with the
            // default `true` the group swallows app/auth/firestore (its
            // dependencies) and the chunk lands back on the boot path.
            {
              name: 'vendor-firebase-app-check',
              priority: 10,
              includeDependenciesRecursively: false,
              test: /[\\/](firebase|@firebase)[\\/]app-check[\\/]/,
            },
            {
              name: 'vendor-firebase',
              test: /[\\/]node_modules[\\/](firebase|@firebase)[\\/]/,
            },
            // Highest priority: React internals (incl. react/jsx-runtime,
            // which motion/framer-motion import) belong to vendor-react,
            // never to vendor-motion. The old ordering let vendor-motion's
            // recursive dependency walk swallow jsx-runtime into the lazy
            // motion chunk, forcing admin routes to drag a second copy of
            // React's runtime (or duplicate it at boot).
            {
              name: 'vendor-react',
              priority: 20,
              test: /[\\/]node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/,
            },
            // motion/react re-exports framer-motion (motion-dom/motion-utils
            // under it). `includeDependenciesRecursively: false` is REQUIRED:
            // with the default `true` the group also swallows those packages'
            // dependencies — react/jsx-runtime above all — into this chunk.
            // Motion is imported only by lazy admin pages, so this chunk must
            // stay off the boot graph (checked by scripts/check-boot-budget.mjs).
            {
              name: 'vendor-motion',
              priority: 5,
              includeDependenciesRecursively: false,
              test: /[\\/]node_modules[\\/](motion|framer-motion|motion-dom|motion-utils)[\\/]/,
            },
            // Distinct stable chunk names for two otherwise-synthetic `dist`
            // chunks: @capacitor/core and sonner both produced `_dist-<hash>.js`,
            // colliding on the boot-budget guard's stable key (`dist.js`).
            // Explicit groups keep their identities stable across builds.
            {
              name: 'vendor-capacitor',
              priority: 4,
              includeDependenciesRecursively: false,
              test: /[\\/]node_modules[\\/]@capacitor[\\/]core[\\/]/,
            },
            {
              name: 'vendor-sonner',
              priority: 3,
              includeDependenciesRecursively: false,
              test: /[\\/]node_modules[\\/]sonner[\\/]/,
            },
            {
              name: 'vendor-icons',
              test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
            },
          ],
        },
      },
    },
    rollupOptions: {
      output: {
        // NOTE: vendor splitting lives in rolldownOptions.advancedChunks, the
        // block declared earlier in this file (the Rolldown-native API). This
        // manualChunks function is consulted only for ids that are NOT under
        // node_modules: every node_modules id returns undefined on the first
        // branch, so a vendor module can never be duplicated by both APIs. The
        // old manualChunks string returns for node_modules were silently
        // ignored, which duplicated recharts across chunks. This function only
        // owns admin page grouping.
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, '/')
          if (normalizedId.includes('node_modules')) {
            return undefined
          }
          if (normalizedId.includes('/src/admin/pages/petpooja')) {
            return 'admin-petpooja'
          }
          if (normalizedId.includes('/src/admin/pages/system')) {
            return 'admin-system'
          }
          if (
            normalizedId.includes('/src/admin/pages/marketing') ||
            normalizedId.includes('/src/admin/pages/AdminCampaigns') ||
            normalizedId.includes('/src/admin/pages/AdminCreateCampaign') ||
            normalizedId.includes('/src/admin/pages/AdminTemplates') ||
            normalizedId.includes('/src/admin/pages/AdminAutomation')
          ) {
            return 'admin-marketing'
          }
          if (
            normalizedId.includes('/src/admin/pages/AdminAnalytics') ||
            normalizedId.includes('/src/admin/pages/AdminCustomerAnalytics')
          ) {
            return 'admin-analytics'
          }
          if (
            normalizedId.includes('/src/admin/pages/AdminPayments') ||
            normalizedId.includes('/src/admin/pages/AdminPaymentDetails') ||
            normalizedId.includes('/src/admin/pages/AdminPaymentHealth') ||
            normalizedId.includes('/src/admin/pages/AdminRefunds') ||
            normalizedId.includes('/src/admin/pages/AdminReconciliation')
          ) {
            return 'admin-payments'
          }
          if (
            normalizedId.includes('/src/admin/pages/AdminCustomers') ||
            normalizedId.includes('/src/admin/pages/AdminCustomerProfile') ||
            normalizedId.includes('/src/admin/pages/AdminSegments')
          ) {
            return 'admin-customers'
          }
          if (normalizedId.includes('/src/admin/') || normalizedId.includes('/src/pages/admin/')) {
            return 'admin-core'
          }
        },
      },
    },
  },
})
