// The review scan: measures faces and tilt on the photos the curator
// asked about, only when the curator starts it. Photos are measured at
// the wall derivative size (cached, upright, any source format) in
// worker threads, and measures are saved as they come in, so a stopped
// or interrupted scan keeps what it did and the next one carries on.

import { Worker } from 'node:worker_threads';
import { DEFAULT_FOCAL35 } from '../../shared/api/editWarp.js';
import type { ReviewMeasures, ReviewScanProgress } from '../../shared/api/review.js';
import type { CurationService } from '../curation/service.js';
import type { DerivativeService } from '../media/derivative-service.js';
import { readFocal35 } from '../media/camera-info.js';
import { resolveSafeSourcePath } from '../media/source-resolver.js';
import type { PhotoRecord } from '../scanner/types.js';
import type { LibraryService } from '../snapshots/library-service.js';
import type { DetectJob } from './detect-worker.js';
import { DETECTOR_VERSION } from './detect.js';

/** Save measures after this many photos, so a stop or crash loses little. */
const SAVE_EVERY = 25;

interface ScannerLogger {
  info?: (obj: unknown, msg?: string) => void;
  warn?: (obj: unknown, msg?: string) => void;
  error?: (obj: unknown, msg?: string) => void;
}

const IDLE: ReviewScanProgress = {
  running: false,
  total: 0,
  done: 0,
  failed: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
};

export class ReviewScanner {
  private progress: ReviewScanProgress = IDLE;
  private generation = 0;

  constructor(
    private readonly options: {
      library: LibraryService;
      curation: CurationService;
      derivatives: DerivativeService;
      logger?: ScannerLogger;
      /** Worker threads measuring at once. */
      workers?: number;
    },
  ) {}

  getProgress(): ReviewScanProgress {
    return { ...this.progress };
  }

  /** Measure `photos`; a scan already running keeps going and nothing new starts. */
  start(photos: readonly PhotoRecord[]): ReviewScanProgress {
    if (this.progress.running) return this.getProgress();
    this.generation += 1;
    this.progress = {
      ...IDLE,
      running: true,
      total: photos.length,
      startedAt: new Date().toISOString(),
    };
    this.run(photos, this.generation).catch((err: unknown) => {
      this.options.logger?.error?.({ err }, 'review scan failed');
      this.finish(this.generation, err instanceof Error ? err.message : String(err));
    });
    return this.getProgress();
  }

  stop(): void {
    if (!this.progress.running) return;
    this.generation += 1;
    this.progress = { ...this.progress, running: false, finishedAt: new Date().toISOString() };
  }

  private finish(generation: number, error: string | null): void {
    if (generation !== this.generation) return;
    this.progress = { ...this.progress, running: false, finishedAt: new Date().toISOString(), error };
  }

  private async run(photos: readonly PhotoRecord[], generation: number): Promise<void> {
    const { library, curation, derivatives, logger } = this.options;
    logger?.info?.({ photos: photos.length }, 'review scan started');
    const pool = Array.from({ length: Math.max(1, this.options.workers ?? 2) }, () => new DetectWorker());
    const pending: [string, ReviewMeasures & { source: string }][] = [];
    const save = async () => {
      if (pending.length === 0) return;
      const batch = pending.splice(0);
      await curation.saveReviewMeasures(
        batch.map(([path, m]) => [path, { ...m, detector: DETECTOR_VERSION }]),
      );
    };
    let next = 0;
    const live = () => generation === this.generation;
    try {
      await Promise.all(
        pool.map(async (worker) => {
          while (live() && next < photos.length) {
            const photo = photos[next++]!;
            const snapshot = library.getActiveSnapshot();
            if (!snapshot) throw new Error('library snapshot not available');
            try {
              const source = await resolveSafeSourcePath(snapshot, photo.id);
              if (!source.ok) throw new Error(source.failure.kind);
              const outcome = await derivatives.generate(
                snapshot,
                { photoId: photo.id, variant: 'wall', format: 'webp' },
                'background',
              );
              if (!outcome.ok) throw new Error(outcome.failure.kind);
              const focal35 = (await readFocal35(source.absolutePath).catch(() => null)) ?? DEFAULT_FOCAL35;
              const measures = await worker.measure(outcome.filePath, focal35);
              if (!live()) return;
              pending.push([photo.relativePath, { ...measures, source: `${photo.mtimeMs}:${photo.fileSize}` }]);
            } catch (err) {
              if (!live()) return;
              // A dead thread would fail every photo after it: stop the scan instead.
              if (worker.dead) throw err;
              this.progress = { ...this.progress, failed: this.progress.failed + 1 };
              logger?.warn?.({ photo: photo.relativePath, err: String(err) }, 'review scan: photo failed');
            }
            this.progress = { ...this.progress, done: this.progress.done + 1 };
            if (pending.length >= SAVE_EVERY) await save();
          }
        }),
      );
    } finally {
      await save().catch((err) => logger?.error?.({ err }, 'review scan: could not save measures'));
      await Promise.all(pool.map((worker) => worker.close()));
    }
    logger?.info?.({ ...this.progress }, 'review scan finished');
    this.finish(generation, null);
  }
}

/** One worker thread, measuring one photo at a time. */
class DetectWorker {
  private readonly worker: Worker;
  private nextId = 0;
  dead = false;
  private readonly waiting = new Map<number, { resolve: (m: ReviewMeasures) => void; reject: (e: Error) => void }>();

  constructor() {
    // Under tsx (dev and tests) the sources run as .ts; the build runs .js.
    // Worker threads don't inherit tsx's loader, so under tsx they register it first.
    const ts = import.meta.url.endsWith('.ts');
    const entry = new URL(`./detect-worker${ts ? '.ts' : '.js'}`, import.meta.url);
    this.worker = ts
      ? new Worker(`require('tsx/esm/api').register(); import(${JSON.stringify(entry.href)});`, { eval: true })
      : new Worker(entry);
    this.worker.on('message', (msg: { id: number; measures?: ReviewMeasures; error?: string }) => {
      const waiter = this.waiting.get(msg.id);
      this.waiting.delete(msg.id);
      if (msg.measures) waiter?.resolve(msg.measures);
      else waiter?.reject(new Error(msg.error ?? 'detector failed'));
    });
    this.worker.on('error', (err) => {
      this.dead = true;
      this.failAll(err);
    });
    this.worker.on('exit', () => {
      this.dead = true;
      this.failAll(new Error('detector thread stopped'));
    });
  }

  measure(file: string, focal35: number): Promise<ReviewMeasures> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ id, file, focal35 } satisfies DetectJob);
    });
  }

  async close(): Promise<void> {
    await this.worker.terminate();
  }

  private failAll(err: Error): void {
    for (const waiter of this.waiting.values()) waiter.reject(err);
    this.waiting.clear();
  }
}
