// What the review scan measures on one photo: clearly visible faces
// (YuNet, through OpenCV.js) and how crooked it is (the editor's
// "Auto: General" line logic). Runs inside the scan's worker threads.

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { solveFromVanishingPoints, type Point } from '../../shared/api/editWarp.js';
import {
  segmentFamily,
  trustedVanishingPoint,
  type Segment,
} from '../../shared/perspective/frameDetection.js';
import type { ReviewMeasures } from '../../shared/api/review.js';

/** Bump when detection changes, so photos measured before are measured again. */
export const DETECTOR_VERSION = 1;

/** Long edge the photo is measured at. */
const WORK_SIZE = 640;
/** Without a frame, large corrections are more likely wrong than right (as in the editor). */
const MAX_LINES_DEG = 10;
/** Weak detections are dropped here; the flag threshold is applied later. */
const FACE_DETECT_SCORE = 0.6;

/** The YuNet face model (MIT, OpenCV Zoo), in `models/` at the repo root. */
const MODEL_FILE = fileURLToPath(
  new URL('../../../models/face_detection_yunet_2023mar.onnx', import.meta.url),
);

// OpenCV.js has no types worth importing; it is used through a narrow surface.
type Cv = any;

let cvReady: Promise<Cv> | null = null;

/** Load OpenCV.js (~10 MB of wasm) and the face model, once per thread. */
export function loadDetector(): Promise<Cv> {
  cvReady ??= (async () => {
    const cv: Cv = createRequire(import.meta.url)('@techstark/opencv-js');
    // The Emscripten module fills in place once its runtime is up; its own
    // self-resolving `then` would make any promise adopting it spin forever.
    while (!cv.Mat) await new Promise((resolve) => setTimeout(resolve, 20));
    cv.then = undefined;
    const model = await readFile(MODEL_FILE);
    cv.FS_createDataFile('/', 'yunet.onnx', new Uint8Array(model), true, false, false);
    return cv;
  })();
  return cvReady;
}

/** Measure an image file (a derivative, already upright), assuming `focal35` for tilt. */
export async function measurePhoto(file: string, focal35: number): Promise<ReviewMeasures> {
  const cv = await loadDetector();
  const { data, info } = await sharp(file)
    .rotate()
    .resize(WORK_SIZE, WORK_SIZE, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const mats: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(m: T): T => {
    mats.push(m);
    return m;
  };
  try {
    const rgba = keep(
      cv.matFromImageData({ data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: w, height: h }),
    );
    return { faces: detectFaces(cv, rgba, w, h, keep), tilt: measureTilt(cv, rgba, w, h, focal35, keep) };
  } finally {
    for (const m of mats) m.delete();
  }
}

type Keep = <T extends { delete(): void }>(m: T) => T;

function detectFaces(cv: Cv, rgba: Cv, w: number, h: number, keep: Keep): ReviewMeasures['faces'] {
  const bgr = keep(new cv.Mat());
  cv.cvtColor(rgba, bgr, cv.COLOR_RGBA2BGR);
  const detector = keep(new cv.FaceDetectorYN('/yunet.onnx', '', new cv.Size(w, h), FACE_DETECT_SCORE, 0.3, 50));
  const found = keep(new cv.Mat());
  detector.detect(bgr, found);
  const short = Math.min(w, h);
  const faces: ReviewMeasures['faces'] = [];
  // Each row: x, y, w, h, five landmarks (x, y), score.
  const rows = found.data32F as Float32Array;
  for (let i = 0; i < found.rows; i++) {
    const row = rows.subarray(i * 15, i * 15 + 15);
    faces.push({ h: round3(row[3]! / short), score: round3(row[14]!) });
  }
  return faces.sort((a, b) => b.h - a.h);
}

/** The editor's General auto: trusted verticals, and horizontals when most agree. */
function measureTilt(cv: Cv, rgba: Cv, w: number, h: number, focal35: number, keep: Keep): ReviewMeasures['tilt'] {
  const gray = keep(new cv.Mat());
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
  cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
  const med = median(gray.data as Uint8Array);
  const edges = keep(new cv.Mat());
  cv.Canny(gray, edges, Math.max(10, 0.33 * med), Math.max(30, 0.66 * med));
  const lines = keep(new cv.Mat());
  cv.HoughLinesP(edges, lines, 1, Math.PI / 360, 50, Math.max(w, h) * 0.06, 4);
  const segs: Segment[] = [];
  const ends = lines.data32S as Int32Array;
  for (let i = 0; i < lines.rows; i++) {
    const a: Point = [ends[i * 4]!, ends[i * 4 + 1]!];
    const b: Point = [ends[i * 4 + 2]!, ends[i * 4 + 3]!];
    const family = segmentFamily(a, b);
    if (family) segs.push({ a, b, ma: a, mb: b, family, len: Math.hypot(b[0] - a[0], b[1] - a[1]) });
  }
  let vpV = trustedVanishingPoint(segs, 'v', 0.6).vp;
  let vpH = trustedVanishingPoint(segs, 'h', 0.8).vp;
  if (vpH && Math.abs(solveFromVanishingPoints(w, h, vpH, vpV, focal35).horizontal) > MAX_LINES_DEG) vpH = null;
  if (vpV && Math.abs(solveFromVanishingPoints(w, h, null, vpV, focal35).vertical) > MAX_LINES_DEG) vpV = null;
  if (!vpV && !vpH) return null;
  const angles = solveFromVanishingPoints(w, h, vpH, vpV, focal35);
  if (Math.abs(angles.rotate) > MAX_LINES_DEG) return null;
  return {
    rotate: round3(angles.rotate),
    vertical: round3(angles.vertical),
    horizontal: round3(angles.horizontal),
  };
}

function median(data: Uint8Array): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i++) hist[data[i]!]!++;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v]!;
    if (acc >= data.length / 2) return v;
  }
  return 128;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
