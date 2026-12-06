// Same storage keys as apps/web/assets/js/api.js, so a login done on a legacy screen works here and vice versa.
export interface SessionUser { id?: number; username?: string; fullName?: string; role?: string; [k: string]: unknown }

export const session = {
  get token(): string | null { return sessionStorage.getItem('token'); },
  get user(): SessionUser | null { return JSON.parse(sessionStorage.getItem('user') || 'null'); },
  save({ token, user }: { token: string; user: SessionUser }) {
    sessionStorage.setItem('token', token);
    sessionStorage.setItem('user', JSON.stringify(user));
  },
  logout() {
    sessionStorage.clear();
    location.href = '/screens/login/';
  }
};
