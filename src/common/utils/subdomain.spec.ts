import { isReservedSubdomain, isValidSubdomain } from './subdomain';

describe('subdomain rules', () => {
  it.each(['sunrise', 'st-marys', 'abc', 'school2026'])('accepts %s', (s) => {
    expect(isValidSubdomain(s)).toBe(true);
  });

  it.each(['ab', '-sunrise', 'sunrise-', 'Sun', 'sun_rise', 'a.b', ''])('rejects %s', (s) => {
    expect(isValidSubdomain(s)).toBe(false);
  });

  it.each(['www', 'api', 'admin', 'WWW', 'gridlearnia'])('reserves %s', (s) => {
    expect(isReservedSubdomain(s)).toBe(true);
  });

  it('does not reserve ordinary school names', () => {
    expect(isReservedSubdomain('sunrise')).toBe(false);
  });
});
