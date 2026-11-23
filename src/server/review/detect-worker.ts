// Worker thread for the review scan: measures one photo per message, so
// OpenCV's synchronous work never blocks the server's event loop.

import { parentPort } from 'node:worker_threads';
import { measurePhoto } from './detect.js';

export interface DetectJob {
  id: number;
  file: string;
  focal35: number;
}

parentPort?.on('message', (job: DetectJob) => {
  measurePhoto(job.file, job.focal35).then(
    (measures) => parentPort?.postMessage({ id: job.id, measures }),
    (err: unknown) =>
      parentPort?.postMessage({ id: job.id, error: err instanceof Error ? err.message : String(err) }),
  );
});
