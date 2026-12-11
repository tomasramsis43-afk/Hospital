/** A short, readable name for a browser user agent: "Chrome · Windows". */
export function deviceName(ua?: string | null): string {
  if (!ua) return 'جهاز غير معروف';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /node|undici|curl/i.test(ua) ? 'برنامج' : 'متصفح';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS'
    : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} · ${os}` : browser;
}

export type SessionRow = {
  id: string; userId: number; username: string; fullName: string; roles: string[];
  ip: string | null; userAgent: string | null; mfa: boolean; createdAt: string; lastSeenAt: string; current: boolean;
};
