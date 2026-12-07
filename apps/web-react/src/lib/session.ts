import { hasPermission } from '@shared/roles.js';

// Same storage keys and shape as `session` in apps/web/assets/js/api.js: a login done on a legacy screen
// is visible here and vice versa while both exist.
export interface SessionUser {
  id?: number;
  username?: string;
  fullName?: string;
  roles?: string[];
  [key: string]: unknown;
}

export const LOGIN_URL = '/screens/login/';

export const session = {
  get token(): string | null {
    return sessionStorage.getItem('token');
  },
  get user(): SessionUser | null {
    try {
      return JSON.parse(sessionStorage.getItem('user') || 'null');
    } catch {
      return null;
    }
  },
  save({ token, user }: { token: string; user: SessionUser }) {
    sessionStorage.setItem('token', token);
    sessionStorage.setItem('user', JSON.stringify(user));
  },
  logout() {
    sessionStorage.clear();
    location.href = LOGIN_URL;
  },
  /** Same rule as the server: super_admin can do everything, otherwise any of the user's roles grants it. */
  can(permission: string): boolean {
    return hasPermission(this.user?.roles ?? [], permission);
  },
  hasRole(...roles: string[]): boolean {
    const mine = this.user?.roles ?? [];
    return mine.includes('super_admin') || roles.some((r) => mine.includes(r));
  }
};
