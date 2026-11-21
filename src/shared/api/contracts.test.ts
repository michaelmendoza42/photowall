import { describe, expect, it } from 'vitest';
import {
  encodePhotosQuery,
  PHOTOS_PAGE_DEFAULT_LIMIT,
  PhotosQuerySchema,
  type PhotoPageQueryInput,
} from './photos.js';
import { mediaOriginalPath, mediaResourcePath, MediaQuerySchema } from './media.js';
import { NEUTRAL_EDIT, PhotoEditRequestSchema } from './edits.js';
import { ShareCreateRequestSchema, type ShareCreateRequest } from './curation.js';

/** What a server sees for a query string: repeated keys become arrays. */
function asQueryObject(params: URLSearchParams): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    query[key] = values.length === 1 ? values[0]! : values;
  }
  return query;
}

describe('photos query: encodePhotosQuery round-trips through PhotosQuerySchema', () => {
  const cases: [string, PhotoPageQueryInput][] = [
    ['empty', { filters: {}, cursor: null }],
    ['cursor and limit', { filters: {}, cursor: 'opaque', limit: 30 }],
    ['one of each list', { filters: { years: [2024], folders: ['2024/a'], excludeFolders: ['2024/a/b'] }, cursor: null }],
    [
      'several of each list',
      { filters: { years: [2023, 2024], folders: ['2023/x', '2024/y z'], excludeFolders: ['2023/x/_hidden', '2024/y z/q'] }, cursor: 'c' },
    ],
    ['starred and unprocessed', { filters: { starred: true, unprocessed: true }, cursor: null, limit: 1 }],
  ];

  for (const [name, input] of cases) {
    it(name, () => {
      const parsed = PhotosQuerySchema.parse(asQueryObject(encodePhotosQuery(input)));
      expect(parsed.cursor ?? null).toBe(input.cursor);
      expect(parsed.limit).toBe(input.limit ?? PHOTOS_PAGE_DEFAULT_LIMIT);
      expect(parsed.year ?? []).toEqual(input.filters.years ?? []);
      expect(parsed.folder ?? []).toEqual(input.filters.folders ?? []);
      expect(parsed.exclude ?? []).toEqual(input.filters.excludeFolders ?? []);
      expect(parsed.starred !== undefined).toBe(input.filters.starred ?? false);
      expect(parsed.unprocessed !== undefined).toBe(input.filters.unprocessed ?? false);
    });
  }
});

describe('media query: mediaResourcePath round-trips through MediaQuerySchema', () => {
  function queryOf(url: string): Record<string, string | string[]> {
    return asQueryObject(new URL(url, 'http://wall.test').searchParams);
  }

  it('carries the variant and format', () => {
    expect(MediaQuerySchema.parse(queryOf(mediaResourcePath('abc', 'modal', 'jpeg', 5)))).toEqual({
      variant: 'modal',
      format: 'jpeg',
    });
  });

  it('carries edit=original for the editor', () => {
    expect(MediaQuerySchema.parse(queryOf(mediaOriginalPath('abc', 'detail', 5))).edit).toBe('original');
  });
});

describe('request bodies parse what the client sends', () => {
  it('an edit request with a neutral recipe', () => {
    expect(PhotoEditRequestSchema.parse({ edit: NEUTRAL_EDIT })).toEqual({ edit: NEUTRAL_EDIT });
  });

  it('an older edit recipe gets neutral defaults for later fields', () => {
    const { perspectiveVertical, perspectiveHorizontal, lensDistortion, focal35, temperature, exposure, ...older } =
      NEUTRAL_EDIT;
    expect(PhotoEditRequestSchema.parse({ edit: older })).toEqual({ edit: NEUTRAL_EDIT });
  });

  it('a share link', () => {
    const share: ShareCreateRequest = {
      folders: ['2019/Gem Lake 2019'],
      excludeFolders: [],
      anchorPhotoId: '2a6852782dba75dd',
      zoom: 0.7,
      starred: true,
    };
    expect(ShareCreateRequestSchema.parse(share)).toEqual(share);
  });
});
