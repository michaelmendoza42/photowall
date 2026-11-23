// A photo's details panel (the (i) in the photo view).
//
// The server decides which fields each visitor gets: guests and VIPs
// never get a location, and nobody gets a folder path, serial number or
// owner name. Leaving a field out of the response is what keeps it
// private; the panel only shows what arrives.

import { PHOTOS_QUERY_PATH } from './photos.js';

export function photoInfoPath(photoId: string): string {
  return `${PHOTOS_QUERY_PATH}/${encodeURIComponent(photoId)}/info`;
}

/** What the camera recorded, read from the photo's EXIF. Missing tags are null. */
export interface PhotoCameraDetails {
  /**
   * When it was taken, by the camera's clock: "2023-02-18T15:04:22",
   * with "+08:00" on the end when the camera recorded its offset.
   */
  takenAt: string | null;
  /** "Apple iPhone 13 Pro". */
  camera: string | null;
  lens: string | null;
  /** Seconds. */
  exposureTime: number | null;
  /** The f-number. */
  aperture: number | null;
  iso: number | null;
  /** Millimetres. */
  focalLength: number | null;
  /** 35mm-equivalent millimetres. */
  focal35: number | null;
  /** Decimal degrees; only the curator ever gets it. */
  location: { latitude: number; longitude: number } | null;
}

export interface PhotoInfoResponse extends Omit<PhotoCameraDetails, 'location'> {
  /** Where it is, loosely: "2022 - New York - Guggenheim". Null at the library root. */
  album: string | null;
  width: number;
  height: number;
  fileSize: number;
  /** Curator only; absent for everyone else. */
  location?: { latitude: number; longitude: number } | null;
}

/**
 * A folder as a loose album name: its folders joined with " - ", a year
 * in a subfolder's name dropped when the year folder above already says
 * it, and the `_hidden` folder left out. Michael, 2026-11-21: "no folder
 * path ever. but it should show loosely what album it's in - 2022 - New
 * York - Guggenheim", "let's remove any years in subfolders of the year
 * to avoid redundancy".
 *
 * A year that is part of a date ("2020-03-05") stays, so the date still
 * reads.
 */
export function albumLabel(directoryPath: string): string | null {
  const segments = directoryPath.split('/').filter((s) => s !== '' && s !== '_hidden');
  const year = segments[0]?.match(/^(?:19|20)\d{2}$/)?.[0];
  const parts = segments.map((segment, i) =>
    i === 0 || !year ? segment : withoutYear(segment, year),
  );
  const label = parts.filter((p) => p !== '').join(' - ');
  return label === '' ? null : label;
}

function withoutYear(segment: string, year: string): string {
  return segment
    .replace(new RegExp(`(?<![\\w./-])${year}(?![\\w./-])`, 'g'), '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,)\]])/g, '$1')
    .replace(/(?:\s*[-–—,]\s*)+$|^(?:\s*[-–—,]\s*)+/g, '')
    .replace(/\s*([-–—])\s*(?:[-–—]\s*)+/g, ' $1 ')
    .trim();
}
