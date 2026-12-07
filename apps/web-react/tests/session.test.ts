// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOGIN_URL, session } from '../src/lib/session';

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('session', () => {
  it('has no token or user when logged out', () => {
    expect(session.token).toBeNull();
    expect(session.user).toBeNull();
  });

  it('saves and reads token + user with the legacy storage keys', () => {
    session.save({ token: 'abc', user: { id: 1, fullName: 'منى', roles: ['cashier'] } });
    expect(sessionStorage.getItem('token')).toBe('abc');
    expect(JSON.parse(sessionStorage.getItem('user')!)).toMatchObject({ id: 1, roles: ['cashier'] });
    expect(session.token).toBe('abc');
    expect(session.user?.fullName).toBe('منى');
  });

  it('treats a corrupt user entry as logged out instead of throwing', () => {
    sessionStorage.setItem('user', '{not json');
    expect(session.user).toBeNull();
  });

  it('logout clears the storage and goes to the login screen', () => {
    const fakeLocation = { href: '/screens/cashier/' };
    vi.stubGlobal('location', fakeLocation);
    session.save({ token: 't', user: { roles: ['cashier'] } });
    session.logout();
    expect(sessionStorage.length).toBe(0);
    expect(fakeLocation.href).toBe(LOGIN_URL);
  });

  describe('permissions (same rules as the server)', () => {
    it('grants what the role grants and nothing else', () => {
      session.save({ token: 't', user: { roles: ['cashier'] } });
      expect(session.can('invoice:pay')).toBe(true);
      expect(session.can('patient:merge')).toBe(false);
    });

    it('super_admin can do everything', () => {
      session.save({ token: 't', user: { roles: ['super_admin'] } });
      expect(session.can('patient:merge')).toBe(true);
      expect(session.hasRole('cashier')).toBe(true);
    });

    it('is false for everything when nobody is logged in', () => {
      expect(session.can('invoice:pay')).toBe(false);
      expect(session.hasRole('cashier')).toBe(false);
    });

    it('hasRole matches any of the given roles', () => {
      session.save({ token: 't', user: { roles: ['reception'] } });
      expect(session.hasRole('cashier', 'reception')).toBe(true);
      expect(session.hasRole('cashier')).toBe(false);
    });
  });
});
