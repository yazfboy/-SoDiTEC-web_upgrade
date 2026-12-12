import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/worker.js';
import { SHARD_COUNT } from '../public/session.js';

const assetsRoot = new URL('../public/', import.meta.url);
const migration = await readFile(new URL('../migrations/0001_submissions.sql', import.meta.url), 'utf8');
const headersText = await readFile(new URL('_headers', assetsRoot), 'utf8');
const assetHeaders = Object.fromEntries(headersText.trim().split(/\r?\n/).slice(1).map((line) => {
  const colon = line.indexOf(':');
  return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
}));
const assets = new Map(await Promise.all([
  ['/index.html', 'text/html'], ['/admin.html', 'text/html'], ['/styles.css', 'text/css'],
  ['/exam.json', 'application/json'], ['/session.js', 'text/javascript'], ['/app.js', 'text/javascript'],
  ['/admin.js', 'text/javascript'], ['/export.js', 'text/javascript']
].map(async ([path, type]) => [path, {
  body: await readFile(new URL(path.slice(1), assetsRoot)),
  headers: { ...assetHeaders, 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache' }
}])));

function localBinding(database) {
  const statements = new Map();
  let writes = [];

  function flush() {
    const batch = writes;
    writes = [];
    try {
      database.exec('BEGIN IMMEDIATE');
      const results = batch.map(({ statement, values }) => statement.get(...values) ?? null);
      database.exec('COMMIT');
      batch.forEach(({ resolve }, index) => resolve(results[index]));
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      for (const { reject } of batch) reject(error);
    }
  }

  function enqueue(statement, values) {
    return new Promise((resolve, reject) => {
      if (!writes.length) setTimeout(flush, 12);
      writes.push({ statement, values, resolve, reject });
    });
  }

  return {
    prepare(sql) {
      if (!statements.has(sql)) statements.set(sql, database.prepare(sql));
      const statement = statements.get(sql);
      return {
        bind(...values) {
          return {
            first: () => sql.startsWith('INSERT ') ?
              enqueue(statement, values) : statement.get(...values) ?? null,
            all: () => ({ results: statement.all(...values) })
          };
        }
      };
    }
  };
}

async function main() {
  const dataDir = resolve(process.env.SODITEC_DATA_DIR || '.data');
  const testProcess = process.env.SODITEC_TEST_PROCESS === '1' && typeof process.send === 'function';
  await mkdir(dataDir, { recursive: true });
  const databases = Array.from({ length: SHARD_COUNT }, (_, shard) => {
    const database = new DatabaseSync(join(dataDir, `shard-${shard}.sqlite`));
    database.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    database.exec(migration);
    return database;
  });
  const env = { ADMIN_TOKEN: process.env.ADMIN_TOKEN || 'soditec-local' };
  for (const [shard, database] of databases.entries()) env[`DB${shard}`] = localBinding(database);

  const server = createServer(async (req, res) => {
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const url = new URL(req.url, origin);
      const asset = assets.get(url.pathname === '/' ? '/index.html' : url.pathname);
      if (asset && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(200, { ...asset.headers, 'Content-Length': asset.body.length });
        res.end(req.method === 'HEAD' ? undefined : asset.body);
        return;
      }
      const request = new Request(url, {
        method: req.method,
        headers: req.headers,
        ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body: Readable.toWeb(req), duplex: 'half' })
      });
      const response = await worker.fetch(request, env);
      if (testProcess && url.pathname === '/api/submit' && req.headers['x-soditec-test-drop'] && response.ok) {
        const result = await response.json();
        process.send({ type: 'dropped', id: req.headers['x-soditec-test-drop'], result });
        req.socket.destroy();
        return;
      }
      const body = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, { ...Object.fromEntries(response.headers), 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (error) {
      console.error(error.message);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });

  server.listen(Number(process.env.PORT ?? 8787), '127.0.0.1', () => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (testProcess) process.send({ type: 'ready', origin });
    else console.log(`SoDiTEC đang chạy tại ${origin}`);
  });

  function stop() {
    server.close(() => {
      for (const database of databases) database.close();
      if (testProcess) process.disconnect();
    });
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (testProcess) process.once('message', (message) => {
    if (message === 'stop') stop();
  });
}

await main();
