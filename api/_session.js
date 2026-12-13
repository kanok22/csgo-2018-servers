// Stateless HMAC-SHA256 signed cookie session helpers (no database required)
import crypto from 'crypto';

export const SESSION_COOKIE = 'fh_session';
export const STATE_COOKIE = 'fh_oauth_state';
const SESSION_MAX_AGE = 14 * 24 * 60 * 60; // 14 days

export function getSessionSecret() {
  return process.env.SESSION_SECRET || process.env.DISCORD_CLIENT_SECRET || '';
}

export function parseCookies(req) {
  const header = (req && req.headers && req.headers.cookie) || '';
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch (e) {
        out[key] = val;
      }
    }
  }
  return out;
}

export function signSession(user) {
  const secret = getSessionSecret();
  if (!secret) throw new Error('SESSION_SECRET or DISCORD_CLIENT_SECRET is not configured');

  const payload = {
    id: String(user.id),
    username: String(user.username || ''),
    displayName: String(user.displayName || user.username || ''),
    avatar: String(user.avatar || ''),
    exp: Date.now() + SESSION_MAX_AGE * 1000
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function readSession(req) {
  const secret = getSessionSecret();
  if (!secret) return null;

  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token || typeof token !== 'string') return null;

  const dotIdx = token.indexOf('.');
  if (dotIdx === -1) return null;

  const payloadB64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!payloadB64 || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!data || !data.id || typeof data.exp !== 'number' || Date.now() > data.exp) {
      return null;
    }
    return {
      id: String(data.id),
      username: String(data.username || ''),
      displayName: String(data.displayName || data.username || ''),
      avatar: String(data.avatar || '')
    };
  } catch (e) {
    return null;
  }
}

export function isSecureRequest(req) {
  const proto = (req && req.headers && req.headers['x-forwarded-proto']) || '';
  if (String(proto).includes('https')) return true;
  if (process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') return true;
  return false;
}

export function buildCookie(name, value, maxAgeSeconds, req) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function getOrigin(req) {
  const host = (req && req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'www.hvhlegacy.info';
  const proto = (req && req.headers && req.headers['x-forwarded-proto']) || (String(host).startsWith('localhost') ? 'http' : 'https');
  return `${proto}://${host}`;
}

export function isAdminUser(userId) {
  const raw = process.env.ADMIN_DISCORD_IDS || '';
  if (!raw || !userId) return false;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(String(userId));
}
