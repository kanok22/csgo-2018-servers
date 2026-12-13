// Stateless Discord OAuth2 endpoint (login, callback, me, logout)
import crypto from 'crypto';
import {
  SESSION_COOKIE,
  STATE_COOKIE,
  buildCookie,
  getOrigin,
  isAdminUser,
  parseCookies,
  readSession,
  signSession
} from './_session.js';

const SESSION_MAX_AGE = 14 * 24 * 60 * 60;

function redirect(res, location, cookies) {
  if (cookies && cookies.length > 0) {
    res.setHeader('Set-Cookie', cookies);
  }
  res.setHeader('Location', location);
  return res.status(302).end();
}

function getDiscordAvatarUrl(u) {
  if (u.avatar) {
    const ext = u.avatar.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.${ext}?size=64`;
  }
  try {
    const idx = Number((BigInt(u.id) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
  } catch (e) {
    return 'https://cdn.discordapp.com/embed/avatars/0.png';
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const action = String((req.query && req.query.action) || 'me').toLowerCase();
  const clientId = process.env.DISCORD_CLIENT_ID || '';
  const clientSecret = process.env.DISCORD_CLIENT_SECRET || '';
  const discordConfigured = Boolean(clientId && clientSecret);
  const storageConfigured = Boolean(process.env.GITHUB_TOKEN && process.env.FORUM_GIST_ID);

  if (action === 'me') {
    const user = readSession(req);
    return res.status(200).json({
      user: user ? { ...user, isAdmin: isAdminUser(user.id) } : null,
      discordConfigured,
      storageConfigured
    });
  }

  if (action === 'logout') {
    res.setHeader('Set-Cookie', [buildCookie(SESSION_COOKIE, '', 0, req)]);
    if (req.method === 'GET') {
      return redirect(res, '/forum', [buildCookie(SESSION_COOKIE, '', 0, req)]);
    }
    return res.status(200).json({ ok: true });
  }

  if (action === 'login') {
    if (!discordConfigured) {
      return redirect(res, '/forum?error=discord_not_configured');
    }

    const state = crypto.randomBytes(16).toString('hex');
    const redirectUri = process.env.DISCORD_REDIRECT_URI || `${getOrigin(req)}/api/auth/callback`;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'identify',
      state
    });

    return redirect(
      res,
      `https://discord.com/oauth2/authorize?${params.toString()}`,
      [buildCookie(STATE_COOKIE, state, 600, req)]
    );
  }

  if (action === 'callback') {
    if (!discordConfigured) {
      return redirect(res, '/forum?error=discord_not_configured');
    }

    const code = req.query && req.query.code ? String(req.query.code) : '';
    const state = req.query && req.query.state ? String(req.query.state) : '';
    const cookies = parseCookies(req);
    const expectedState = cookies[STATE_COOKIE] || '';

    if (!code || !state || !expectedState || state !== expectedState) {
      return redirect(res, '/forum?error=invalid_oauth_state', [buildCookie(STATE_COOKIE, '', 0, req)]);
    }

    try {
      const redirectUri = process.env.DISCORD_REDIRECT_URI || `${getOrigin(req)}/api/auth/callback`;
      const tokenBody = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri
      });

      const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: tokenBody.toString()
      });

      if (!tokenRes.ok) {
        return redirect(res, '/forum?error=token_exchange_failed', [buildCookie(STATE_COOKIE, '', 0, req)]);
      }

      const tokenData = await tokenRes.json();
      if (!tokenData.access_token) {
        return redirect(res, '/forum?error=no_access_token', [buildCookie(STATE_COOKIE, '', 0, req)]);
      }

      const userRes = await fetch('https://discord.com/api/users/@me', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` }
      });

      if (!userRes.ok) {
        return redirect(res, '/forum?error=user_fetch_failed', [buildCookie(STATE_COOKIE, '', 0, req)]);
      }

      const u = await userRes.json();
      const sessionToken = signSession({
        id: u.id,
        username: u.username,
        displayName: u.global_name || u.username,
        avatar: getDiscordAvatarUrl(u)
      });

      return redirect(res, '/forum', [
        buildCookie(SESSION_COOKIE, sessionToken, SESSION_MAX_AGE, req),
        buildCookie(STATE_COOKIE, '', 0, req)
      ]);
    } catch (err) {
      return redirect(res, '/forum?error=oauth_error', [buildCookie(STATE_COOKIE, '', 0, req)]);
    }
  }

  return res.status(400).json({ error: 'Unknown auth action' });
}
