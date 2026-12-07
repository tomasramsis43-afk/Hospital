import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { session } from '../src/lib/session';

function mockStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
    get length() { return map.size; },
    key: () => null
  };
}

beforeEach(() => {
  vi.stubGlobal('sessionStorage', mockStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('session', () => {
  it('starts empty', () => {
    expect(session.token).toBeNull();
    expect(session.user).toBeNull();
  });

  it('saves and reads token + user with the same storage keys as legacy', () => {
    session.save({ token: 'abc', user: { id: 1, username: 'admin', roles: ['super_admin'] } });
    expect(sessionStorage.getItem('token')).toBe('abc');
    expect(JSON.parse(sessionStorage.getItem('user')!)).toEqual({
      id: 1, username: 'admin', roles: ['super_admin']
    });
    expect(session.token).toBe('abc');
    expect(session.user?.roles).toEqual(['super_admin']);
  });

  it('hasRole treats super_admin as all roles', () => {
    session.save({ token: 't', user: { roles: ['super_admin'] } });
    expect(session.hasRole('cashier')).toBe(true);
  });

  it('hasRole matches any listed role', () => {
    session.save({ token: 't', user: { roles: ['reception', 'doctor'] } });
    expect(session.hasRole('cashier', 'doctor')).toBe(true);
    expect(session.hasRole('cashier')).toBe(false);
  });

  it('can() is true for super_admin and for explicit permissions', () => {
    session.save({ token: 't', user: { roles: ['super_admin'] } });
    expect(session.can('invoice:void')).toBe(true);

    session.save({ token: 't', user: { roles: ['cashier'], permissions: ['invoice:pay'] } });
    expect(session.can('invoice:pay')).toBe(true);
    expect(session.can('invoice:void')).toBe(false);
  });

  it('logout clears storage and redirects to login', () => {
    session.save({ token: 't', user: { roles: [] } });
    const href = { value: '' };
    vi.stubGlobal('location', {
      get href() { return href.value; },
      set href(v: string) { href.value = v; }
    });
    session.logout();
    expect(session.token).toBeNull();
    expect(href.value).toBe('../login/');
  });
});
