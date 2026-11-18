import { useEffect, useMemo, useRef, useState } from 'react';
import {
  flattenPhotoPages,
  useInfinitePhotos,
} from '../../hooks/useInfinitePhotos.js';
import {
  ACTIVE_FILTERS_STORAGE_KEY,
  parseActiveFilters,
  toQueryFilters,
} from '../../state/filters.js';
import {
  PHOTOS_PAGE_MAX_LIMIT,
  type PhotoQueryRecord,
} from '../../../../shared/api/photos.js';
import { buildHallLayout, type HallLayout } from './hallLayout.js';
import { HallScene, type HallStats } from './hallScene.js';
import { HALL_SHAPES, HALL_SHAPE_STORAGE_KEY, type HallShape } from './hallShape.js';
import './photoHall.css';

/** A touch screen as the main pointer: phones and tablets. */
function isTouchScreen(): boolean {
  return window.matchMedia?.('(pointer: coarse)').matches ?? false;
}

function readStoredShape(): HallShape {
  try {
    const stored = window.localStorage.getItem(HALL_SHAPE_STORAGE_KEY);
    return HALL_SHAPES.find((shape) => shape === stored) ?? 'straight';
  } catch {
    return 'straight';
  }
}

function writeStoredShape(shape: HallShape): void {
  try {
    window.localStorage.setItem(HALL_SHAPE_STORAGE_KEY, shape);
  } catch {
    // Not remembered, but the hall still changes shape.
  }
}

const SHAPE_LABELS: Record<HallShape, string> = { straight: 'Straight', ring: 'Ring' };

function readStoredFilters(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_FILTERS_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * The photo hall: the photos the wall shows (same album choice), hung on
 * both walls of a glass-roofed gallery you walk through.
 */
export function PhotoHall(): JSX.Element {
  const filters = useMemo(() => toQueryFilters(parseActiveFilters(readStoredFilters())), []);
  const photosQuery = useInfinitePhotos({ filters, limit: PHOTOS_PAGE_MAX_LIMIT });
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = photosQuery;

  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const pages = flattenPhotoPages(photosQuery.data?.pages);
  const complete = photosQuery.isSuccess && !hasNextPage;
  const photos = useMemo(
    () =>
      complete
        ? flattenPhotoPages(photosQuery.data?.pages).flatMap((page) => page.photos)
        : [],
    [complete, photosQuery.data],
  );
  const layout = useMemo(() => (complete ? buildHallLayout(photos) : null), [complete, photos]);

  if (photosQuery.isError) {
    return <HallMessage text="Couldn't load the photos for the hall." />;
  }
  if (!layout) {
    const loaded = pages.reduce((sum, page) => sum + page.photos.length, 0);
    const total = pages[0]?.totalMatching;
    return (
      <HallMessage
        text={total ? `Hanging photos… ${loaded} of ${total}` : 'Hanging photos…'}
      />
    );
  }
  if (photos.length === 0) {
    return <HallMessage text="No photos to hang yet." />;
  }
  return <HallViewport layout={layout} photos={photos} />;
}

function HallMessage({ text }: { text: string }): JSX.Element {
  return (
    <div className="photo-hall photo-hall--message" data-testid="photo-hall">
      <p>{text}</p>
      <a href="/">Back to the wall</a>
    </div>
  );
}

function HallViewport({
  layout,
  photos,
}: {
  layout: HallLayout;
  photos: readonly PhotoQueryRecord[];
}): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HallScene | null>(null);
  const [locked, setLocked] = useState(false);
  const [stats, setStats] = useState<HallStats | null>(null);
  const [touch] = useState(isTouchScreen);
  const [shape, setShape] = useState(readStoredShape);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const scene = new HallScene({
      container,
      layout,
      shape,
      photos: new Map(photos.map((photo) => [photo.id, photo])),
      touch,
      onLockChange: setLocked,
      onStats: setStats,
    });
    sceneRef.current = scene;
    return () => {
      sceneRef.current = null;
      scene.dispose();
    };
  }, [layout, photos, touch, shape]);

  const favorites = { left: 0, right: 0 };
  let hung = 0;
  for (const tile of layout.tiles) {
    if (tile.starred) favorites[tile.side] += 1;
    if (!tile.duplicate) hung += 1;
  }

  return (
    <div
      className="photo-hall"
      data-testid="photo-hall"
      data-locked={locked ? 'true' : 'false'}
      data-touch={touch ? 'true' : 'false'}
      data-hall-shape={shape}
      data-photo-count={hung}
      data-left-favorites={favorites.left}
      data-right-favorites={favorites.right}
      data-hall-length={layout.length.toFixed(1)}
      data-walker-x={stats?.x.toFixed(2)}
      data-walker-z={stats?.z.toFixed(2)}
      data-walker-yaw={stats?.yaw.toFixed(3)}
      data-loaded-textures={stats?.loadedTextures}
    >
      <div className="photo-hall__viewport" ref={containerRef} />
      {locked ? (
        touch ? (
          <button
            type="button"
            className="photo-hall__exit"
            data-testid="photo-hall-exit"
            aria-label="Stop walking"
            onClick={() => sceneRef.current?.unlock()}
          >
            ✕
          </button>
        ) : (
          <div className="photo-hall__crosshair" aria-hidden="true" />
        )
      ) : (
        <div className="photo-hall__overlay" data-testid="photo-hall-overlay">
          <button
            type="button"
            className="photo-hall__enter"
            data-testid="photo-hall-enter"
            onClick={() => sceneRef.current?.lock()}
          >
            {touch ? 'Tap to walk in' : 'Click to walk in'}
          </button>
          {touch ? (
            <p className="photo-hall__keys">
              Drag to look around · spread two fingers to walk forward, pinch to step back
            </p>
          ) : (
            <p className="photo-hall__keys">
              <kbd>W</kbd> <kbd>S</kbd> to walk forward and back · mouse to look ·{' '}
              <kbd>Shift</kbd> to run · <kbd>Esc</kbd> to stop
            </p>
          )}
          <div className="photo-hall__shape" role="radiogroup" aria-label="Hall shape">
            {HALL_SHAPES.map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={shape === option}
                data-testid={`photo-hall-shape-${option}`}
                className="photo-hall__shape-option"
                onClick={() => {
                  setShape(option);
                  writeStoredShape(option);
                }}
              >
                {SHAPE_LABELS[option]}
              </button>
            ))}
          </div>
          <p className="photo-hall__count">{hung} photos</p>
          <a className="photo-hall__back" href="/">
            Back to the wall
          </a>
        </div>
      )}
    </div>
  );
}
