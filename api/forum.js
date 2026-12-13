// Zero-database forum backend for Lua scripts & CS:GO configs
// Uses GitHub Gist if GITHUB_TOKEN + FORUM_GIST_ID are configured, otherwise built-in memory store.
import crypto from 'crypto';

const INDEX_FILE = 'forum-index.json';
const MAX_CONTENT_BYTES = 150 * 1024; // 150 KB
const MAX_TITLE_LEN = 80;
const MAX_DESC_LEN = 400;
const MAX_USERNAME_LEN = 24;
const CACHE_TTL_MS = 5000;
const UPLOAD_COOLDOWN_MS = 5000;

const ALLOWED_EXTS = {
  lua: ['.lua'],
  config: ['.cfg', '.json', '.txt', '.ini']
};

let gistCache = null;
let gistCacheTime = 0;
const lastUploadByToken = new Map();

// Zero-config in-memory fallback when Gist env vars are not set
const memoryPosts = [];
const memoryContents = new Map();

function getStorageConfig() {
  const token = process.env.GITHUB_TOKEN || '';
  const gistId = process.env.FORUM_GIST_ID || '';
  return { token, gistId, useGist: Boolean(token && gistId) };
}

function hashToken(rawToken) {
  if (!rawToken) return '';
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex').slice(0, 16);
}

function toPublicPost(p) {
  return {
    id: p.id,
    type: p.type,
    title: p.title,
    description: p.description || '',
    filename: p.filename,
    size: p.size || 0,
    lines: p.lines || 0,
    author: {
      name: (p.author && p.author.name) || 'anon'
    },
    authorHash: p.authorHash || '',
    downloads: Number(p.downloads) || 0,
    createdAt: p.createdAt || Date.now()
  };
}

function sanitizeUsername(raw) {
  return String(raw || '')
    .replace(/[\r\n\t<>]/g, '')
    .trim()
    .slice(0, MAX_USERNAME_LEN);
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

async function parseGistIndex(gist) {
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

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Author-Token');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { token, gistId, useGist } = getStorageConfig();

  // GET: list posts, preview single post, or download raw file
  if (req.method === 'GET') {
    const targetId = req.query && req.query.id ? String(req.query.id).trim() : '';

    try {
      let posts = [];
      let gist = null;

      if (useGist) {
        gist = await fetchGist(token, gistId);
        posts = await parseGistIndex(gist);
      } else {
        posts = memoryPosts;
      }

      if (targetId) {
        const post = posts.find((p) => p.id === targetId);
        if (!post) {
          return res.status(404).json({ error: 'Item not found' });
        }

        const content = useGist
          ? await readGistFileContent(gist.files && gist.files[`item_${post.id}.txt`])
          : (memoryContents.has(post.id) ? memoryContents.get(post.id) : null);

        if (content === null) {
          return res.status(404).json({ error: 'File content missing' });
        }

        if (req.query.download === '1') {
          post.downloads = (Number(post.downloads) || 0) + 1;
          if (useGist) {
            patchGist(token, gistId, {
              [INDEX_FILE]: { content: JSON.stringify(posts, null, 2) }
            }).catch(() => {});
          }
          const safeName = sanitizeFilename(post.filename, post.type);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
          return res.status(200).send(content);
        }

        return res.status(200).json({ post: toPublicPost(post), content });
      }

      const sorted = [...posts]
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .map(toPublicPost);

      return res.status(200).json({
        storage: useGist ? 'gist' : 'memory',
        posts: sorted
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Failed to load forum items' });
    }
  }

  // POST: upload a new Lua script or config
  if (req.method === 'POST') {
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

    const authorName = sanitizeUsername(body.authorName);
    if (authorName.length < 2) {
      return res.status(400).json({ error: 'Username must be at least 2 characters' });
    }

    const rawAuthorToken = String(body.authorToken || (req.headers && req.headers['x-author-token']) || '').trim();
    if (rawAuthorToken.length < 8) {
      return res.status(400).json({ error: 'Missing user session token' });
    }

    const authorHash = hashToken(rawAuthorToken);
    const lastTime = lastUploadByToken.get(authorHash) || 0;
    if (Date.now() - lastTime < UPLOAD_COOLDOWN_MS) {
      return res.status(429).json({ error: 'Please wait a few seconds before uploading again' });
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
      author: { name: authorName },
      authorHash,
      downloads: 0,
      createdAt: Date.now()
    };

    try {
      if (useGist) {
        const gist = await fetchGist(token, gistId, true);
        const posts = await parseGistIndex(gist);
        posts.unshift(newPost);

        await patchGist(token, gistId, {
          [INDEX_FILE]: { content: JSON.stringify(posts, null, 2) },
          [`item_${id}.txt`]: { content }
        });
      } else {
        memoryPosts.unshift(newPost);
        memoryContents.set(id, content);
      }

      lastUploadByToken.set(authorHash, Date.now());
      return res.status(201).json({
        storage: useGist ? 'gist' : 'memory',
        post: toPublicPost(newPost)
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Failed to save upload' });
    }
  }

  // DELETE: owner (matching token hash) or admin removes an item
  if (req.method === 'DELETE') {
    const targetId = req.query && req.query.id ? String(req.query.id).trim() : '';
    if (!targetId) {
      return res.status(400).json({ error: 'Missing id parameter' });
    }

    const rawAuthorToken = String(
      (req.headers && req.headers['x-author-token']) || (req.query && req.query.token) || ''
    ).trim();

    if (!rawAuthorToken) {
      return res.status(401).json({ error: 'Missing author token' });
    }

    const reqHash = hashToken(rawAuthorToken);
    const adminToken = process.env.ADMIN_TOKEN || '';
    const isAdmin = Boolean(adminToken && rawAuthorToken === adminToken);

    try {
      if (useGist) {
        const gist = await fetchGist(token, gistId, true);
        const posts = await parseGistIndex(gist);
        const idx = posts.findIndex((p) => p.id === targetId);
        if (idx === -1) {
          return res.status(404).json({ error: 'Item not found' });
        }

        const post = posts[idx];
        if (!isAdmin && post.authorHash !== reqHash) {
          return res.status(403).json({ error: 'You can only delete your own uploads' });
        }

        posts.splice(idx, 1);
        await patchGist(token, gistId, {
          [INDEX_FILE]: { content: JSON.stringify(posts, null, 2) },
          [`item_${targetId}.txt`]: null
        });
      } else {
        const idx = memoryPosts.findIndex((p) => p.id === targetId);
        if (idx === -1) {
          return res.status(404).json({ error: 'Item not found' });
        }
        const post = memoryPosts[idx];
        if (!isAdmin && post.authorHash !== reqHash) {
          return res.status(403).json({ error: 'You can only delete your own uploads' });
        }
        memoryPosts.splice(idx, 1);
        memoryContents.delete(targetId);
      }

      return res.status(200).json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Failed to delete item' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
