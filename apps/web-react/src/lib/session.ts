/**
 * Session store — mirrors apps/web/assets/js/api.js `session` object.
 * Token + user live in sessionStorage under the same keys the legacy screens use.
 */

export type SessionUser = {
  id?: string | number;
  username?: string;
  fullName?: string;
  roles?: string[];
  /** Optional permission list if the API ever sends one; otherwise `can` uses roles. */
  permissions?: string[];
  branchId?: string | number | null;
  [key: string]: unknown;
};

export type SessionPayload = {
  token: string;
  user: SessionUser;
};

const TOKEN_KEY = 'token';
const USER_KEY = 'user';

function readUser(): SessionUser | null {
  try {
    const raw = sessionStorage.getItem(USER_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SessionUser;
  } catch {
    return null;
  }
}

/** Default login redirect path (relative to a screen under /screens/<name>/). */
export const logoutRedirect = '../login/';

export const session = {
  get token(): string | null {
    return sessionStorage.getItem(TOKEN_KEY);
  },

  get user(): SessionUser | null {
    return readUser();
  },

  save({ token, user }: SessionPayload): void {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USER_KEY, JSON.stringify(user));
  },

  clear(): void {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
  },

  /** Clears storage and navigates to the login screen (same behaviour as legacy). */
  logout(): void {
    sessionStorage.clear();
    if (typeof location !== 'undefined') {
      location.href = logoutRedirect;
    }
  },

  /** True when the user holds any of the given roles, or is super_admin. */
  hasRole(...roles: string[]): boolean {
    const userRoles = this.user?.roles ?? [];
    if (userRoles.includes('super_admin')) return true;
    return roles.some((r) => userRoles.includes(r));
  },

  /**
   * Permission check used by migrated screens (`session.can('invoice:pay')`).
   * - super_admin → always true
   * - if `user.permissions` is present → membership check
   * - otherwise false (screens that need role-only checks should use `hasRole`)
   */
  can(permission: string): boolean {
    const userRoles = this.user?.roles ?? [];
    if (userRoles.includes('super_admin')) return true;
    const perms = this.user?.permissions;
    if (Array.isArray(perms)) return perms.includes(permission);
    return false;
  }
};
