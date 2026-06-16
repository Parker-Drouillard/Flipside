import { describe, it, expect } from 'vitest';
import { shouldShowWhatsNew } from './whats-new';

describe('shouldShowWhatsNew', () => {
  it('does not show on first-ever load (no stored version)', () => {
    expect(shouldShowWhatsNew(null, '0.3.0')).toBe(false);
    expect(shouldShowWhatsNew(undefined, '0.3.0')).toBe(false);
    expect(shouldShowWhatsNew('', '0.3.0')).toBe(false);
  });

  it('shows when the stored version differs from the running one', () => {
    expect(shouldShowWhatsNew('0.2.0', '0.3.0')).toBe(true);
  });

  it('does not show when the stored version matches', () => {
    expect(shouldShowWhatsNew('0.3.0', '0.3.0')).toBe(false);
  });
});
