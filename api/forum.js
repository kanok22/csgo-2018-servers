// Zero-database forum backend for Lua scripts & CS:GO configs backed by a single GitHub Gist
import crypto from 'crypto';
import { isAdminUser, readSession } from './_session.js';

const INDEX_FILE = 'forum-index.json';
const MAX_CONTENT_BYTES = 150 * 1024; // 150 KB
const MAX_TITLE_LEN = 80;
const MAX_DESC_LEN = 400;
const CACHE_TTL_MS = 5000;
const UPLOAD_COOLDOWN_MS = 8000;

const ALLOWED_EXTS = {
  lua: ['.lua'],
  config: ['.cfg', '.json', '.txt', '.ini']
};

let gistCache = null;
let gistCacheTime = 0;
const lastUploadByUser = new Map();

function getStorageConfig() {
  const token = process.env.GITHUB_TOKEN || '';
  const gistId = process.env.FORUM_GIST_ID || '';
  return { token, gistId, configured: Boolean(token && gistId) };
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'hvhlegacy-forum',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}

async function fetchGist(token, gistId, forceFresh = false) {
  if (!forceFresh && gistCache && Date.now() - gistCacheTime < CACHE_TTL_MS) {
    return gistCache;
  }

  const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
    headers: githubHeaders(token)
  });

  if (!res.ok) {
    throw new Error(`GitHub Gist read failed (${res.status})`);
  }

  const data = await res.json();
  gistCache = data;
  gistCacheTime = Date.now();
  return data;
}

async function patchGist(token, gistId, files) {
  const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
    method: 'PATCH',
    headers: {
      ...githubHeaders(token),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ files })
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`GitHub Gist write failed (${res.status}): ${errText.slice(0, 140)}`);
  }

  const data = await res.json();
  gistCache = data;
  gistCacheTime = Date.now();
  return data;
}

async function readGistFileContent(fileObj) {
  if (!fileObj) return null;
  if (!fileObj.truncated && typeof fileObj.content === 'string') {
    return fileObj.content;
  }
  if (fileObj.raw_url) {
    const res = await fetch(fileObj.raw_url);
    if (res.ok) return await res.text();
  }
  return fileObj.content || '';
}

async function parseIndex(gist) {
  const files = (gist && gist.files) || {};
  const indexFile = files[INDEX_FILE];
  if (!indexFile) return [];
  const raw = await readGistFileContent(indexFile);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function sanitizeFilename(rawName, type) {
  const base = String(rawName || '')
    .replace(/[/\\]/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 64);

  const allowed = ALLOWED_EXTS[type] || ['.txt'];
  const defaultExt = allowed[0];

  if (!base) {
    return type === 'lua' ? 'script.lua' : 'config.cfg';
  }

  const lower = base.toLowerCase();
  if (allowed.some((ext) => lower.endsWith(ext))) {
    return base;
  }
  return `${base}${defaultExt}`;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { token, gistId, configured } = getStorageConfig();

  // GET: list posts, preview single post, or download file
  if (req.method === 'GET') {
    if (!configured) {
      return res.status(200).json({ configured: false, posts: [] });
    }

    try {
      const gist = await fetchGist(token, gistId);
      const posts = await parseIndex(gist);
      const targetId = req.query && req.query.id ? String(req.query.id).trim() : '';

      if (targetId) {
        const post = posts.find((p) => p.id === targetId);
        if (!post) {
          return res.status(404).json({ error: 'Item not found' });
        }

        const fileKey = `item_${post.id}.txt`;
        const content = await readGistFileContent(gist.files && gist.files[fileKey]);
        if (content === null) {
          return res.status(404).json({ error: 'File content missing' });
        }

        if (req.query.download === '1') {
          // Best-effort download counter increment
          post.downloads = (Number(post.downloads) || 0) + 1;
          patchGist(token, gistId, {
            [INDEX_FILE]: { content: JSON.stringify(posts, null, 2) }
          }).catch(() => {});

          const safeName = sanitizeFilename(post.filename, post.type);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
          return res.status(200).send(content);
        }

        return res.status(200).json({ post, content });
      }

      posts.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      return res.status(200).json({ configured: true, posts });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Failed to load forum items' });
    }
  }

  // POST: upload a new Lua script or config
  if (req.method === 'POST') {
    const user = readSession(req);
    if (!user) {
      return res.status(401).json({ error: 'Login with Discord to upload' });
    }

    if (!configured) {
      return res.status(503).json({ error: 'Forum storage is not configured on the server yet' });
    }

    const lastTime = lastUploadByUser.get(user.id) || 0;
    if (Date.now() - lastTime < UPLOAD_COOLDOWN_MS) {
      return res.status(429).json({ error: 'Please wait a few seconds before uploading again' });
    }

    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch (e) {
        return res.status(400).json({ error: 'Invalid JSON body' });
      }
    }

    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'Missing upload payload' });
    }

    const type = body.type === 'config' ? 'config' : body.type === 'lua' ? 'lua' : '';
    if (!type) {
      return res.status(400).json({ error: 'Type must be "lua" or "config"' });
    }

    const title = String(body.title || '').trim().slice(0, MAX_TITLE_LEN);
    if (title.length < 2) {
      return res.status(400).json({ error: 'Title must be at least 2 characters' });
    }

    const description = String(body.description || '').trim().slice(0, MAX_DESC_LEN);
    const content = typeof body.content === 'string' ? body.content : '';
    const contentBytes = Buffer.byteLength(content, 'utf8');

    if (contentBytes === 0) {
      return res.status(400).json({ error: 'File content cannot be empty' });
    }
    if (contentBytes > MAX_CONTENT_BYTES) {
      return res.status(413).json({ error: 'File exceeds 150 KB limit' });
    }

    const filename = sanitizeFilename(body.filename || title, type);
    const id = crypto.randomBytes(6).toString('hex');
    const lines = content.split(/\r?\n/).length;

    const newPost = {
      id,
      type,
      title,
      description,
      filename,
      size: contentBytes,
      lines,
      author: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        avatar: user.avatar
      },
      downloads: 0,
      createdAt: Date.now()
    };

    try {
      const gist = await fetchGist(token, gistId, true);
      const posts = await parseIndex(gist);
      posts.unshift(newPost);

      await patchGist(token, gistId, {
        [INDEX_FILE]: { content: JSON.stringify(posts, null, 2) },
        [`item_${id}.txt`]: { content }
      });

      lastUploadByUser.set(user.id, Date.now());
      return res.status(201).json({ post: newPost });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Failed to save upload' });
    }
  }

  // DELETE: author or admin removes an item
  if (req.method === 'DELETE') {
    const user = readSession(req);
    if (!user) {
      return res.status(401).json({ error: 'Login required' });
    }

    if (!configured) {
      return res.status(503).json({ error: 'Forum storage is not configured' });
    }

    const targetId = req.query && req.query.id ? String(req.query.id).trim() : '';
    if (!targetId) {
      return res.status(400).json({ error: 'Missing id parameter' });
    }

    try {
      const gist = await fetchGist(token, gistId, true);
      const posts = await parseIndex(gist);
      const idx = posts.findIndex((p) => p.id === targetId);
      if (idx === -1) {
        return res.status(404).json({ error: 'Item not found' });
      }

      const post = posts[idx];
      const isOwner = post.author && String(post.author.id) === String(user.id);
      if (!isOwner && !isAdminUser(user.id)) {
        return res.status(403).json({ error: 'You can only delete your own uploads' });
      }

      posts.splice(idx, 1);
      await patchGist(token, gistId, {
        [INDEX_FILE]: { content: JSON.stringify(posts, null, 2) },
        [`item_${targetId}.txt`]: null
      });

      return res.status(200).json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Failed to delete item' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
