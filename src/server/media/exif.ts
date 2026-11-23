/**
 * A small reader for the raw EXIF block sharp hands back
 * (`metadata().exif`): the main image directory, the Exif directory and
 * the GPS directory, each as tag → value. Only the value types photo
 * details need are decoded; anything else is left out.
 */

/** ASCII tags as text; numeric tags as their values (rationals divided out). */
export type ExifValue = string | number[];

export interface ExifDirectories {
  image: ReadonlyMap<number, ExifValue>;
  exif: ReadonlyMap<number, ExifValue>;
  gps: ReadonlyMap<number, ExifValue>;
}

const EXIF_POINTER = 0x8769;
const GPS_POINTER = 0x8825;
const MAX_ENTRIES = 512;

/** Parse a raw EXIF block, or null when it isn't one. Truncated parts are skipped. */
export function readExif(buf: Buffer): ExifDirectories | null {
  const o = buf.toString('ascii', 0, 6) === 'Exif\0\0' ? 6 : 0;
  if (buf.length < o + 8) return null;
  const order = buf.toString('ascii', o, o + 2);
  if (order !== 'II' && order !== 'MM') return null;
  const le = order === 'II';
  const u16 = (p: number) => (le ? buf.readUInt16LE(o + p) : buf.readUInt16BE(o + p));
  const u32 = (p: number) => (le ? buf.readUInt32LE(o + p) : buf.readUInt32BE(o + p));
  const s32 = (p: number) => (le ? buf.readInt32LE(o + p) : buf.readInt32BE(o + p));
  const inBounds = (p: number, size: number) => p >= 0 && o + p + size <= buf.length;

  const value = (type: number, count: number, field: number): ExifValue | undefined => {
    const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }[type];
    if (size === undefined || count === 0) return undefined;
    const at = size * count <= 4 ? field : u32(field);
    if (!inBounds(at, size * count)) return undefined;
    if (type === 2) {
      return buf.toString('latin1', o + at, o + at + count).replace(/\0[\s\S]*$/, '').trim();
    }
    const out: number[] = [];
    for (let i = 0; i < Math.min(count, 16); i++) {
      const p = at + i * size;
      if (type === 1 || type === 7) out.push(buf[o + p]!);
      else if (type === 3) out.push(u16(p));
      else if (type === 4) out.push(u32(p));
      else if (type === 9) out.push(s32(p));
      else if (type === 5) out.push(u32(p) / (u32(p + 4) || NaN));
      else out.push(s32(p) / (s32(p + 4) || NaN));
    }
    return out;
  };

  const directory = (offset: number | undefined): Map<number, ExifValue> => {
    const tags = new Map<number, ExifValue>();
    if (offset === undefined || !inBounds(offset, 2)) return tags;
    const count = Math.min(u16(offset), MAX_ENTRIES);
    for (let i = 0; i < count; i++) {
      const entry = offset + 2 + i * 12;
      if (!inBounds(entry, 12)) break;
      const v = value(u16(entry + 2), u32(entry + 4), entry + 8);
      if (v !== undefined) tags.set(u16(entry), v);
    }
    return tags;
  };

  try {
    const image = directory(u32(4));
    const pointer = (tag: number) => {
      const v = image.get(tag);
      return Array.isArray(v) ? v[0] : undefined;
    };
    return { image, exif: directory(pointer(EXIF_POINTER)), gps: directory(pointer(GPS_POINTER)) };
  } catch {
    // Odd EXIF: treat as none.
    return null;
  }
}

/** The text of an ASCII tag, or null when missing or empty. */
export function exifText(tags: ReadonlyMap<number, ExifValue>, tag: number): string | null {
  const v = tags.get(tag);
  return typeof v === 'string' && v !== '' ? v : null;
}

/** The first value of a numeric tag, or null when missing or not a usable number. */
export function exifNumber(tags: ReadonlyMap<number, ExifValue>, tag: number): number | null {
  const v = tags.get(tag);
  const n = Array.isArray(v) ? v[0] : undefined;
  return n !== undefined && Number.isFinite(n) && n > 0 ? n : null;
}
