import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCameraDetails, readFocal35 } from '../camera-info.js';

let dir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'camera-info-'));
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function jpeg(name: string, exif?: Record<string, Record<string, string>>): Promise<string> {
  const file = path.join(dir, name);
  let image = sharp({ create: { width: 8, height: 8, channels: 3, background: '#888' } }).jpeg();
  if (exif) image = image.withExif(exif);
  await image.toFile(file);
  return file;
}

describe('readFocal35', () => {
  it('reads the 35mm-equivalent focal length from EXIF', async () => {
    const file = await jpeg('focal.jpg', { IFD0: { Make: 'SONY' }, IFD2: { FocalLengthIn35mmFilm: '24' } });
    expect(await readFocal35(file)).toBe(24);
  });

  it('is null when the photo does not record it', async () => {
    expect(await readFocal35(await jpeg('none.jpg'))).toBeNull();
    expect(await readFocal35(await jpeg('make-only.jpg', { IFD0: { Make: 'SONY' } }))).toBeNull();
  });
});

describe('readCameraDetails', () => {
  it('reads date, camera, lens, exposure and location, and nothing identifying', async () => {
    const file = await jpeg('full.jpg', {
      IFD0: { Make: 'Apple', Model: 'iPhone 13 Pro', Artist: 'Someone' },
      IFD2: {
        DateTimeOriginal: '2023:02:18 15:04:22',
        OffsetTimeOriginal: '+08:00',
        ExposureTime: '1/120',
        FNumber: '15/10',
        ISOSpeedRatings: '64',
        FocalLength: '57/10',
        FocalLengthIn35mmFilm: '26',
        LensModel: 'iPhone 13 Pro back camera',
        BodySerialNumber: 'SERIAL123',
      },
      IFD3: {
        GPSLatitudeRef: 'S',
        GPSLatitude: '22/1 30/1 0/1',
        GPSLongitudeRef: 'W',
        GPSLongitude: '114/1 15/1 0/1',
      },
    });
    const details = await readCameraDetails(file);
    expect(details).toEqual({
      takenAt: '2023-02-18T15:04:22+08:00',
      camera: 'Apple iPhone 13 Pro',
      lens: 'iPhone 13 Pro back camera',
      exposureTime: 1 / 120,
      aperture: 1.5,
      iso: 64,
      focalLength: 5.7,
      focal35: 26,
      location: { latitude: -22.5, longitude: -114.25 },
    });
    expect(JSON.stringify(details)).not.toMatch(/Someone|SERIAL123/);
  });

  it('is all null without EXIF, and drops a 0,0 GPS fix', async () => {
    const none = await readCameraDetails(await jpeg('bare.jpg'));
    expect(Object.values(none).every((v) => v === null)).toBe(true);
    const zero = await jpeg('zero.jpg', {
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '0/1 0/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '0/1 0/1 0/1' },
    });
    expect((await readCameraDetails(zero)).location).toBeNull();
  });
});
