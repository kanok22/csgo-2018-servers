// Vercel serverless MCP (Model Context Protocol) JSON-RPC 2.0 endpoint for Family addon Lua API
import fs from 'fs';
import path from 'path';

const DOC_URL = 'https://www.hvhlegacy.info/lua-api.md';
const SERVER_INFO = {
  name: 'family-lua-api',
  version: '1.6.0'
};
const PROTOCOL_VERSION = '2024-11-05';

let cachedDocs = null;

async function loadLuaDocs() {
  if (cachedDocs) return cachedDocs;

  try {
    const localPath = path.join(process.cwd(), 'lua-api.md');
    if (fs.existsSync(localPath)) {
      cachedDocs = fs.readFileSync(localPath, 'utf8');
      return cachedDocs;
    }
  } catch (e) {}

  const res = await fetch(DOC_URL);
  if (!res.ok) {
    throw new Error(`failed to load lua-api.md (${res.status})`);
  }
  cachedDocs = await res.text();
  return cachedDocs;
}

function splitSections(markdown) {
  const lines = markdown.split(/\r?\n/);
  const sections = [];
  let current = { title: 'Overview', level: 1, lines: [] };

  for (const line of lines) {
    const match = line.match(/^(#{1,3})\s+(.+)$/);
    if (match) {
      if (current.lines.length > 0) {
        sections.push({ ...current, content: current.lines.join('\n').trim() });
      }
      current = {
        title: match[2].trim(),
        level: match[1].length,
        lines: [line]
      };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.length > 0) {
    sections.push({ ...current, content: current.lines.join('\n').trim() });
  }
  return sections;
}

function searchDocs(markdown, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) {
    return 'Please provide a non-empty search query.';
  }

  const sections = splitSections(markdown);
  const matches = [];

  for (const sec of sections) {
    if (sec.title.toLowerCase().includes(q) || sec.content.toLowerCase().includes(q)) {
      matches.push(sec.content);
    }
  }

  if (matches.length === 0) {
    return `No matches found for "${query}".`;
  }

  const combined = matches.join('\n\n---\n\n');
  if (combined.length > 32000) {
    return combined.slice(0, 32000) + `\n\n... [truncated; ${matches.length} matching sections total. Refine your query for more specific results.]`;
  }
  return combined;
}

function getSectionOrFull(markdown, sectionQuery) {
  const q = String(sectionQuery || '').trim().toLowerCase();
  if (!q) return markdown;

  const sections = splitSections(markdown);
  const matched = sections.filter(s => s.title.toLowerCase().includes(q));
  if (matched.length === 0) {
    const toc = sections.map(s => `${'  '.repeat(s.level - 1)}- ${s.title}`).join('\n');
    return `Section "${sectionQuery}" not found. Available sections:\n${toc}`;
  }
  return matched.map(s => s.content).join('\n\n---\n\n');
}

const TOOLS = [
  {
    name: 'get_lua_api',
    description: 'Returns the Family addon Lua 5.4 API documentation (resolver scripting, callbacks, UI, render, menu.tab, game events, offsets). Optionally filter by section title.',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          description: 'Optional section heading filter (e.g. "Resolver callbacks", "render", "ui", "Offsets", "1.6"). Omit for the full documentation.'
        }
      }
    }
  },
  {
    name: 'search_lua_api',
    description: 'Search the Family addon Lua API documentation for specific functions, callbacks, fields, offsets, or keywords.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search term (e.g. "set_yaw", "render.text", "menu.tab", "on_stand", "entity.get_prop").'
        }
      },
      required: ['query']
    }
  }
];

const RESOURCES = [
  {
    uri: 'lua://api/docs',
    name: 'Family Addon Lua API Documentation',
    description: 'Complete Markdown reference for the Family addon Lua 5.4 scripting API (v1.6).',
    mimeType: 'text/markdown'
  }
];

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') {
    return jsonRpcError(null, -32600, 'Invalid Request');
  }

  const { id, method, params } = msg;

  // Notifications have no id and expect no response body
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }

  if (method === 'ping') {
    return jsonRpcResult(id, {});
  }

  if (method === 'initialize') {
    return jsonRpcResult(id, {
      protocolVersion: PROTOCOL_VERSION,
      serverInfo: SERVER_INFO,
      capabilities: {
        tools: {},
        resources: {}
      }
    });
  }

  if (method === 'tools/list') {
    return jsonRpcResult(id, { tools: TOOLS });
  }

  if (method === 'tools/call') {
    const toolName = params && params.name;
    const args = (params && params.arguments) || {};
    const docs = await loadLuaDocs();

    if (toolName === 'get_lua_api') {
      const text = getSectionOrFull(docs, args.section);
      return jsonRpcResult(id, {
        content: [{ type: 'text', text }]
      });
    }

    if (toolName === 'search_lua_api') {
      const text = searchDocs(docs, args.query);
      return jsonRpcResult(id, {
        content: [{ type: 'text', text }]
      });
    }

    return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
  }

  if (method === 'resources/list') {
    return jsonRpcResult(id, { resources: RESOURCES });
  }

  if (method === 'resources/read') {
    const uri = params && params.uri;
    if (uri !== 'lua://api/docs') {
      return jsonRpcError(id, -32602, `Unknown resource URI: ${uri}`);
    }
    const docs = await loadLuaDocs();
    return jsonRpcResult(id, {
      contents: [
        {
          uri: 'lua://api/docs',
          mimeType: 'text/markdown',
          text: docs
        }
      ]
    });
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'GET') {
    return res.status(200).json({
      name: SERVER_INFO.name,
      version: SERVER_INFO.version,
      protocol: 'MCP JSON-RPC 2.0 over HTTP',
      protocolVersion: PROTOCOL_VERSION,
      endpoint: 'https://www.hvhlegacy.info/api/lua-mcp',
      llms_txt: 'https://www.hvhlegacy.info/llms.txt',
      raw_markdown: DOC_URL,
      docs_page: 'https://www.hvhlegacy.info/lua',
      tools: TOOLS.map(t => ({ name: t.name, description: t.description })),
      resources: RESOURCES
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    let body = req.body;
    if (typeof body === 'string') {
      body = JSON.parse(body);
    }

    if (Array.isArray(body)) {
      const results = [];
      for (const item of body) {
        const out = await handleRpcMessage(item);
        if (out !== null) results.push(out);
      }
      if (results.length === 0) return res.status(204).end();
      return res.status(200).json(results);
    }

    const out = await handleRpcMessage(body);
    if (out === null) {
      return res.status(204).end();
    }
    return res.status(200).json(out);
  } catch (err) {
    return res.status(400).json(jsonRpcError(null, -32700, `Parse/execution error: ${err.message || err}`));
  }
}
