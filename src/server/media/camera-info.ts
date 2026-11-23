import sharp from 'sharp';
import type { PhotoCameraDetails } from '../../shared/api/photoInfo.js';
import { exifNumber, exifText, readExif, type ExifDirectories } from './exif.js';

/**
 * The 35mm-equivalent focal length a photo was taken at, from its EXIF
 * (FocalLengthIn35mmFilm), or null when the file doesn't record it. The
 * editor's perspective correction models the lens with it.
 */
export async function readFocal35(absolutePath: string): Promise<number | null> {
  const { exif } = await sharp(absolutePath).metadata();
  return exif ? focal35FromExif(exif) : null;
}

/** Parse FocalLengthIn35mmFilm (tag 0xA405) out of a raw EXIF block. */
export function focal35FromExif(buf: Buffer): number | null {
  const tags = readExif(buf);
  return tags ? exifNumber(tags.exif, 0xa405) : null;
}

/** What the camera recorded about a photo, for its details panel. */
export async function readCameraDetails(absolutePath: string): Promise<PhotoCameraDetails> {
  const { exif } = await sharp(absolutePath).metadata();
  return cameraDetailsFromExif(exif ? readExif(exif) : null);
}

/**
 * The details panel's fields from parsed EXIF. Deliberately reads only
 * these tags: serial numbers, owner and artist names are never read.
 */
export function cameraDetailsFromExif(tags: ExifDirectories | null): PhotoCameraDetails {
  if (!tags) return NO_CAMERA_DETAILS;
  const { image, exif, gps } = tags;
  return {
    takenAt: takenAt(
      exifText(exif, 0x9003) ?? exifText(exif, 0x9004),
      exifText(exif, 0x9011) ?? exifText(exif, 0x9012),
    ),
    camera: cameraName(exifText(image, 0x010f), exifText(image, 0x0110)),
    lens: exifText(exif, 0xa434),
    exposureTime: exifNumber(exif, 0x829a),
    aperture: exifNumber(exif, 0x829d),
    iso: exifNumber(exif, 0x8827),
    focalLength: exifNumber(exif, 0x920a),
    focal35: exifNumber(exif, 0xa405),
    location: location(gps),
  };
}

/** A photo whose camera recorded nothing (or whose file couldn't be read). */
export const NO_CAMERA_DETAILS: PhotoCameraDetails = {
  takenAt: null,
  camera: null,
  lens: null,
  exposureTime: null,
  aperture: null,
  iso: null,
  focalLength: null,
  focal35: null,
  location: null,
};

/** EXIF's "2023:02:18 15:04:22" (camera clock) as "2023-02-18T15:04:22", plus its offset when known. */
function takenAt(stamp: string | null, offset: string | null): string | null {
  const m = stamp?.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m || m[1] === '0000') return null;
  const local = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  return offset && /^[+-]\d{2}:\d{2}$/.test(offset) ? `${local}${offset}` : local;
}

/** "Apple" + "iPhone 13 Pro" → "Apple iPhone 13 Pro"; "NIKON CORPORATION" + "NIKON D750" → "NIKON D750". */
function cameraName(make: string | null, model: string | null): string | null {
  if (!model) return make;
  const brand = make?.split(/\s+/)[0];
  if (!brand || model.toLowerCase().startsWith(brand.toLowerCase())) return model;
  return `${make} ${model}`;
}

function location(gps: ReadonlyMap<number, unknown>): PhotoCameraDetails['location'] {
  const degrees = (refTag: number, valueTag: number, negative: string): number | null => {
    const v = gps.get(valueTag);
    if (!Array.isArray(v) || v.length === 0 || !v.every(Number.isFinite)) return null;
    const [d = 0, m = 0, s = 0] = v as number[];
    const abs = d + m / 60 + s / 3600;
    return gps.get(refTag) === negative ? -abs : abs;
  };
  const latitude = degrees(0x0001, 0x0002, 'S');
  const longitude = degrees(0x0003, 0x0004, 'W');
  if (latitude === null || longitude === null) return null;
  // 0,0 is a camera that had no fix, not a spot in the Gulf of Guinea.
  if (latitude === 0 && longitude === 0) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}
