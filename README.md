# AniVora

AniVora (`com.anivora.app`) is a cross-platform streaming web and Android application built with React, TypeScript, Tailwind CSS, Vite, Express, Capacitor, and Firebase.

## Project Structure

- `src/` — React application source (views, components, services, hooks, styles, and localization)
- `server.ts` & `server/` — Express backend API and media/catalog proxy routes
- `public/` — Static web assets, PWA icons, and platform brand emblems (`public/assets/platforms/`)
- `android/` — Capacitor Android project (`com.anivora.app`)
- `.github/workflows/build-apk.yml` — Automated Android APK build and GitHub Release workflow

## Development

```bash
npm install
npm run dev
```

Copy `.env.example` to `.env` and configure any optional server-side environment variables before running locally.

## Build & Type Check

```bash
npm run lint
npm run build
```

Production builds output to `dist/` and sync web assets into `android/app/src/main/assets/public/`.
