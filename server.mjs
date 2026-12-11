import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const PORT = Number(process.env.PORT || 3080);
const HOST = process.env.HOST || '0.0.0.0';

function getLanUrls(port) {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function ensureDataDir() {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBody(req, maxBytes = 15 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sanitizeId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);

    // Health check
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, service: 'pea-meter-audit', timestamp: new Date().toISOString() });
    }

    // Network info for opening on mobile devices on the same Wi-Fi
    if (pathname === '/api/network-info' && req.method === 'GET') {
      return sendJson(res, 200, {
        port: PORT,
        localhostUrl: `http://127.0.0.1:${PORT}`,
        lanUrls: getLanUrls(PORT),
      });
    }

    // List saved audit sessions on disk
    if (pathname === '/api/sessions' && req.method === 'GET') {
      await ensureDataDir();
      const files = await fs.readdir(DATA_DIR);
      const sessions = [];
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        try {
          const raw = await fs.readFile(path.join(DATA_DIR, file), 'utf8');
          const data = JSON.parse(raw);
          sessions.push({
            id: data.id || file.replace(/\.json$/, ''),
            updatedAt: data.updatedAt,
            meta: data.meta || {},
            masterCount: Array.isArray(data.master) ? data.master.length : 0,
            scanCount: Array.isArray(data.scanLogs) ? data.scanLogs.length : 0,
          });
        } catch {
          // Ignore malformed files
        }
      }
      sessions.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      return sendJson(res, 200, { sessions });
    }

    // Save or update an audit session
    if (pathname === '/api/sessions' && req.method === 'POST') {
      await ensureDataDir();
      const raw = await readBody(req);
      const payload = JSON.parse(raw);
      const id = sanitizeId(payload.id) || `audit-${Date.now()}`;
      const record = {
        ...payload,
        id,
        updatedAt: new Date().toISOString(),
      };
      await fs.writeFile(path.join(DATA_DIR, `${id}.json`), JSON.stringify(record, null, 2), 'utf8');
      return sendJson(res, 200, { ok: true, id, updatedAt: record.updatedAt });
    }

    // Get or delete a specific session
    if (pathname.startsWith('/api/sessions/')) {
      const id = sanitizeId(pathname.slice('/api/sessions/'.length));
      if (!id) return sendJson(res, 400, { error: 'Invalid session id' });
      const filePath = path.join(DATA_DIR, `${id}.json`);

      if (req.method === 'GET') {
        try {
          const raw = await fs.readFile(filePath, 'utf8');
          return sendJson(res, 200, JSON.parse(raw));
        } catch {
          return sendJson(res, 404, { error: 'Session not found' });
        }
      }

      if (req.method === 'DELETE') {
        try {
          await fs.unlink(filePath);
          return sendJson(res, 200, { ok: true });
        } catch {
          return sendJson(res, 404, { error: 'Session not found' });
        }
      }
    }

    // Static files from public/
    const relPath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
    const targetPath = path.join(PUBLIC_DIR, safePath);

    if (!targetPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    let stat;
    try {
      stat = await fs.stat(targetPath);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }

    const finalPath = stat.isDirectory() ? path.join(targetPath, 'index.html') : targetPath;
    const ext = path.extname(finalPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = await fs.readFile(finalPath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  } catch (err) {
    console.error('Server error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || 'Internal Server Error' });
    }
  }
});

server.on('error', (err) => {
  if (err.code === 'EACCES' || err.code === 'EADDRNOTAVAIL') {
    server.listen(PORT, '127.0.0.1', () => {
      console.log(`PEA Meter Inventory Audit App running at http://127.0.0.1:${PORT}`);
    });
  } else {
    throw err;
  }
});

server.listen(PORT, HOST, () => {
  console.log(`PEA Meter Inventory Audit App running at http://${HOST}:${PORT}`);
  const lans = getLanUrls(PORT);
  if (lans.length > 0) {
    console.log(`Mobile/LAN access: ${lans.join(', ')}`);
  }
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}
