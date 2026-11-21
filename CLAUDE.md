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
npm run curation:reconcile # only for a curation folder from before curation.db; scans re-key moved photos on their own now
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

**Client wall** (`src/client/src/features/wall/`) is where most of the complexity lives:
- `WallShell` orchestrates the wall. It picks between `SingleStreamWallView` (a looping/wrapping single stream) and `GroupedWallView` (album areas with signposts), and hosts the controls and `FocusedPhotoLightbox` modal.
- Rendering is Pixi-first. `PixiWallSurface`/`pixiScene.ts` draw the tiles and `WallCanvas` handles input. A DOM hit-target bridge keeps hover/click/tap working. `textureScheduler.ts` and `mediaSourceResolver.ts` pick derivative tiers.
- Layout is pure and unit-tested: `packer.ts`/`groupedPacker.ts`/`radialWall.ts` build the gapless and spaced packing, `galleryWall.ts` the framed wall (a gallery wall on a fine grid), `virtualization.ts`/`singleStreamRenderWindow.ts` handle windowing, and `dynamicLoading.ts` decides when to fetch the next page.
- Input and motion have hooks and pure math kept separate: `dragGesture.ts`, `dragMomentum.ts` + `usePanMomentum.ts` (wheel/drag inertia), `useTouchPinchZoom.ts` and `useRafCameraPublisher.ts`. Camera state lives in `src/client/src/state/camera.ts`.

Server data access goes through React Query hooks in `src/client/src/hooks/`, which wrap `src/client/src/api/`.

## Docs

- `docs/product/photo-wall-experience.md` is the behavior contract. Its full-viewport looping mosaic rules (adjoining album regions, bounded zoom-out) were approved on 2026-09-19 but aren't implemented yet; the plan is in commit `15f7ab7` under `specs/epics/e02-full-coverage-looping-mosaic/`.
- `docs/system/photo-library-source-and-runtime.md` covers the runtime and library-discovery constraints, `docs/runbooks/photo-wall-docker-lan.md` covers Docker/LAN operation, and `docs/glossary.md` defines the project's terms.
