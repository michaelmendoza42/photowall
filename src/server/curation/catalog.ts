import type { FolderFacet, YearFacet } from '../../shared/api/library.js';
import { isInHiddenFolder, type PhotoFrame } from '../../shared/api/curation.js';
import { buildFolderFacets, buildYearFacets } from '../scanner/walk.js';
import type { PersistedSnapshot } from '../snapshots/schema.js';
import type { AlbumSettings } from './storage.js';
import type { EditedPhotoRecord } from './edits.js';
import type { PhotoReviewState } from '../../shared/api/review.js';

/** `vip` is an authorized guest: a viewer who also sees private photos. */
export type CurationRole = 'curator' | 'vip' | 'viewer';

/**
 * The part of the library one kind of visitor can see. Viewers never
 * see `_hidden` folders, and with curation on they only see folders
 * the curator put on display. Authorized guests see the same, private
 * photos included. The curator sees everything.
 */
/** A photo as a visitor sees it: with its edit, star, privacy and featuring. */
export type CatalogPhoto = EditedPhotoRecord & {
  starred?: boolean;
  private?: boolean;
  featured?: boolean;
  frame?: PhotoFrame;
  /** Curator-only review flags and processed state. */
  review?: PhotoReviewState;
};

export interface Catalog {
  /** Photos folder selections draw from. */
  photos: readonly CatalogPhoto[];
  /**
   * Favorites: starred photos outside `_hidden` folders. Viewers see these
   * even when their album is in storage (starring a photo is the curator
   * putting it on display), but never private ones.
   */
  starred: readonly CatalogPhoto[];
  /** Every photo this visitor may load: `photos` plus `starred`. */
  ids: ReadonlySet<string>;
  /** Visible photos by id, with their edits. */
  byId: ReadonlyMap<string, CatalogPhoto>;
  folders: FolderFacet[];
  years: YearFacet[];
}

export function buildCatalog(input: {
  snapshot: PersistedSnapshot;
  /** null when curation is off. */
  settings: AlbumSettings | null;
  role: CurationRole;
  /** Paths of starred photos; ignored when curation is off. */
  starredPaths?: ReadonlySet<string>;
  /** Paths of private photos, which guests never see; ignored when curation is off. */
  privatePaths?: ReadonlySet<string>;
  /** Paths of featured photos, one per album; ignored when curation is off. */
  featuredPaths?: ReadonlySet<string>;
  /** Frames and mats the curator picked, by path; ignored when curation is off. */
  photoFrames?: ReadonlyMap<string, PhotoFrame>;
  /** A photo's review state; only the curator's catalog carries it. */
  reviewFor?: (photo: CatalogPhoto) => PhotoReviewState | undefined;
}): Catalog {
  const { settings, role } = input;
  const none = new Set<string>();
  const starredPaths = settings ? (input.starredPaths ?? none) : none;
  const privatePaths = settings ? (input.privatePaths ?? none) : none;
  const featuredPaths = settings ? (input.featuredPaths ?? none) : none;
  const photoFrames = settings ? (input.photoFrames ?? new Map<string, PhotoFrame>()) : new Map<string, PhotoFrame>();
  const all: readonly CatalogPhoto[] =
    starredPaths.size === 0 &&
    privatePaths.size === 0 &&
    featuredPaths.size === 0 &&
    photoFrames.size === 0
      ? input.snapshot.photos
      : input.snapshot.photos.map((photo) => {
          const starred = starredPaths.has(photo.relativePath);
          const isPrivate = privatePaths.has(photo.relativePath);
          const featured = featuredPaths.has(photo.relativePath);
          const frame = photoFrames.get(photo.relativePath);
          if (!starred && !isPrivate && !featured && !frame) return photo;
          return {
            ...photo,
            ...(starred ? { starred: true } : {}),
            ...(isPrivate ? { private: true } : {}),
            ...(featured ? { featured: true } : {}),
            ...(frame ? { frame } : {}),
          };
        });
  const curator = settings !== null && role === 'curator';
  const seesPrivate = curator || role === 'vip';
  const starred = all.filter(
    (photo) =>
      photo.starred === true &&
      !isInHiddenFolder(photo.directoryPath) &&
      (seesPrivate || photo.private !== true),
  );
  if (curator) {
    const reviewFor = input.reviewFor;
    const reviewed = reviewFor
      ? all.map((photo) => {
          const review = reviewFor(photo);
          return review ? { ...photo, review } : photo;
        })
      : all;
    const reviewedById = new Map(reviewed.map((photo) => [photo.id, photo]));
    return {
      photos: reviewed,
      starred: starred.map((photo) => reviewedById.get(photo.id) ?? photo),
      ids: new Set(reviewedById.keys()),
      byId: reviewedById,
      folders: input.snapshot.folders,
      years: input.snapshot.years,
    };
  }
  const onDisplay = settings ? new Set(settings.onDisplay) : null;
  const photos = all.filter(
    (photo) =>
      !isInHiddenFolder(photo.directoryPath) &&
      (seesPrivate || photo.private !== true) &&
      (onDisplay === null || onDisplay.has(photo.directoryPath)),
  );
  const byId = new Map<string, CatalogPhoto>(photos.map((photo) => [photo.id, photo]));
  for (const photo of starred) byId.set(photo.id, photo);
  return {
    photos,
    starred,
    ids: new Set(byId.keys()),
    byId,
    folders: buildFolderFacets(photos),
    years: buildYearFacets(photos),
  };
}

/**
 * The folder rules a wall with nothing picked uses: the curator's
 * default view, limited to folders this visitor can see. Empty means
 * the whole catalog.
 */
export function defaultViewFolders(
  settings: AlbumSettings | null,
  catalog: Catalog,
): string[] {
  if (!settings || settings.defaultView.length === 0) return [];
  const visible = new Set(
    catalog.folders.filter((facet) => facet.photoCount > 0).map((facet) => facet.path),
  );
  return settings.defaultView.filter((folder) => visible.has(folder));
}

/**
 * Put `folder` and every folder beneath it on display, or in storage.
 * `_hidden` folders are never put on display. Folders added to the
 * library later start in storage.
 */
export function updateDisplay(input: {
  settings: AlbumSettings;
  folders: readonly FolderFacet[];
  folder: string;
  onDisplay: boolean;
}): AlbumSettings {
  const { settings, folder, onDisplay } = input;
  const covered = (path: string) =>
    folder === '' || path === folder || path.startsWith(`${folder}/`);
  const subtree = input.folders
    .map((facet) => facet.path)
    .filter((path) => covered(path) && !isInHiddenFolder(path));
  const next = new Set(settings.onDisplay);
  for (const path of subtree) {
    if (onDisplay) next.add(path);
    else next.delete(path);
  }
  // Storage also drops stale entries for folders that no longer exist.
  if (!onDisplay) for (const path of [...next]) if (covered(path)) next.delete(path);
  return { ...settings, onDisplay: [...next].sort() };
}
