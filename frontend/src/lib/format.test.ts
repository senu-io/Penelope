import {
  formatAbsoluteTime,
  formatEur,
  formatQuantity,
  formatRelativeTime,
  formatSignedDelta,
} from './format';

describe('format helpers', () => {
  it('formats EUR amounts with two decimal places', () => {
    expect(formatEur('1250.5')).toBe('€1,250.50');
    expect(formatEur('0.00')).toBe('€0.00');
    expect(formatEur(42)).toBe('€42.00');
  });

  it('normalizes quantities and signed deltas cleanly', () => {
    expect(formatQuantity('14.0000', false)).toBe('14');
    expect(formatQuantity('1250.0000', false)).toBe('1,250');
    expect(formatQuantity('2.3750', true)).toBe('2.375');
    expect(formatSignedDelta('10.0000', false)).toBe('+10');
    expect(formatSignedDelta('-4.5000', true)).toBe('-4.5');
    expect(formatSignedDelta('0', true)).toBe('0');
  });

  it('formats relative and absolute UTC timestamps', () => {
    const now = new Date('2026-12-04T20:00:00Z');
    expect(formatRelativeTime('2026-12-04T19:59:30Z', now)).toBe('Just now');
    expect(formatRelativeTime('2026-12-04T19:48:00Z', now)).toBe('12 min ago');
    expect(formatRelativeTime('2026-12-04T17:00:00Z', now)).toBe('3 hr ago');
    expect(formatRelativeTime('2026-12-01T20:00:00Z', now)).toBe('3 days ago');
    expect(formatRelativeTime('2026-11-10T10:15:00Z', now)).toBe('Nov 10, 2026');
    expect(formatAbsoluteTime('2026-12-04T19:45:00Z')).toBe('2026-12-04 19:45 UTC');
  });
});
