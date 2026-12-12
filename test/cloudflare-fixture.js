import { readFile } from 'node:fs/promises';
import { SHARD_COUNT } from '../public/session.js';

export async function cloudflareFixture() {
  const { CLOUDFLARE_API_TOKEN, SODITEC_CLOUD_CONFIG, SODITEC_LOAD_TOKEN, SODITEC_ADMIN_TOKEN } = process.env;
  if (!CLOUDFLARE_API_TOKEN || !SODITEC_CLOUD_CONFIG || !SODITEC_LOAD_TOKEN || !SODITEC_ADMIN_TOKEN) {
    throw new Error('Cần cấu hình triển khai và thông tin xác thực của ca thử Cloudflare.');
  }
  const config = JSON.parse((await readFile(SODITEC_CLOUD_CONFIG, 'utf8')).replace(/^\uFEFF/, ''));
  if (!/^soditec-load-[a-z0-9-]+$/.test(config.name) || !/^[a-f0-9]{32}$/.test(config.account_id) ||
      config.d1_databases?.length !== SHARD_COUNT || config.d1_databases.some((db, shard) =>
        db.binding !== 'DB' + shard || !db.database_name.startsWith(config.name + '-') ||
        !/^[a-f0-9-]{36}$/.test(db.database_id)) ||
      new Set(config.d1_databases.map((db) => db.database_id)).size !== SHARD_COUNT) {
    throw new Error('Cần Worker soditec-load và năm D1 dành riêng cho ca thử.');
  }
  const account = `https://api.cloudflare.com/client/v4/accounts/${config.account_id}`;
  async function api(path, body) {
    const response = await fetch(account + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000)
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(`Cloudflare API ${path}: HTTP ${response.status}`);
    return result.result;
  }
  async function query(db, sql) {
    const [result] = await api(`/d1/database/${db.database_id}/query`, { sql });
    if (!result?.success || !result.results) throw new Error(`Không đọc được D1 ${db.binding}.`);
    return result;
  }
  const [plans, address, settings] = await Promise.all([
    api('/subscriptions'), api('/workers/subdomain'), api(`/workers/scripts/${config.name}/settings`)
  ]);
  if (!Array.isArray(plans) || plans.length || !/^[a-z0-9-]+$/.test(address.subdomain) ||
      !settings.bindings?.some((item) => item.name === 'LOAD_TOKEN' && item.type === 'secret_text') ||
      config.d1_databases.some((db) => !settings.bindings?.some((item) =>
        item.type === 'd1' && item.name === db.binding && item.id === db.database_id))) {
    throw new Error('Không xác minh được Workers Free và binding của bản thử.');
  }
  const counts = await Promise.all(config.d1_databases.map((db) => query(db, 'SELECT COUNT(*) AS n FROM submissions')));
  if (counts.some((result) => result.results[0]?.n !== 0)) {
    throw new Error('DB thử phải trống trước khi đo. Giữ nguyên mọi bài đã lưu.');
  }
  const origin = `https://${config.name}.${address.subdomain}.workers.dev`;
  const headers = { 'User-Agent': 'SoDiTEC-LoadTest/1.0', 'Content-Type': 'application/json' };
  const unavailable = await fetch(origin + '/api/submit', { method: 'POST', headers, body: '{}' });
  const ready = await fetch(origin + '/api/submit', {
    method: 'POST', headers: { ...headers, Authorization: `Bearer ${SODITEC_LOAD_TOKEN}` }, body: '{}'
  });
  if (unavailable.status !== 401 || ready.status !== 400 || (await ready.json()).code !== 'INVALID_SUBMISSION') {
    throw new Error(`Worker không qua xác minh trước khi đo (${unavailable.status}/${ready.status}).`);
  }
  await unavailable.arrayBuffer();
  async function readDb() {
    const results = await Promise.all(config.d1_databases.map((db) => query(db, 'SELECT * FROM submissions')));
    return {
      rows: results.flatMap((result, shard) => result.results.map((row) => ({ ...row, shard }))),
      logicalBytes: results.reduce((sum, result) => sum + (result.meta?.size_after ?? 0), 0) || null
    };
  }
  return {
    origin, readDb, dispose: async () => {}, dropped: new Map(), dropAtClient: true,
    token: SODITEC_ADMIN_TOKEN, loadToken: SODITEC_LOAD_TOKEN,
    edge: ready.headers.get('CF-Ray')?.split('-').at(-1)
  };
}
