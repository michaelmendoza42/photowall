# photo-wall

A self-hosted web app that turns a photo library into a gallery wall you can wander. Point it at a folder of photos and it hangs them as framed prints on a big wall you pan and zoom around, one album at a time. Picking another album walks you down a glass-roofed hall to it in 3D.

Created by Michael Mendoza ([@michaelmendoza42](https://github.com/michaelmendoza42)). MIT licensed; see [LICENSE](LICENSE).

![Zooming and panning the photo wall: framed photos hung as a gallery wall](docs/images/wall-browse.webp)

Picking another album walks down the hall to it in 3D:

![Walking from one album's wall to another's down a hall under a glass vault](docs/images/wall-walk.webp)

## What it does

- **The wall.** Every photo in the chosen albums, hung as a gallery wall: framed, with mats and shadows, sized by importance, the album's featured photo in the middle and its favorites around it. It can also hang edge to edge or spaced apart without frames. Pan with a trackpad, mouse or finger, pinch or scroll to zoom; photos sharpen as you get closer.
- **Photos.** Click one and it lifts off the wall into a full view, with its details.
- **Albums.** Albums come straight from the library's folders. A menu picks which ones are on the wall.
- **Curation.** A curator, behind a PIN, picks which albums visitors see, the featured photo and favorites, and frames. They can make photos private (shown only to guests with a VIP PIN), hide photos without deleting them, and straighten, crop and color-correct photos without touching the originals. A review queue flags photos with faces or crooked horizons.
- **Share links.** A short link opens the same albums at the same spot on the wall.
- **The hall.** `/hall` is a walkable 3D hallway hung with the same photos.

It's built for a home network: Docker-run, reading the library from a folder on the host.

## Running it

Local development (Vite and Fastify, with hot reload):

```bash
npm install
cp .env.example .env   # then set PHOTO_WALL_HOST_LIBRARY_PATH to your photo library
npm run dev            # the app on :5176
```

In Docker (a local preview of the production image, on :8093):

```bash
cp .env.example .env   # then set PHOTO_WALL_HOST_LIBRARY_PATH
mkdir -p .photo-wall-data-local
docker compose up -d --build
```

The container reads the library from `/photos` and keeps its cache in `/data` and curation settings in `/curation`. Setup, the curator PIN and troubleshooting are in the [Docker runbook](docs/runbooks/photo-wall-docker-lan.md).

Production here is a Portainer stack that deploys when `main` is pushed from the host; see `AGENTS.md`, "Production deploy".

## Code

A single TypeScript app: `src/client` (React, with Pixi for the wall and three.js for the 3D), `src/server` (Fastify: library scanning, resized copies of photos, curation), `src/shared` (types and API contracts). `npm test` runs the unit tests, `npm run test:browser` the Playwright tests.

## Docs

- [`docs/product/photo-wall-experience.md`](docs/product/photo-wall-experience.md): how the app behaves, and why
- [`docs/system/photo-library-source-and-runtime.md`](docs/system/photo-library-source-and-runtime.md): the runtime and how the library is read
- [`docs/runbooks/photo-wall-docker-lan.md`](docs/runbooks/photo-wall-docker-lan.md): running it in Docker, and troubleshooting
- [`docs/glossary.md`](docs/glossary.md): the project's terms
- `CLAUDE.md` and `AGENTS.md`: commands, architecture and rules for coding agents
