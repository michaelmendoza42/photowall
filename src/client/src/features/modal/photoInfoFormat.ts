import type { PhotoInfoResponse } from '../../../../shared/api/photoInfo.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * "2023-02-18T15:04:22+08:00" → "Sat, Feb 18, 2023 · 3:04 PM": the time on
 * the camera's clock where it was taken, never shifted to the viewer's zone.
 */
export function formatTakenAt(takenAt: string): string | null {
  const m = takenAt.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const [year, month, day, hour, minute] = m.slice(1).map(Number) as [number, number, number, number, number];
  if (month < 1 || month > 12) return null;
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const time = `${h12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
  return `${weekday}, ${MONTHS[month - 1]} ${day}, ${year} · ${time}`;
}

/** "1/120 s · ƒ/1.5 · ISO 64 · 26 mm", from whatever the camera recorded. */
export function formatExposure(info: Pick<
  PhotoInfoResponse,
  'exposureTime' | 'aperture' | 'iso' | 'focalLength' | 'focal35'
>): string | null {
  const parts: string[] = [];
  if (info.exposureTime) {
    const t = info.exposureTime;
    parts.push(t >= 0.3 ? `${trim(t, 1)} s` : `1/${Math.round(1 / t)} s`);
  }
  if (info.aperture) parts.push(`ƒ/${trim(info.aperture, 1)}`);
  if (info.iso) parts.push(`ISO ${Math.round(info.iso)}`);
  // The 35mm equivalent says more about the framing than a phone's 5.7 mm.
  const focal = info.focal35 ?? info.focalLength;
  if (focal) parts.push(`${trim(focal, 1)} mm`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${trim(bytes / (1024 * 1024), 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Opens the spot in the visitor's maps; nothing is sent anywhere until they click. */
export function mapsUrl(latitude: number, longitude: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${latitude.toFixed(6)},${longitude.toFixed(6)}`;
}

function trim(n: number, digits: number): string {
  return String(Number(n.toFixed(digits)));
}
