# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Commands

```bash
npm run dev                # Fastify (tsx watch, :3001) + Vite client (:5176, proxies /api and /healthz to :3001)
npm run typecheck          # tsc -b across client/server/shared/test tsconfigs
npm test                   # vitest unit tests (src/**/*.test.ts, node env)
npx vitest run src/client/src/features/wall/__tests__/dragMomentum.test.ts   # one file
npx vitest run -t "name substring"                                            # by test name
npm run test:browser       # Playwright; webServer runs fixtures:generate + build + start on :5176
npx playwright test playwright/wheel-momentum.spec.ts --project=chromium-desktop   # one spec
npm run build && npm start # production build (dist/client + dist/server) and run
npm run curation:migrate   # dry run of the one-time JSON → curation.db import the server does on first start
npm run curation:reconcile # folders still on JSON only: re-key every path-keyed curation file after moving library folders (dry run; add -- --apply). With curation.db, scans do this on their own
npm run viz:packer         # packer visualizer on :5202: the framed wall step by step, seams and measures (library albums via VIZ_API, default :5200)
npm run report:packer      # the visualizer's measures over a fixed set of walls, with a score to compare packer changes by
```

- Playwright boots the real production server against `fixtures/library-smoke/` with a temp data dir. Set `PLAYWRIGHT_REUSE_EXISTING_SERVER=true` to reuse a running one. Mobile specs only run under the `chromium-mobile` project when they're listed in its `testMatch` in `playwright.config.ts`, so add new mobile specs there.
- `playwright/README.md` indexes which spec protects which behavior contract.
- Env config lives in `.env` (see `.env.example`). The key vars are `PHOTO_WALL_LIBRARY_ROOT`, `PHOTO_WALL_DATA_ROOT`, `PHOTO_WALL_PORT` and `PHOTO_WALL_SCAN_TOP_LEVEL_YEARS_ONLY`. They're validated in `src/server/config/env.ts`.

## Architecture

Single-package TypeScript app: `src/server` (Fastify), `src/client` (React + Vite, root `src/client`), and `src/shared` (zod schemas, types and API path constants with no side effects, imported by both sides). ESM throughout: relative imports use `.js` extensions, even from `.ts`/`.tsx` files.

**Server** (`src/server/index.ts` wires everything):
- `LibraryService` (`snapshots/`) validates the read-only library root and the writable data root, which must not overlap. It runs a recursive scan (`scanner/`) on startup and persists a snapshot under the data root. A rescan means a restart.
- `query/` applies year/folder filters and cursor pagination over the snapshot for `routes/photos.ts`.
- `DerivativeService` (`media/`) generates sharp-resized thumbnails in size tiers and caches them on disk under the data root. `routes/media.ts` serves them. The client asks for higher tiers as zoom increases.
- `CurationService` (`curation/`) holds the curator's actions and builds each role's catalog. State is in `curation.db` (`store.ts`): a photo registry gives every photo a permanent id (scans match moved files to it), and flags, frames, edits, review measures and album settings are keyed by it. `auth.ts` owns PINs and session tokens; `routes/curation-role.ts` is the only code that reads cookies.
- In production, `services/static-client.ts` serves `dist/client`.

**Client** (`src/client/src/`):
- `App.tsx` routes from `app/routes.ts`, a small hand-written parser for `/`, `/hall`, `/curate`, `/vip` and the `?s=` share link; every address-bar write goes through that module.
- `features/wall/` is where most of the complexity lives. `WallShell` is the composition root: hooks under `features/wall/shell/` (curator session, wall photos, focused-photo session, review, editor, share link, saved wall spot, ...) own the state and effects, and `WallShell` puts the wall, menus, `FocusedPhotoLightbox` and editor together. The wall picks between `SingleStreamWallView` (a looping/wrapping single stream) and `GroupedWallView` (album areas with signposts). `features/wall/intro/` is the three.js walk-in intro and the walk between galleries; `shell/useWalkthroughs.ts` starts them and holds an album pick until the walk lifts off the wall.
- Rendering is Pixi-first. `PixiWallSurface`/`pixiScene.ts` draw the tiles and `WallCanvas` handles input. A DOM hit-target bridge keeps hover/click/tap working. `textureScheduler.ts` and `lib/mediaSourceResolver.ts` pick derivative tiers.
- `features/layout/` is the pure layout core, unit-tested, with no React, Pixi or three.js: `packer.ts`/`groupedPacker.ts`/`radialWall.ts` build the gapless and spaced packing, `galleryWall.ts`/`spiralWall.ts` the framed wall (a gallery wall on a fine grid), `wallLayout.ts` picks the packer per spacing, plus frame geometry (`featuredFrames.ts`), the lift physics (`frameLift.ts`) and `wallMetrics.ts`. In `wall/`, `virtualization.ts`/`singleStreamRenderWindow.ts` handle windowing and `dynamicLoading.ts` decides when to fetch the next page.
- `lib/` holds helpers several features share: canvas frame drawing (`frameCanvas.ts`), wall-tile DOM lookup (`wallTiles.ts`), `zoomInput.ts`, `useCameraGlide.ts`, `FrameSides.tsx`.
- Input and motion have hooks and pure math kept separate: `dragGesture.ts`, `dragMomentum.ts` + `usePanMomentum.ts` (wheel/drag inertia), `useTouchPinchZoom.ts` and `useRafCameraPublisher.ts`. Camera state lives in `src/client/src/state/camera.ts`.
- Boundaries are checked by `src/client/src/__tests__/boundaries.test.ts`: features never import `api/`; `layout/` imports only itself and `src/shared`; only the composition root imports across features (so `modal` and `hall` never import `wall`); no feature cycles.

Server data access goes through React Query hooks in `src/client/src/hooks/`, which wrap `src/client/src/api/`; only `hooks/` calls `api/`.

## Docs

- `docs/product/photo-wall-experience.md` is the behavior contract. Its full-viewport looping mosaic rules (adjoining album regions, bounded zoom-out) were approved on 2026-09-19 but aren't implemented yet; the plan is in commit `15f7ab7` under `specs/epics/e02-full-coverage-looping-mosaic/`.
- `docs/system/photo-library-source-and-runtime.md` covers the runtime and library-discovery constraints, `docs/runbooks/photo-wall-docker-lan.md` covers Docker/LAN operation, and `docs/glossary.md` defines the project's terms.
