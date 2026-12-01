// The packer visualizer: runs the real wall layout on synthetic or library
// photos and draws it, step by step, with its seams and measures. See
// vite.config.ts for how it's served.
import type { PhotoQueryRecord } from '../../src/shared/api/photos.js';
import type { WallSpacing } from '../../src/shared/api/curation.js';
import { mediaResourcePath } from '../../src/shared/api/media.js';
import type { DecisionOption, GalleryTraceEvent } from '../../src/client/src/features/layout/galleryWall.js';
import { galleryMouldingRatio } from '../../src/client/src/features/layout/featuredFrames.js';
import { galleryFrameGeometry } from '../../src/client/src/features/layout/wallSpacing.js';
import type { PackedTile } from '../../src/client/src/features/layout/packer.js';
import { buildWallLayout, featuredBoxSide, type WallLayout } from '../../src/client/src/features/layout/wallLayout.js';
import { measureWall, type Seam } from '../../src/client/src/features/layout/wallMetrics.js';
import { computeWorldWidth, WORLD_WIDTH_MIN } from '../../src/client/src/features/layout/worldWidth.js';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('canvas');
const context = canvas.getContext('2d')!;
const stage = $<HTMLDivElement>('stage');

/** How each frame came to be chosen, and the colour it's drawn in. */
const VIA_COLOURS: Record<string, string> = {
  'choice-strict': '#6b7280',
  'choice-near': '#2bb3a3',
  'choice-loose': '#f08c3a',
  'room-large': '#e2b23c',
  'room-favorite': '#f3dd6b',
  repeat: '#8e6fd1',
  featured: '#e2483d',
};
const VIA_LABELS: Record<string, string> = {
  'choice-strict': 'Ordinary pick',
  'choice-near': 'Pick near featured',
  'choice-loose': 'Last-resort pick',
  'room-large': 'Room made (two columns)',
  'room-favorite': 'Room made (favorite)',
  repeat: 'Repeat',
  featured: 'Featured',
};

interface Frame {
  id: number;
  order: number;
  x: number;
  y: number;
  width: number;
  height: number;
  natural: number;
  photoId: string;
  starred: boolean;
  large: boolean;
  repeat: boolean;
  via: string;
  sweep: string;
  history: string[];
}

interface Run {
  photos: PhotoQueryRecord[];
  layout: WallLayout;
  events: GalleryTraceEvent[];
  /** Steps: the index into `events` of each decision. */
  steps: number[];
  /** The step that hung each frame, by frame id. */
  stepOf: Map<number, number>;
  seams: Seam[];
  holes: ReturnType<typeof measureWall>['holeBoxes'];
  columnWidth: number;
  ms: number;
}

let run: Run | null = null;
let view = { x: 0, y: 0, scale: 0.1 };
let selected: number | null = null;
/** The option row the pointer is over in the decision table. */
let highlighted: number | null = null;
let shownStep = -1;
const images = new Map<string, HTMLImageElement>();

// Photos -------------------------------------------------------------------

function syntheticPhotos(count: number, favoriteEvery: number, seed: number, featured: boolean): PhotoQueryRecord[] {
  return Array.from({ length: count }, (_, index) => {
    const r = (index * seed) % 100;
    const [width, height] = r < 62 ? [6000, 4000] : r < 92 ? [4000, 6000] : r < 97 ? [3000, 3000] : [6000, 2000];
    return {
      ...(favoriteEvery > 0 && index % favoriteEvery === 0 ? { starred: true } : {}),
      ...(featured && index === 1 ? { featured: true } : {}),
      id: `p${index}`,
      relativePath: `synthetic/${index}.jpg`,
      directoryPath: 'synthetic',
      filename: `${index}.jpg`,
      width,
      height,
      aspectRatio: width / height,
      fileSize: 1,
      mtimeMs: 0,
      year: 2024,
      yearSource: 'top-level',
    };
  });
}

async function libraryPhotos(folders: string[]): Promise<PhotoQueryRecord[]> {
  const photos: PhotoQueryRecord[] = [];
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({ limit: '1000' });
    for (const folder of folders) params.append('folder', folder);
    if (cursor) params.set('cursor', cursor);
    const response = await fetch(`/api/photos?${params}`);
    const body = (await response.json()) as { photos: PhotoQueryRecord[]; nextCursor: string | null };
    photos.push(...body.photos);
    cursor = body.nextCursor;
  } while (cursor);
  return photos;
}

async function loadFolders(): Promise<void> {
  try {
    const response = await fetch('/api/library/facets');
    const body = (await response.json()) as { folders: Array<{ path: string; depth: number; photoCount: number }> };
    const select = $<HTMLSelectElement>('folders');
    select.innerHTML = '';
    for (const folder of body.folders.filter((f) => f.depth > 0 && f.depth <= 3 && !f.path.includes('_hidden'))) {
      const option = document.createElement('option');
      option.value = folder.path;
      option.textContent = `${'  '.repeat(folder.depth - 1)}${folder.path.split('/').pop()} (${folder.photoCount})`;
      select.append(option);
    }
  } catch {
    $('status').textContent = 'No library server reachable: synthetic photos only.';
  }
}

// Layout -------------------------------------------------------------------

async function layOut(): Promise<void> {
  const [vw] = $<HTMLSelectElement>('screen').value.split('x').map(Number) as [number, number?];
  const spacing = $<HTMLSelectElement>('spacing').value as WallSpacing;
  const source = $<HTMLSelectElement>('source').value;
  $('status').textContent = 'Loading photos…';
  const photos =
    source === 'library'
      ? await libraryPhotos(Array.from($<HTMLSelectElement>('folders').selectedOptions).map((o) => o.value))
      : syntheticPhotos(
          Number($<HTMLInputElement>('count').value),
          Number($<HTMLInputElement>('favEvery').value),
          Number($<HTMLInputElement>('seed').value),
          $<HTMLInputElement>('synthFeatured').checked,
        );
  if (photos.length === 0) {
    $('status').textContent = 'No photos: pick one or more albums.';
    return;
  }
  // Reference width from the screen; the featured photo's box as the wall
  // sizes it (featuredBoxSide), whatever the screen.
  const referenceWidth = Math.max(WORLD_WIDTH_MIN, Math.ceil(computeWorldWidth(vw) / 50) * 50);
  const box = { width: featuredBoxSide(referenceWidth), height: featuredBoxSide(referenceWidth) };
  const featuredPhotoIds = new Set(photos.filter((photo) => photo.featured).map((photo) => photo.id));
  const events: GalleryTraceEvent[] = [];
  const started = performance.now();
  const layout = buildWallLayout({
    photos,
    referenceWidth,
    featuredBox: box,
    featuredPhotoIds,
    spacing,
    framedPacker: $<HTMLSelectElement>('packer').value as 'gallery' | 'spiral',
    trace: (event) => events.push(event),
  });
  const ms = performance.now() - started;
  const columnWidth = (referenceWidth * 0.75) / 5;
  const tiles = layout.rows.flatMap((r) => r.tiles);
  const metrics = measureWall(tiles, {
    columnWidth,
    gap: layout.gap,
    featuredPhotoIds: layout.featuredPhotoIds,
    photos,
    seamLimit: Number($<HTMLInputElement>('seamLimit').value),
  });
  const steps: number[] = [];
  const stepOf = new Map<number, number>();
  events.forEach((event, index) => {
    if (event.type === 'decision') steps.push(index);
    if (event.type === 'hang') stepOf.set(event.id, steps.length);
  });
  run = { photos, layout, events, steps, stepOf, seams: metrics.seams, holes: metrics.holeBoxes, columnWidth, ms };
  highlighted = null;
  $('time').textContent = `${ms.toFixed(0)} ms`;
  $('status').textContent = `${photos.length} photos, ${tiles.length} tiles${spacing === 'framed' ? '' : ' (steps and colours: frames only)'}`;
  const slider = $<HTMLInputElement>('step');
  slider.max = String(steps.length);
  slider.value = String(steps.length);
  showMetrics(metrics);
  fit();
  draw();
}

/** The frames (and bare wall) as of a step, from the trace. */
function replay(upTo: number): { frames: Map<number, Frame>; bare: GalleryTraceEvent[]; stretched: Set<number> } {
  const frames = new Map<number, Frame>();
  const bare: GalleryTraceEvent[] = [];
  const stretched = new Set<number>();
  if (!run) return { frames, bare, stretched };
  // Through step `upTo`: its decision and what it did, up to the next decision.
  const end = upTo >= run.steps.length ? run.events.length : run.steps[upTo] ?? 0;
  let order = 0;
  for (let index = 0; index < end; index += 1) {
    const event = run.events[index]!;
    if (event.type === 'hang') {
      frames.set(event.id, {
        ...event,
        order: order++,
        history: [`hung by ${event.via} (${event.sweep} sweep), ${(event.width / run.columnWidth).toFixed(2)}×${(event.height / run.columnWidth).toFixed(2)} cols, own height ${(event.natural / run.columnWidth).toFixed(2)}`],
      });
    } else if (event.type === 'resize') {
      const frame = frames.get(event.id);
      if (frame) {
        frame.history.push(`stretched (${event.why}) ${(frame.height / run.columnWidth).toFixed(2)} → ${(event.height / run.columnWidth).toFixed(2)} cols`);
        frame.y = event.y;
        frame.height = event.height;
        stretched.add(event.id);
      }
    } else if (event.type === 'bare') {
      bare.push(event);
    }
  }
  return { frames, bare, stretched };
}

// Drawing ------------------------------------------------------------------

function fit(): void {
  if (!run) return;
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  canvas.width = width * devicePixelRatio;
  canvas.height = height * devicePixelRatio;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const scale = Math.min(width / run.layout.worldWidth, height / run.layout.contentHeight) * 0.96;
  view = {
    scale,
    x: (width - run.layout.worldWidth * scale) / 2,
    y: (height - run.layout.contentHeight * scale) / 2,
  };
}

function draw(): void {
  if (!run) return;
  const step = Number($<HTMLInputElement>('step').value);
  $('stepLabel').textContent = ` ${step} / ${run.steps.length}`;
  if (step !== shownStep) {
    shownStep = step;
    showDecision(step);
    follow(step);
  }
  const dpr = devicePixelRatio;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.fillStyle = '#e9e1d0';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.setTransform(dpr * view.scale, 0, 0, dpr * view.scale, dpr * view.x, dpr * view.y);
  const { layout } = run;
  const gap = layout.gap;
  const showVia = $<HTMLInputElement>('showVia').checked;
  const showMats = $<HTMLInputElement>('showMats').checked;
  const showImages = $<HTMLInputElement>('showImages').checked && $<HTMLSelectElement>('source').value === 'library';
  const traced = run.steps.length > 0;
  const byId = new Map(run.photos.map((photo) => [photo.id, photo]));
  const px = 1 / view.scale;

  // The wall's extent.
  context.strokeStyle = '#a99b80';
  context.lineWidth = 2 * px;
  context.strokeRect(0, 0, layout.worldWidth, layout.contentHeight);

  const tiles: Array<PackedTile & { frame?: Frame }> = [];
  let bare: GalleryTraceEvent[] = [];
  let stretched = new Set<number>();
  if (traced) {
    const state = replay(step);
    bare = state.bare;
    stretched = state.stretched;
    for (const frame of state.frames.values()) {
      tiles.push({
        photoId: frame.photoId,
        x: frame.x + gap / 2,
        y: frame.y + gap / 2,
        width: frame.width - gap,
        height: frame.height - gap,
        sourceWidth: 0,
        sourceHeight: 0,
        lane: 0,
        mosaic: 0,
        frame,
      });
    }
    // Featured photos are placed before frames hang around them.
    for (const tile of layout.rows.flatMap((r) => r.tiles)) {
      if (layout.featuredPhotoIds.has(tile.photoId)) tiles.push(tile);
    }
  } else {
    tiles.push(...layout.rows.flatMap((r) => r.tiles));
  }

  for (const tile of tiles) {
    const frame = tile.frame;
    const featured = layout.featuredPhotoIds.has(tile.photoId) && !frame;
    const via = featured ? 'featured' : frame?.repeat ? 'repeat' : frame?.via ?? 'choice-strict';
    context.fillStyle = showVia ? VIA_COLOURS[via] ?? '#6b7280' : featured ? VIA_COLOURS.featured! : '#5d6470';
    context.fillRect(tile.x, tile.y, tile.width, tile.height);
    const photo = byId.get(tile.photoId);
    if (photo && (showMats || showImages)) {
      // The photo, uncropped and centered: what's left over is mat.
      const aspect = photo.width / Math.max(1, photo.height);
      const inset = Math.min(tile.width, tile.height) * 0.12;
      const room = { w: tile.width - 2 * inset, h: tile.height - 2 * inset };
      const w = Math.min(room.w, room.h * aspect);
      const h = w / aspect;
      const x = tile.x + (tile.width - w) / 2;
      const y = tile.y + (tile.height - h) / 2;
      const image = showImages ? thumbnail(photo) : null;
      if (image?.complete && image.naturalWidth > 0) context.drawImage(image, x, y, w, h);
      else {
        context.fillStyle = 'rgba(255,255,255,0.28)';
        context.fillRect(x, y, w, h);
      }
    }
    if (photo?.starred && !featured) {
      context.strokeStyle = '#ffd34d';
      context.lineWidth = 3 * px;
      context.strokeRect(tile.x, tile.y, tile.width, tile.height);
    }
    if (frame && stretched.has(frame.id) && $<HTMLInputElement>('showBare').checked) {
      context.strokeStyle = '#ff7ad9';
      context.setLineDash([6 * px, 4 * px]);
      context.lineWidth = 2 * px;
      context.strokeRect(tile.x + 3 * px, tile.y + 3 * px, tile.width - 6 * px, tile.height - 6 * px);
      context.setLineDash([]);
    }
    if (frame && frame.id === selected) {
      context.strokeStyle = '#ffffff';
      context.lineWidth = 4 * px;
      context.strokeRect(tile.x, tile.y, tile.width, tile.height);
    }
    if (frame && $<HTMLInputElement>('showOrder').checked) {
      context.fillStyle = '#ffffff';
      context.font = `${12 * px}px system-ui`;
      context.fillText(String(frame.order), tile.x + 4 * px, tile.y + 14 * px);
    }
  }

  if ($<HTMLInputElement>('showBare').checked) {
    context.fillStyle = 'rgba(255, 60, 160, 0.35)';
    for (const event of bare) if (event.type === 'bare') context.fillRect(event.x, event.y, event.width, event.height);
    // Bare patches in the finished wall, outlined.
    context.strokeStyle = '#ff2d95';
    context.lineWidth = 3 * px;
    context.setLineDash([8 * px, 5 * px]);
    for (const hole of run.holes) context.strokeRect(hole.x, hole.y, hole.width, hole.height);
    context.setLineDash([]);
  }

  if ($<HTMLInputElement>('showEdge').checked) {
    const edge = run.events.find((event) => event.type === 'edge');
    if (edge?.type === 'edge') {
      context.strokeStyle = '#2f7cff';
      context.lineWidth = 2 * px;
      context.beginPath();
      edge.tops.forEach((top, column) => {
        const x = column * edge.cellWidth;
        if (column === 0) context.moveTo(x, top);
        else context.lineTo(x, top);
        context.lineTo(x + edge.cellWidth, top);
      });
      context.stroke();
    }
  }

  // This step's decision: the stretch being filled and the best options.
  const decision = currentDecision(step);
  if (decision && step < run.steps.length) {
    context.fillStyle = 'rgba(40, 220, 255, 0.9)';
    context.fillRect(decision.stretch.x, decision.stretch.y - 4 * px, decision.stretch.width, 8 * px);
    decision.options.slice(0, 6).forEach((option, rank) => {
      const chosen = option.chosen === true;
      const hot = highlighted === rank;
      context.strokeStyle = chosen ? '#ffffff' : hot ? '#28dcff' : 'rgba(40, 220, 255, 0.7)';
      context.lineWidth = (chosen || hot ? 4 : 2) * px;
      context.setLineDash(chosen ? [] : [8 * px, 5 * px]);
      context.strokeRect(option.x + gap / 2, option.y + gap / 2, option.width - gap, option.height - gap);
      context.setLineDash([]);
      context.fillStyle = chosen ? '#ffffff' : '#28dcff';
      context.font = `bold ${14 * px}px system-ui`;
      context.fillText(`#${rank + 1}`, option.x + gap / 2 + 4 * px, option.y + gap / 2 + 16 * px);
    });
  }

  if ($<HTMLInputElement>('showSeams').checked && step >= run.steps.length) {
    const limit = Number($<HTMLInputElement>('seamLimit').value);
    for (const seam of run.seams) {
      if (seam.columns <= limit) break;
      const severity = Math.min(1, (seam.columns - limit) / 4);
      context.strokeStyle = `rgba(255, ${Math.round(160 - 140 * severity)}, 40, 0.95)`;
      context.lineWidth = (3 + 5 * severity) * px;
      context.beginPath();
      if (seam.axis === 'vertical') {
        context.moveTo(seam.at, seam.from);
        context.lineTo(seam.at, seam.to);
      } else {
        context.moveTo(seam.from, seam.at);
        context.lineTo(seam.to, seam.at);
      }
      context.stroke();
      context.fillStyle = '#111';
      context.font = `bold ${13 * px}px system-ui`;
      const label = seam.columns.toFixed(1);
      const [lx, ly] = seam.axis === 'vertical' ? [seam.at + 4 * px, (seam.from + seam.to) / 2] : [(seam.from + seam.to) / 2, seam.at - 4 * px];
      context.fillText(label, lx, ly);
    }
  }
}

/** Zoom in on the step under way, about eight columns of wall around it. */
function follow(step: number): void {
  const decision = currentDecision(step);
  if (!run || !decision || !$<HTMLInputElement>('follow').checked || step >= run.steps.length) return;
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  view.scale = Math.min(width, height) / (run.columnWidth * 8);
  view.x = width / 2 - (decision.stretch.x + decision.stretch.width / 2) * view.scale;
  view.y = height / 2 - decision.stretch.y * view.scale;
}

function currentDecision(step: number): Extract<GalleryTraceEvent, { type: 'decision' }> | null {
  if (!run || step < 1) return null;
  const event = run.events[run.steps[step - 1]!];
  return event?.type === 'decision' ? event : null;
}

/** The mat around a photo in a frame of `option`'s size, each side as a share of the photo's shorter side. */
function mats(option: DecisionOption, photo: PhotoQueryRecord, gap: number): string {
  const tile = { x: 0, y: 0, width: option.width - gap, height: option.height - gap };
  const { photo: rect, moulding } = galleryFrameGeometry(tile, photo, galleryMouldingRatio('walnut'), 'frame');
  const short = Math.min(rect.width, rect.height);
  const side = (value: number) => `${Math.round((100 * value) / short)}%`;
  const sides = [rect.x - moulding, tile.width - rect.x - rect.width - moulding, rect.y - moulding, tile.height - rect.y - rect.height - moulding];
  return `mat L ${side(sides[0]!)} R ${side(sides[1]!)} T ${side(sides[2]!)} B ${side(sides[3]!)}`;
}

function showDecision(step: number): void {
  const panel = $('decision');
  const decision = currentDecision(step);
  if (!run || !decision) {
    panel.textContent = step >= (run?.steps.length ?? 0) ? 'The finished wall. Step back to see each decision.' : 'Step through the wall to see each decision.';
    return;
  }
  const byId = new Map(run.photos.map((photo) => [photo.id, photo]));
  const cols = (px: number) => (px / run!.columnWidth).toFixed(2);
  const library = $<HTMLSelectElement>('source').value === 'library';
  const rows = decision.options
    .map((option, rank) => {
      const photo = byId.get(option.photoId);
      const aspect = photo ? (photo.width / photo.height).toFixed(2) : '?';
      const picture = library && photo ? `<img src="${mediaResourcePath(photo.id, 'thumb')}" alt="">` : '';
      const parts = Object.entries(option.parts)
        .filter(([, value]) => Math.abs(value) > 0.005)
        .map(([name, value]) => `${name} ${value > 0 ? '+' : ''}${value.toFixed(1)}`)
        .join(' · ');
      return (
        `<tr class="option${option.chosen ? ' chosen' : ''}" data-rank="${rank}">` +
        `<td>#${rank + 1}</td><td>${picture} ${photo?.starred ? '★' : ''}${aspect}</td>` +
        `<td>${cols(option.width)}×${cols(option.height)}</td><td>${cols(option.natural)}</td>` +
        `<td>${option.tried}</td><td>${option.score.toFixed(1)}</td></tr>` +
        `<tr class="parts"><td></td><td colspan="5">${option.from} line, ${option.offset} down · ${option.mode} pass · ${photo ? mats(option, photo, run!.layout.gap) : ''}<br>${parts || 'no penalties'}</td></tr>`
      );
    })
    .join('');
  const rejected = Object.entries(decision.rejected)
    .sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => `${reason}: ${count}`)
    .join('<br>');
  panel.innerHTML =
    `<div class="outcome">${decision.outcome}</div>` +
    `<div style="color: var(--muted)">${decision.sweep} sweep · stretch ${cols(decision.stretch.width)} cols wide · ${decision.optionCount} options scored</div>` +
    (rows
      ? `<table><tr><th></th><th>photo (aspect)</th><th>frame (cols)</th><th>own h</th><th>height</th><th>score</th></tr>${rows}</table>`
      : '') +
    (rejected ? `<div class="rejected">Thrown out before scoring:<br>${rejected}</div>` : '');
  for (const row of Array.from(panel.querySelectorAll<HTMLTableRowElement>('tr.option'))) {
    row.addEventListener('mouseenter', () => {
      highlighted = Number(row.dataset['rank']);
      draw();
    });
    row.addEventListener('mouseleave', () => {
      highlighted = null;
      draw();
    });
  }
}

function thumbnail(photo: PhotoQueryRecord): HTMLImageElement {
  let image = images.get(photo.id);
  if (!image) {
    image = new Image();
    image.onload = () => requestAnimationFrame(draw);
    image.src = mediaResourcePath(photo.id, 'thumb');
    images.set(photo.id, image);
  }
  return image;
}

function showMetrics(metrics: ReturnType<typeof measureWall>): void {
  const limit = Number($<HTMLInputElement>('seamLimit').value);
  const pct = (value: number | null) => (value === null ? '—' : `${(value * 100).toFixed(0)}%`);
  const num = (value: number | null, digits = 2) => (value === null ? '—' : value.toFixed(digits));
  const flag = (bad: boolean, warn = false) => (bad ? 'bad' : warn ? 'warn' : '');
  const counts = new Map<string, number>();
  let resizes = 0;
  let bare = 0;
  for (const event of run?.events ?? []) {
    if (event.type === 'hang') counts.set(event.repeat ? 'repeat' : event.via, (counts.get(event.repeat ? 'repeat' : event.via) ?? 0) + 1);
    if (event.type === 'resize') resizes += 1;
    if (event.type === 'bare') bare += 1;
  }
  const rows: Array<[string, string, string?]> = [
    ['Longest vertical seam', `${num(metrics.longestVertical, 1)} cols`, flag(metrics.longestVertical > 2 * limit, metrics.longestVertical > limit)],
    ['Longest horizontal seam', `${num(metrics.longestHorizontal, 1)} cols`, flag(metrics.longestHorizontal > 2 * limit, metrics.longestHorizontal > limit)],
    [`Seams over ${limit} cols / 100 photos`, num(metrics.seamsOverLimit, 1)],
    ['Biggest bare patch', `${num(metrics.largestHole)} sq cols`, flag(metrics.largestHole > 0.5, metrics.largestHole > 0.2)],
    ['Bare patches / 100 photos', num(metrics.holes, 1), flag(metrics.holes > 2, metrics.holes > 0.5)],
    ['Favorites: median nearness', pct(metrics.favoriteMedianRank)],
    ['Favorites: furthest', pct(metrics.favoriteWorstRank), flag((metrics.favoriteWorstRank ?? 0) > 0.5)],
    ['Favorites: size vs others', num(metrics.favoriteAreaRatio), flag((metrics.favoriteAreaRatio ?? 2) < 1)],
    ['Frames off their photo’s shape', pct(metrics.shapeMismatch), flag(metrics.shapeMismatch > 0.2, metrics.shapeMismatch > 0.1)],
    ['Smallest frame', `${num(metrics.smallestFrame)} sq cols`],
    ['Largest vs featured', pct(metrics.largestVsFeatured), flag((metrics.largestVsFeatured ?? 0) > 0.5)],
    ['Tiles / repeats', `${metrics.tiles} / ${metrics.repeats}`],
    ['Stretches / bare-wall steps', `${resizes} / ${bare}`, flag(bare > 0, false)],
    ...[...counts].map(([via, count]): [string, string] => [`  ${VIA_LABELS[via] ?? via}`, String(count)]),
  ];
  $('metrics').innerHTML = rows
    .map(([name, value, cls]) => `<tr><td>${name}</td><td class="${cls ?? ''}">${value}</td></tr>`)
    .join('');
}

function legend(): void {
  $('legend').innerHTML =
    Object.entries(VIA_LABELS)
      .map(([via, label]) => `<span><i style="background:${VIA_COLOURS[via]}"></i>${label}</span>`)
      .join('') +
    '<span><i style="border:2px solid #ffd34d"></i>Favorite</span>' +
    '<span><i style="border:2px dashed #ff7ad9"></i>Stretched</span>' +
    '<span><i style="background:rgba(255,60,160,0.35)"></i>Bare wall</span>' +
    '<span><i style="background:#ff5a2a"></i>Seam (cols)</span>' +
    '<span><i style="background:#2f7cff"></i>Sweeps meet</span>';
}

// Interaction --------------------------------------------------------------

let drag: { x: number; y: number; vx: number; vy: number; moved: boolean } | null = null;
stage.addEventListener('pointerdown', (event) => {
  drag = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, moved: false };
  stage.classList.add('dragging');
  stage.setPointerCapture(event.pointerId);
});
stage.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
  view.x = drag.vx + dx;
  view.y = drag.vy + dy;
  draw();
});
stage.addEventListener('pointerup', (event) => {
  stage.classList.remove('dragging');
  if (drag && !drag.moved) pick(event);
  drag = null;
});
stage.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const factor = Math.exp(-event.deltaY * 0.0015);
    view.x = mx - (mx - view.x) * factor;
    view.y = my - (my - view.y) * factor;
    view.scale *= factor;
    draw();
  },
  { passive: false },
);

function pick(event: PointerEvent): void {
  if (!run) return;
  const rect = stage.getBoundingClientRect();
  const wx = (event.clientX - rect.left - view.x) / view.scale;
  const wy = (event.clientY - rect.top - view.y) / view.scale;
  const { frames } = replay(run.steps.length);
  const hit = [...frames.values()].find((f) => wx >= f.x && wx <= f.x + f.width && wy >= f.y && wy <= f.y + f.height);
  selected = hit?.id ?? null;
  const photo = hit ? run.photos.find((p) => p.id === hit.photoId) : null;
  // Jump to the step that hung it, to see why.
  const step = hit ? run.stepOf.get(hit.id) : undefined;
  if (step !== undefined) $<HTMLInputElement>('step').value = String(step);
  $('detail').textContent = hit
    ? [`#${hit.order} ${photo?.filename ?? hit.photoId}${hit.starred ? ' ★' : ''}${hit.large ? ' (large)' : ''}`, ...hit.history].join('\n')
    : 'Click a frame to jump to the step that hung it.';
  draw();
}

let playing: number | null = null;
$('play').addEventListener('click', () => {
  if (playing) {
    clearInterval(playing);
    playing = null;
    $('play').textContent = 'Play';
    return;
  }
  const slider = $<HTMLInputElement>('step');
  if (Number(slider.value) >= Number(slider.max)) slider.value = '0';
  $('play').textContent = 'Pause';
  playing = window.setInterval(() => {
    const next = Number(slider.value) + Math.max(1, Math.round(Number(slider.max) / 300));
    slider.value = String(Math.min(next, Number(slider.max)));
    draw();
    if (next >= Number(slider.max) && playing) {
      clearInterval(playing);
      playing = null;
      $('play').textContent = 'Play';
    }
  }, 40);
});
$('back').addEventListener('click', () => {
  const slider = $<HTMLInputElement>('step');
  slider.value = String(Math.max(0, Number(slider.value) - 1));
  draw();
});
$('fwd').addEventListener('click', () => {
  const slider = $<HTMLInputElement>('step');
  slider.value = String(Math.min(Number(slider.max), Number(slider.value) + 1));
  draw();
});
$('step').addEventListener('input', draw);
$('follow').addEventListener('change', () => {
  if ($<HTMLInputElement>('follow').checked) follow(Number($<HTMLInputElement>('step').value));
  else fit();
  draw();
});
$('run').addEventListener('click', () => void layOut());
$('source').addEventListener('change', () => {
  const library = $<HTMLSelectElement>('source').value === 'library';
  $('synthetic').hidden = library;
  $('library').hidden = !library;
});
for (const id of ['showSeams', 'showVia', 'showMats', 'showBare', 'showEdge', 'showOrder', 'showImages']) {
  $(id).addEventListener('change', draw);
}
$('seamLimit').addEventListener('change', () => void layOut());
window.addEventListener('resize', () => {
  fit();
  draw();
});

// A shareable state in the URL, so a view can be reopened (and screenshot
// by scripts): ?source=library&folders=a|b&screen=390x844&spacing=framed
function applyQuery(): void {
  const query = new URLSearchParams(location.search);
  for (const id of ['source', 'screen', 'spacing', 'packer', 'count', 'favEvery', 'seed', 'seamLimit']) {
    const value = query.get(id);
    if (value !== null) ($(id) as HTMLInputElement).value = value;
  }
  $('source').dispatchEvent(new Event('change'));
}

legend();
applyQuery();
await loadFolders();
const wanted = new URLSearchParams(location.search).get('folders')?.split('|') ?? [];
for (const option of Array.from($<HTMLSelectElement>('folders').options)) option.selected = wanted.includes(option.value);
await layOut();
const wantedStep = new URLSearchParams(location.search).get('step');
if (wantedStep !== null) {
  $<HTMLInputElement>('step').value = wantedStep;
  draw();
}
