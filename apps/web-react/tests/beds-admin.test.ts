import { describe, expect, it } from 'vitest';
import { nextCode } from '../src/screens/settings/bed-code';

describe('nextCode', () => {
  it('moves to the next bed in the same series and keeps the zero padding', () => {
    expect(nextCode('M-09')).toBe('M-10');
    expect(nextCode('ICU-1')).toBe('ICU-2');
    expect(nextCode('205')).toBe('206');
  });
  it('leaves the field empty when the code has no number to count from', () => {
    expect(nextCode('VIP')).toBe('');
  });
});
