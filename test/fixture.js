import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

export const TOKEN = 'soditec-test-fixture';
export const SHARDS = 5;

export async function fixture() {
  const dataDir = await mkdtemp(join(tmpdir(), 'soditec-load-'));
  const child = fork(new URL('../local/server.js', import.meta.url), [], {
    execArgv: [],
    env: {
      ...process.env,
      PORT: '0',
      ADMIN_TOKEN: TOKEN,
      SODITEC_DATA_DIR: dataDir,
      SODITEC_TEST_PROCESS: '1'
    }
  });
  const exit = once(child, 'exit');
  const dropped = new Map();
  child.on('message', (message) => {
    if (message.type === 'dropped') dropped.set(message.id, message.result);
  });
  async function stop() {
    if (child.connected) child.send('stop');
    await exit;
  }
  async function dispose() {
    await stop();
    await rm(dataDir, { recursive: true, force: true });
  }
  try {
    const ready = await Promise.race([
      once(child, 'message').then(([message]) => message),
      exit.then(() => { throw new Error('Máy chủ thử nghiệm đã thoát.'); }),
      delay(10000, null, { ref: false }).then(() => { throw new Error('Máy chủ thử nghiệm chưa khởi động.'); })
    ]);
    return { origin: ready.origin, dataDir, dropped, stop, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export function send(origin, payload, dropId, loadToken, transport = fetch) {
  return transport(`${origin}/api/submit`, {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'SoDiTEC-LoadTest/1.0',
      ...(loadToken ? { Authorization: `Bearer ${loadToken}` } : {}),
      ...(dropId ? { 'X-SoDiTEC-Test-Drop': dropId } : {})
    },
    signal: AbortSignal.timeout(10000)
  });
}

export function readDb(dataDir) {
  const rows = [];
  let logicalBytes = 0;
  for (let shard = 0; shard < SHARDS; shard++) {
    const db = new DatabaseSync(join(dataDir, `shard-${shard}.sqlite`), { readOnly: true });
    try {
      const check = db.prepare('PRAGMA quick_check').get();
      if (Object.values(check)[0] !== 'ok') throw new Error(`SQLite shard ${shard} không toàn vẹn.`);
      const pageCount = db.prepare('PRAGMA page_count').get().page_count;
      const pageSize = db.prepare('PRAGMA page_size').get().page_size;
      logicalBytes += pageCount * pageSize;
      rows.push(...db.prepare('SELECT * FROM submissions').all().map((row) => ({ ...row, shard })));
    } finally {
      db.close();
    }
  }
  return { rows, logicalBytes };
}

export async function sqliteFileBytes(dataDir) {
  const files = await Promise.all(Array.from({ length: SHARDS }, (_, shard) =>
    stat(join(dataDir, `shard-${shard}.sqlite`))));
  return files.reduce((sum, file) => sum + file.size, 0);
}

export function parseExport(csv) {
  return csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n').map((line) => {
    const fields = [];
    const parser = /"((?:[^"]|"")*)"(?:,|$)/y;
    while (parser.lastIndex < line.length) {
      const match = parser.exec(line);
      if (!match) throw new Error('Dòng CSV không hợp lệ.');
      fields.push(match[1].replaceAll('""', '"'));
    }
    return fields;
  });
}
