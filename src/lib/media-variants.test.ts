import { describe, expect, it } from 'vitest';
import { variantSrcSet } from './media-variants';

const base = 'https://media.example.com';
const key = `${base}/covers/${'a'.repeat(64)}.webp`;

describe('variantSrcSet', () => {
  it('lists the narrower copies and the upload itself', () => {
    expect(variantSrcSet(key, 1600, base)).toBe(
      `${base}/covers/${'a'.repeat(64)}.w384.webp 384w, ${base}/covers/${'a'.repeat(64)}.w768.webp 768w, ${key} 1600w`,
    );
  });

  it('skips copies that would be as wide as the upload', () => {
    expect(variantSrcSet(key, 768, base)).toBe(`${base}/covers/${'a'.repeat(64)}.w384.webp 384w, ${key} 768w`);
    expect(variantSrcSet(key, 300, base)).toBe(`${key} 300w`);
  });

  it('is null for mirrored originals and other hosts', () => {
    expect(variantSrcSet(`${base}/collabs/x/cover-abc.jpg`, 1200, base)).toBeNull();
    expect(variantSrcSet(`https://other.example.com/covers/${'a'.repeat(64)}.webp`, 1200, base)).toBeNull();
  });
});
