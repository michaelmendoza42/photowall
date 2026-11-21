import { describe, expect, it } from 'vitest';
import { parseRoute } from '../routes.js';

describe('parseRoute', () => {
  it('reads the wall, with no PIN form and no share', () => {
    expect(parseRoute({ pathname: '/', search: '' })).toEqual({
      view: 'wall',
      pinEntry: null,
      shareId: null,
    });
  });

  it('reads the hall, with or without a trailing slash', () => {
    expect(parseRoute({ pathname: '/hall', search: '' })).toEqual({ view: 'hall' });
    expect(parseRoute({ pathname: '/hall/', search: '?s=abc' })).toEqual({ view: 'hall' });
  });

  it('reads the unlisted PIN routes', () => {
    expect(parseRoute({ pathname: '/curate', search: '' })).toMatchObject({ pinEntry: 'curator' });
    expect(parseRoute({ pathname: '/curate/', search: '' })).toMatchObject({ pinEntry: 'curator' });
    expect(parseRoute({ pathname: '/vip', search: '' })).toMatchObject({ pinEntry: 'vip' });
    expect(parseRoute({ pathname: '/elsewhere', search: '' })).toMatchObject({
      view: 'wall',
      pinEntry: null,
    });
  });

  it('reads a share link, keeping an empty parameter as present', () => {
    expect(parseRoute({ pathname: '/', search: '?s=abc123' })).toMatchObject({ shareId: 'abc123' });
    expect(parseRoute({ pathname: '/', search: '?s=' })).toMatchObject({ shareId: '' });
    expect(parseRoute({ pathname: '/', search: '?other=1' })).toMatchObject({ shareId: null });
  });
});
