import { describe, expect, it } from 'vitest';
import { albumLabel } from './photoInfo.js';

describe('albumLabel', () => {
  it('joins the folders with " - "', () => {
    expect(albumLabel('2022/New York/Guggenheim')).toBe('2022 - New York - Guggenheim');
    expect(albumLabel('2022/New York')).toBe('2022 - New York');
    expect(albumLabel('2022')).toBe('2022');
  });

  it("drops a subfolder's year when its year folder already says it", () => {
    expect(albumLabel('2023/hong kong 2023')).toBe('2023 - hong kong');
    expect(albumLabel('2019/Gem Lake 2019')).toBe('2019 - Gem Lake');
    expect(albumLabel('2023/hong kong - feb 2023/macao')).toBe('2023 - hong kong - feb - macao');
    expect(albumLabel('2023/july 04 2023 - bbq')).toBe('2023 - july 04 - bbq');
    expect(albumLabel('2022/oct 19 2022')).toBe('2022 - oct 19');
    expect(albumLabel('2023/2023 - wedding')).toBe('2023 - wedding');
    expect(albumLabel('2023/Trip (2023)')).toBe('2023 - Trip');
  });

  it('keeps other years and years inside a date', () => {
    expect(albumLabel('2023/Recap 2022')).toBe('2023 - Recap 2022');
    expect(albumLabel('2020/2020-03-05')).toBe('2020 - 2020-03-05');
    expect(albumLabel('Profile/Shots 2020')).toBe('Profile - Shots 2020');
  });

  it('never shows the _hidden folder, and is null at the library root', () => {
    expect(albumLabel('2019/Gem Lake 2019/_hidden')).toBe('2019 - Gem Lake');
    expect(albumLabel('')).toBeNull();
  });
});
