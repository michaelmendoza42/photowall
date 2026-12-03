import type { PhotoQueryRecord } from '../../../../../../shared/api/photos.js';

/**
 * A real album's photos (2022/New York, 2026-12-03, 2,847 of its 3,223)
 * that crashed the framed wall's loop joins: frames hung after a trial's
 * frames were compacted were looked up at stale places. Ids keep each
 * photo's place in the album, since the order they hang in depends on
 * them; other cuts of it hang fine. One letter per photo: p 4000×6000,
 * l 6000×4000, x one of `ODD`. `DROPPED` ranges are left out.
 */
const SHAPES =
  'lllllllllpppllpppllpppppppppplppplllllpplppllllpllplpxllppppppplpppppplllpllpllplxlllpppllplllplllxl' +
  'llppllpllpllpllplxllllllplllllllllllpplppppppppppllllpplplllpplplpplllpllpxlllllppppllpllplppllplllp' +
  'plllplllllllplllllplplllppllllplllpllllppllpllpllplllllllpppplllpplppppplpplpllpppplpllppllllpppllpp' +
  'lllpxpllllllllpplllllplppllpppppppppllllpllppppplllpppllpppplpxplplpllplpplpppllppplllllllpppppplppl' +
  'plppppppppppplllppllxpppppllllllllllllpplppplllppllpppllpppppllllllllplpllppllplpllllpppplllppppllll' +
  'pxllpllllllxlppplxllllllpppppppllllllppplllplplxppppxllxpplllxpllllpllpplplxlllllxxlplllpplllplllplx' +
  'lllllllllppllllpxlplpllllplplllllplxplpllllpxxpxlpllllpplllxxxlppxllllppllllpplppplpppplpplppppxpllp' +
  'llpplppxxpxpppplllllllplllllllplpppppplpppllllpppllpppplllllllllllllllllllplxllplllplpplppppllllllll' +
  'lllllllplllllplplppplplllllpxlllpplpppllplllpplpppplpllllplllllllplpplplplllpppppppllpplllplppllpppp' +
  'plpllplllppxlllxppppllllllllpppppppppppplppplllllxllppllllllplllppppppllllpppllllllllllllppplllppppp' +
  'pppppllllllpplppppllpplpppppppppxxlpplpplpppplppppppplppppppppplllpllpppplxlllpllpppplpppplplpppplpl' +
  'pplppllppplllplplpplppppppppppppllppxplllllpppllppllxpppppplpllpppplxppppplpplllllplllplllplpllppppl' +
  'llllllllllpppppplpllplllppppplppplppllppplllppppplpplpppppllpplpppppllllppplppppplllllppllppllpppppl' +
  'pppplpppplpppllppllplppplplpppplppllplpppplllpllplppplppppppppppppppplllpppllpppppppllppppllplpllllp' +
  'llplllplppplpppplppllpppppppppppllplpplllllllllppppllplppppplplppllllpllpppllppllplpppppplpplllllplp' +
  'ppppppppppllppppppplppppppplpppppppppppppllllpllppppppplpppppplpplpppllplpllppppppppppplllplplllllpl' +
  'lpppppppllpppppppppppppppppppppppllllppppppppppppppllpppllllllpllllllpplpppppppppppppppppppllpppllpp' +
  'ppppppplpppppllpppppplppplpppplplppppplpllpllppppppplplpplppppplppppplppppppppppppppplppppllpppppllp' +
  'plppplpppplpllpllplpppppppppllpppllllllppppllpppxllllppplppppplplppxppppppppplplllpppppppplpppplplpp' +
  'llpplppplpppppppppplpppppllxpppllppppppppppllppplpppllpppppppllpllppppppppxpppppppllllppplppppplpllp' +
  'pplpllpplpplppppppppplpllplllplpllppppppppplpppppppppppppppppppllppplpppppppplllppplpllppppllppppppp' +
  'plxlplppppppppppplllpppplppppppppppllpppppllpppppppplppplppppplppppppllpppppppppplppppppllppplpllppl' +
  'pplplppppppppppplpppppppplppplppppppppplpppllpppppppplllppppppppplppplpppppppppplppplplppplpplpplllp' +
  'lpllppppllplplllpllplppppplpppppplpppplpplppplppllpplplpppppppllpppppllppppppppppppppplppllplppplllx' +
  'xplllllppllpllxxllppxplppllxxlllxlllpplppppllplpxlppllpxllllplpxllllpllxllpllplxlppppllppllllllllppl' +
  'lppplxllpplllllllplppplplplpplpllpllpllppppppppllppppppllppppplppppllllllplpllpplpllpplpppppllpppllp' +
  'plplxpplpppllllppplllllllllpllllppllllplpppplplppppppppppllllpppppppppppppllplppppppppplllllllllplpl' +
  'pllllpplllpplpppppppppllpppplpppllpplllpplppplpllppllllllppllpllpplppplppllllplppplplplppppplpllplpl' +
  'lllpppppllplpllpplpppppppplpllpplppppppplllllppplpppllplplpplllllllllplllpllplllpppppplplllplpppplpp' +
  'pplllllllppplplxpppppppppppppplllppllllpppppppppplllplppppppllplpxlllpplppppppllplpppplllplllpppplll' +
  'pppppllllpplllpppllpppppppllplppplplppppppplllplplplpllppppplppppppppplpppppppppppllpllpppplpppppplp' +
  'ppplpplpppppppppplppppllpppllpllplppplpplllpplplppppllppppplllpllllppppppppplppplllpplplplllppllxlll' +
  'pplllllppplplpplppllplp';
const ODD: Array<[number, number, number]> = [[53,6000,2786],[81,3831,4924],[98,3609,4540],[117,3256,4997],[174,5373,4000],[304,4000,5249],[362,3924,5222],[420,4000,4546],[501,3048,4000],[511,6000,3889],[517,5502,4000],[547,3139,3484],[552,6000,3800],[555,4478,4000],[561,5138,4000],[575,3667,5162],[581,6000,2538],[582,6000,2621],[599,6000,2947],[616,4461,2753],[635,6000,2803],[644,5384,3710],[645,4000,5247],[647,6000,3355],[659,6000,3250],[660,6000,2583],[661,6000,2561],[665,6000,3091],[695,3090,5431],[707,2391,3958],[708,2006,4059],[710,3551,4607],[776,6000,3262],[828,6000,3260],[911,4399,2731],[915,4000,1957],[949,6000,3432],[1032,2124,3032],[1033,2460,3591],[1074,3994,2756],[1136,2992,4837],[1152,3705,6000],[1168,3149,5780],[1848,3540,4612],[1867,3826,6000],[1927,3562,5047],[1974,3292,4983],[2102,6000,2912],[2399,3822,3641],[2400,3687,4000],[2414,5688,4000],[2415,3842,5573],[2420,4000,5371],[2427,3998,2707],[2428,6000,3323],[2432,5069,3828],[2448,3180,2674],[2455,3307,6000],[2463,5569,4000],[2471,3912,3793],[2479,5637,3848],[2505,5441,4000],[2604,4000,5116],[2915,5031,4000],[2965,3785,4607],[3196,3795,5285]];
const STARRED = [144,145,552,710,869,911,1187,1974,2505,2576,2604,3013];
const FEATURED = [549,3015];
const DROPPED: Array<[number, number]> = [[603,804],[2526,2601],[2801,2901]];

export function createLoopJoinCrashAlbum(): PhotoQueryRecord[] {
  const odd = new Map(ODD.map(([at, width, height]) => [at, { width, height }]));
  return [...SHAPES].flatMap((shape, index) => {
    if (DROPPED.some(([from, to]) => index >= from && index < to)) return [];
    const { width, height } = shape === 'p' ? { width: 4000, height: 6000 } : shape === 'l' ? { width: 6000, height: 4000 } : odd.get(index)!;
    return [
      {
        ...(STARRED.includes(index) ? { starred: true } : {}),
        ...(FEATURED.includes(index) ? { featured: true } : {}),
        id: `p${index}`,
        relativePath: `a/${index}.jpg`,
        directoryPath: 'a',
        filename: `${index}.jpg`,
        width,
        height,
        aspectRatio: width / height,
        fileSize: 1,
        mtimeMs: 0,
        year: 2022,
        yearSource: 'top-level' as const,
      },
    ];
  });
}
