import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'path';
import {defineConfig, Plugin} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

function optimizeOversizedBundledMedia(rootDir: string): void {
  try {
    const devBg = path.join(rootDir, 'public', 'media', 'developers-bg.mp4');
    if (fs.existsSync(devBg) && fs.statSync(devBg).size > 6_000_000) {
      const tmp = `${devBg}.tmp.mp4`;
      execFileSync('ffmpeg', [
        '-y',
        '-i',
        devBg,
        '-vf',
        "scale='min(540,iw)':-2,fps=24",
        '-c:v',
        'libx264',
        '-crf',
        '28',
        '-preset',
        'medium',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-c:a',
        'aac',
        '-b:a',
        '64k',
        '-loglevel',
        'error',
        tmp,
      ]);
      fs.renameSync(tmp, devBg);
    }
    const verGuide = path.join(rootDir, 'public', 'media', 'verification-guide.mp3');
    if (fs.existsSync(verGuide) && fs.statSync(verGuide).size > 350_000) {
      const tmp = `${verGuide}.tmp.mp3`;
      execFileSync('ffmpeg', [
        '-y',
        '-i',
        verGuide,
        '-ac',
        '1',
        '-b:a',
        '64k',
        '-loglevel',
        'error',
        tmp,
      ]);
      fs.renameSync(tmp, verGuide);
    }
    const bbBanner = path.join(
      rootDir,
      'src',
      'assets',
      'images',
      'bigg_boss_hero_banner_1794908674428.jpg'
    );
    if (fs.existsSync(bbBanner) && fs.statSync(bbBanner).size > 300_000) {
      const tmp = `${bbBanner}.tmp.jpg`;
      execFileSync('ffmpeg', [
        '-y',
        '-i',
        bbBanner,
        '-vf',
        "scale='min(1280,iw)':-2",
        '-q:v',
        '5',
        '-loglevel',
        'error',
        tmp,
      ]);
      fs.renameSync(tmp, bbBanner);
    }
    const bbPoster = path.join(
      rootDir,
      'src',
      'assets',
      'images',
      'bigg_boss_poster_art_1794908673368.jpg'
    );
    if (fs.existsSync(bbPoster) && fs.statSync(bbPoster).size > 250_000) {
      const tmp = `${bbPoster}.tmp.jpg`;
      execFileSync('ffmpeg', [
        '-y',
        '-i',
        bbPoster,
        '-vf',
        "scale='min(780,iw)':-2",
        '-q:v',
        '5',
        '-loglevel',
        'error',
        tmp,
      ]);
      fs.renameSync(tmp, bbPoster);
    }
  } catch {
    // ignore if ffmpeg is unavailable in environment
  }
}

function optimizeMediaAndSyncAndroid(): Plugin {
  const rootDir = path.resolve(import.meta.dirname || '.', '.');
  return {
    name: 'anivora-optimize-media-and-sync-android',
    buildStart() {
      optimizeOversizedBundledMedia(rootDir);
    },
    closeBundle() {
      const distDir = path.join(rootDir, 'dist');
      const androidPublicDir = path.join(
        rootDir,
        'android',
        'app',
        'src',
        'main',
        'assets',
        'public'
      );
      if (fs.existsSync(distDir) && fs.existsSync(path.dirname(androidPublicDir))) {
        try {
          fs.rmSync(androidPublicDir, {recursive: true, force: true});
          fs.cpSync(distDir, androidPublicDir, {recursive: true});
        } catch {
          // ignore sync error
        }
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      optimizeMediaAndSyncAndroid(),
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        filename: 'pwa-sw.js',
        includeAssets: [
          'favicon.ico',
          'apple-touch-icon.png',
          'icon.svg',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: 'AniVora - Premium Movie & Anime Streaming',
          short_name: 'AniVora',
          description: 'Stream full-length Hollywood, Bollywood, South Hindi Dubbed movies and anime series in HD.',
          theme_color: '#000000',
          background_color: '#000000',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          navigateFallbackDenylist: [/^\/__\//, /^\/api\//],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname || '.', '.'),
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
      minify: true,
      cssMinify: true,
      chunkSizeWarningLimit: 3200,
    },
    server: {
      // Controlled via DISABLE_HMR environment variable during automated builds.
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
