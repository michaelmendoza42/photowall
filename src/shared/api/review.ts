// Review: the curator's queue of photos worth a second look.
//
// A scan the curator starts by hand measures each photo (faces, tilt)
// and stores the raw measures; flags are worked out from them here, so
// the thresholds can change without scanning again. The curator can
// also flag photos by hand. A photo is processed once the curator has
// dealt with it: edited, made private, starred, featured or hidden, or
// marked processed. Processed photos leave the queue, unless flagged by
// hand.

import { z } from 'zod';
import { ResolvedPhotoFiltersSchema, type PhotoQueryRecord } from './photos.js';

export const REVIEW_STATUS_PATH = '/api/curation/review';
export const REVIEW_SCAN_PATH = '/api/curation/review/scan';
export const REVIEW_QUEUE_PATH = '/api/curation/review/queue';

export function reviewProcessedPath(photoId: string): string {
  return `/api/curation/photos/${encodeURIComponent(photoId)}/processed`;
}

export function reviewFlagPath(photoId: string): string {
  return `/api/curation/photos/${encodeURIComponent(photoId)}/flag`;
}

/** faces: a clearly visible face. tilt: crooked. manual: flagged by the curator. */
export type ReviewFlag = 'faces' | 'tilt' | 'manual';

/** A face counts as clearly visible from this height, as a share of the photo's short side. */
export const FACE_MIN_HEIGHT_SHARE = 0.05;
/** The face detector's confidence a face needs to count. */
export const FACE_MIN_SCORE = 0.8;
/** A photo is crooked from this much roll, in degrees. */
export const TILT_MIN_DEG = 1.5;

/** What a scan measured on one photo. */
export interface ReviewMeasures {
  /** Detected faces: height as a share of the short side, and detector score. */
  faces: { h: number; score: number }[];
  /**
   * Camera angles that would straighten the photo, from its lines; null
   * when its lines don't agree well enough to say.
   */
  tilt: { rotate: number; vertical: number; horizontal: number } | null;
}

/** The auto flags a photo's measures raise. */
export function measuredFlags(measures: ReviewMeasures | undefined): ReviewFlag[] {
  if (!measures) return [];
  const flags: ReviewFlag[] = [];
  if (measures.faces.some((f) => f.h >= FACE_MIN_HEIGHT_SHARE && f.score >= FACE_MIN_SCORE)) {
    flags.push('faces');
  }
  if (measures.tilt && Math.abs(measures.tilt.rotate) >= TILT_MIN_DEG) flags.push('tilt');
  return flags;
}

/** Curator-only review state carried on a photo record. */
export interface PhotoReviewState {
  processed: boolean;
  flags: ReviewFlag[];
  /** In the queue: flagged by hand, or auto-flagged and not yet processed. */
  queued: boolean;
  /** Roll the scan measured, in degrees, when it flagged tilt. */
  tiltDeg?: number;
}

export function reviewState(input: {
  measures: ReviewMeasures | undefined;
  manual: boolean;
  processed: boolean;
}): PhotoReviewState {
  const flags = measuredFlags(input.measures);
  if (input.manual) flags.push('manual');
  const queued = input.manual || (flags.length > 0 && !input.processed);
  return {
    processed: input.processed,
    flags,
    queued,
    ...(flags.includes('tilt') && input.measures?.tilt
      ? { tiltDeg: Math.round(input.measures.tilt.rotate * 10) / 10 }
      : {}),
  };
}

export interface ReviewScanProgress {
  running: boolean;
  /** Photos this scan set out to measure (unprocessed, not measured yet). */
  total: number;
  done: number;
  failed: number;
  startedAt: string | null;
  finishedAt: string | null;
  /** Set when the scan stopped on an error rather than finishing. */
  error: string | null;
}

export interface ReviewStatusResponse {
  scan: ReviewScanProgress;
  /** Counts over the scope asked about (the whole library by default). */
  counts: {
    photos: number;
    measured: number;
    /** Unprocessed and not measured yet: what a scan would look at. */
    unscanned: number;
    processed: number;
    queued: number;
    faces: number;
    tilt: number;
    manual: number;
  };
}

/** Scan or queue the photos these filters select; omitted means the whole library. */
export const ReviewScopeRequestSchema = z.object({ filters: ResolvedPhotoFiltersSchema.optional() });
export type ReviewScopeRequest = z.input<typeof ReviewScopeRequestSchema>;

/** GET passes the scope as one JSON query parameter. */
export const ReviewScopeQuerySchema = z.object({ filters: z.string().max(65536).optional() });

export const ReviewProcessedRequestSchema = z.object({ processed: z.boolean() });
export type ReviewProcessedRequest = z.input<typeof ReviewProcessedRequestSchema>;

export const ReviewFlagRequestSchema = z.object({ flagged: z.boolean() });
export type ReviewFlagRequest = z.input<typeof ReviewFlagRequestSchema>;

export interface ReviewQueueResponse {
  photos: PhotoQueryRecord[];
}
