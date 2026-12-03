# Playwright browser tests
Last edited: 2026-10-22
Status: Active
Related files: `../docs/product/photo-wall-experience.md`, `../docs/system/photo-library-source-and-runtime.md`, `../src/client/README.md`

Browser regression coverage for the wall interaction contract lives here.

## What this harness does

- regenerates the committed smoke fixtures before boot
- builds the client and server once per run
- starts the production-style Fastify app on `http://127.0.0.1:5176`
- points the app at `fixtures/library-wall` (the smoke library's albums with 160 photos, so the wall is several screens across)
- uses an isolated temporary data directory for each run
- saves screenshots on failure and retains traces on failure

## First-time setup

```bash
npx playwright install chromium
```

## Run the suite

```bash
npm run test:browser
```

## Artifacts

- HTML report: `playwright-report/`
- failure screenshots and traces: `test-results/playwright/`

## Protected browser contracts

- `wall-layout-modes.spec.ts` — protects the single-stream versus grouped wall-mode contract and the album-area diagnostics the shell exposes for that distinction
- `single-stream-wrap-continuity.spec.ts` — protects seamless wrap travel and verifies that the Pixi wall does not reinitialize during full-period travel
- `hover-cursor-pan.spec.ts` — protects the desktop hover slide: a partly off-screen (or larger-than-viewport) photo glides once until the cursor is at its center, not again while moving within it; fully visible photos never slide
- `focused-lightbox.spec.ts` — protects focused-photo open/close return and next/previous: each step shows a different photo, glides the wall until it is centered, and stepping reaches every photo once before returning to the start; clicking outside the photo closes it, clicking the photo does not; a sideways trackpad swipe steps once per swipe, also mid-tail, and pans instead while zoomed in; a reload comes back to the same wall spot and reopens the focused photo; the photo menu sits at the bottom right, starts closed, shows the photo details (a loose album name, no folder path, no location or curator buttons for guests), toggles with I, stays open while stepping, and Escape or a tap beside the photo closes only the menu
- `curation.spec.ts` — protects curation: albums start in storage, viewers' menus show no curator login, the curator unlocks with the PIN on the unlisted `/curate` page and puts albums on display, viewers see only those, hiding a photo moves it into its album's `_hidden` folder with undo, a light edit (square crop with a frame that stays put, brightness) shows on the photo while the file stays byte-identical and undo reverts it, perspective and lens correction (Auto loads its detector and reports what it did, the sliders save into the recipe, and the server serves the corrected photo with the file untouched), a share link reopens the same albums centered on the shared photo, starred photos form a Favorites album viewers can pick, a photo opened from Favorites names its source album and unstarring it there takes it off the wall with undo, private photos stay in place but never reach guests, the curator features one photo per album in a chosen frame (replacing one asks first, previewing it) and a wall opened afresh shows it framed at three quarters of the screen (nine tenths the short way when it and the screen are turned opposite ways), or bare in its own shape (no frame on the hover pop) when the curator turns off "Frame featured photos on walls without frames", the curator sets the default wall spacing (frames) and photo-view frames that guests start from, picks a photo's frame and mat, a framed photo pops on hover to half the photo view's size, Simple photo view opens the bare photo with no pick-up and is offered only on walls that pick photos up, and a guest switching spacing fades to black and back and is remembered until Use defaults, fancy frames are a separate group in the picker (Random fancy hangs a photo in one) and the curator's Random frames setting switches unpicked photos to them, the curator can preview the wall as a guest while keeping curator tools, can replay the walk-in intro from the curator menu again and again, and outside the review queue the curator's buttons (review ones included) wait in the photo menu until it's opened, then line up along the bottom. Runs its own server on port 5186 against a temp copy of the wall fixtures (reusing the build).
- `review.spec.ts` — protects review: only the curator gets the curator menu (a second round button), the scan measures nothing until its button is pressed and then measures every unprocessed photo once, flag mode (F) makes a click on the wall flag a photo instead of opening it, the review queue opens in the photo view with its position and flags, every curator button sits in the bottom bar with one "Processed · next" button, D marks a photo processed and steps on, an action (Make private) marks it processed without moving on, Finish on the last photo ends the review, the photo view's next button, → and a trackpad swipe mark a queued photo processed as they step on (going back marks nothing, next on the last photo ends the review), and "Hide processed photos" makes the wall ask for unprocessed photos only, remembered across a reload. Runs its own server on port 5206 against a temp copy of the wall fixtures (reusing the build).
- `frame-pick-up.spec.ts` — protects framed walls' pick-up: the hover pop is lifted by where the mouse came onto it (held point straight to its resting spot, the far side only ever coming forward, four solid sides, its spot left bare) and then leans toward the cursor, a click lifts the frame off the wall into the photo view (its spot left bare), next and the arrow keys bring the next frame straight in while the last flies back to the wall, closing hangs it back, and on a touch screen a tap lifts the frame and a swipe brings the next in within 400 ms, and reduced motion keeps the flat pop and plain photo view, framed; a click on a hovered frame carries it on from its hover pop with no animation frame where neither shows or the frame is empty. On a spaced wall an unframed photo's pop lifts the same way but flat (no tilt or lean), and a click picks it up into the photo view in the shape it hangs in on the wall. This motion is signed off as final (2026-11-20): don't weaken these tests
- `wall-hover-modal.spec.ts` — protects the hover pop (slight in-place lift with drop shadow, animating in for each photo while the previous settles back), click-vs-drag suppression, suppression while scrolling, and focused-photo return behavior
- `wall-sunlight.spec.ts` — protects the window light on spaced walls: its rays move with the wall as it pans, and scrolling up or down slides along a ray
- `photo-hall.spec.ts` — protects the photo hall at `/hall`: every photo is hung with the favorites split between the walls, clicking in captures the mouse, W walks down the hall on a rail down its middle (A and D don't move you sideways), walking back past the start comes in at the far end (the hall loops), Esc gives the mouse back, and the Ring shape is remembered across visits and walkable. Headless Chromium draws the 3D hall in software at a frame or two a second, so the hall specs have long time budgets.
- `photo-hall-touch.spec.ts` — protects the photo hall on touch screens (mobile project): tapping in starts walking, one-finger drag looks with the view following the finger, spreading two fingers walks forward and pinching steps back, and ✕ stops walking
- `wall-intro.spec.ts` — protects the walk-in intro: a first visit plays it and hands over to the 2D wall, it is remembered so it doesn't play again, a click skips it, and reduced motion and share links never see it. Every other spec starts as a returning visitor (intro already seen, gallery walks off) through `introSeen.ts`, set in `playwright.config.ts` and on contexts a spec opens itself.
- `wall-walk.spec.ts` — protects walking between galleries, the default album switch (the arc, its pace and the column distance are unit-tested in `introPath.test.ts`, the walls' pictures in `wallPicture.test.ts`): a browser with nothing saved walks, picking another album walks to it in 3D and the new wall takes over by itself, the walk stands still under a small "Loading…" until its photos are in and the note is gone once it moves, a click skips to the new wall, picking again before the new albums are placed walks to the latest pick while after that the picker waits, reduced motion switches straight away, and with the walk turned off in the browser picking fades to black and back with no walk.
- `album-picker.spec.ts` — protects the album-picker tree: one album at a time with no checkboxes until "Select multiple" is on, nested folders under top-level folders, a top-level pick selecting everything inside, the partial indicator after deselecting a nested folder (surviving reload), and no year chips or root editor in the menu
- `grouped-signposts.spec.ts` — protects grouped signpost reveal, glide, modal suppression, and grouped-selection persistence
- `zoom-detail-tiers.spec.ts` — protects zoom-aware derivative tiers: thumbnails at overview, then screen-resolution tiers (at 2× DPR) for on-screen photos when zoomed in, plus the focused view
- `media-diagnostics.spec.ts` — proves the real wall advances through browser texture stages, the server observes media outcomes, and neither diagnostic snapshot exposes media identifiers
- `mobile-wall-gestures.spec.ts` — protects tap-outside-to-close, swipe next/previous and pinch zoom/pan on the focused photo, mobile drag/fling: velocity-responsive glide, prompt slow-release stop, pause/reduced-motion/catch cancellation, no backward jitter while a fling settles, and tap-to-open
- `mobile-pinch-zoom.spec.ts` — protects touch pinch and zoom buttons, and that touch pinch and trackpad (ctrl/⌘-wheel) zoom pivot on the pinch point or cursor rather than the screen corner, including ⌘-wheel steps arriving faster than the wall redraws (CPU throttled) and steps past the zoom limit, which move nothing

## Changelog

### 2026-10-20
- The hover hand-off spec zooms out first so two photos fit fully on screen with the larger fixture tiles.
- Specs now run against `fixtures/library-wall` (160 photos in the smoke library's albums) so the radial wall is several screens across. Grouped completeness checks read the wall's laid-out photo count (`data-packed-photo-count`) because off-screen tiles are no longer mounted; the zoom-tier check accepts any on-screen photo reaching the sharp tier, since narrow tiles can rightly stay on thumbnails.

### 2026-10-19
- Added `album-picker.spec.ts`. Grouped specs now pick the `2024` top-level folder (which expands into child album areas) instead of the removed year chip, and expand it before picking nested folders.

### 2026-10-02
- Removed the Mosaic Lab entry-seam spec with the feature and corrected the harness port to `5176`.

### 2026-07-30
- Generalized the protected-contract index to include the Mosaic Lab browser seam alongside wall behavior.

### 2026-07-29

- Added the media-diagnostics browser proof to the protected-contract index.

### 2026-06-26

- Added the Mosaic Lab entry-seam spec to the protected browser-contract index.
- Clarified that browser coverage should preserve the wall-first Mosaic Lab framing rather than an old dashboard-first metaphor.

### 2026-06-10
- Converted this README to the repository documentation schema.
- Added a protected-contract index so future maintainers can find the Playwright specs that guard the Pixi-first wall and grouped-versus-single mode behavior.
