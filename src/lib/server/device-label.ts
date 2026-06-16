/**
 * Best-effort User-Agent → friendly device label, e.g. "Chrome · macOS".
 * Intentionally tiny: this is for a human-readable "your devices" list, not
 * analytics. Unknown agents fall back to "Unknown device".
 */
export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return 'Unknown device';

  // Browser / app (order matters — Edge/Chrome both contain "Chrome").
  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Version\/.*Safari/i.test(ua) || /Safari\//i.test(ua)) browser = 'Safari';

  // Platform.
  let os = '';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return os ? `${browser} · ${os}` : browser;
}
