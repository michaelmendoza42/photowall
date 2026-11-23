# `src/client/`
Last edited: 2026-10-22
Status: Active
Related files: `../../README.md`, `../../docs/product/photo-wall-experience.md`, `../../docs/system/photo-library-source-and-runtime.md`

Current React + TypeScript + Vite frontend.

- `index.html` — Vite root document
- `src/main.tsx` — client entrypoint
- `src/App.tsx` — app shell wiring
- `src/app/` — React Query providers, shared app setup, and `routes.ts` (the route parser; the only place that writes the address bar)
- `src/api/` — HTTP client helpers for library, photo, curation and share routes
- `src/hooks/` — query hooks for library status/facets, photo pagination, curation and shares (the only callers of `src/api/`)
- `src/state/` — camera, filter, focused-photo, and layout state helpers
- `src/features/controls/` — album picker, share link and curator controls UI
- `src/features/editor/` — the curator's light photo editor: Pixi preview scene, crop frame overlay and pure crop math
- `src/features/modal/` — focused-photo lightbox adapter and related tests
- `src/features/layout/` — the pure layout core (packers, wall layout, album areas, frame geometry, lift physics, wall metrics), no React, Pixi or three.js
- `src/features/wall/` — `WallShell.tsx` (the composition root) and its hooks in `shell/`, `SingleStreamWallView.tsx`, `GroupedWallView.tsx`, the Pixi surface, the DOM hit-target bridge, hover/signpost logic, and related tests
- `src/lib/` — helpers several features share: canvas frame drawing, wall-tile DOM lookup, zoom input, camera glide, frame sides
- `src/styles/` — global app and wall styling

## Changelog

### 2026-06-10
- Clarified that the wall feature area now centers on one Pixi-first wall path with `SingleStreamWallView`, `GroupedWallView`, and `activeAlbumAreaCount` discoverability points instead of renderer-selection seams.
- Added schema metadata, clarified that the modal feature area now centers on the focused-photo lightbox adapter, and renamed the wall feature note away from obsolete renderer-seam wording.
