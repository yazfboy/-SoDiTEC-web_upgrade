import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { SHARD_COUNT } from '../public/session.js';

const ANALYTICS = `query Sample($account: string!, $script: string!, $start: Time!, $end: Time!) {
  viewer { accounts(filter: { accountTag: $account }) {
    aggregate: workersInvocationsAdaptive(limit: 1,
      filter: { scriptName: $script, datetime_geq: $start, datetime_leq: $end }) {
      sum { requests errors subrequests }
      quantiles { cpuTimeP50 cpuTimeP99 }
    }
    outcomes: workersInvocationsAdaptive(limit: 20,
      filter: { scriptName: $script, datetime_geq: $start, datetime_leq: $end }) {
      dimensions { status }
      sum { requests errors }
    }
  } }
}`;

export async function cloudflareFixture() {
  const { CLOUDFLARE_API_TOKEN, SODITEC_CLOUD_CONFIG, SODITEC_LOAD_TOKEN, SODITEC_ADMIN_TOKEN } = process.env;
  if (!CLOUDFLARE_API_TOKEN || !SODITEC_CLOUD_CONFIG || !SODITEC_LOAD_TOKEN || !SODITEC_ADMIN_TOKEN) {
    throw new Error('Cần cấu hình triển khai và thông tin xác thực của ca thử Cloudflare.');
  }
  const config = JSON.parse((await readFile(SODITEC_CLOUD_CONFIG, 'utf8')).replace(/^\uFEFF/, ''));
  const dbPrefix = process.env.SODITEC_CLOUD_D1_PREFIX ?? config.name;
  const fixtureName = /^soditec-load-[a-z0-9-]+$/;
  if (!fixtureName.test(config.name) || !fixtureName.test(dbPrefix) ||
      (config.name !== dbPrefix && !config.name.startsWith(dbPrefix + '-')) ||
      !/^[a-f0-9]{32}$/.test(config.account_id) ||
      config.d1_databases?.length !== SHARD_COUNT || config.d1_databases.some((db, shard) =>
        db.binding !== 'DB' + shard || !db.database_name.startsWith(dbPrefix + '-') ||
        !/^[a-f0-9-]{36}$/.test(db.database_id)) ||
      new Set(config.d1_databases.map((db) => db.database_id)).size !== SHARD_COUNT) {
    throw new Error('Cần Worker soditec-load và năm D1 dành riêng cho ca thử.');
  }
  const account = `https://api.cloudflare.com/client/v4/accounts/${config.account_id}`;
  const script = `/workers/scripts/${config.name}`;
  const apiHeaders = { Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json' };
  async function api(path, body) {
    const response = await fetch(account + path, {
      method: body ? 'POST' : 'GET',
      headers: apiHeaders,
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
  async function currentDeployment() {
    const active = (await api(script + '/deployments')).deployments?.[0];
    if (!active?.id || active.versions?.length !== 1 || active.versions[0].percentage !== 100) {
      throw new Error('Cần một phiên bản Worker phục vụ toàn bộ lượt đo.');
    }
    return {
      id: active.id,
      created_on: active.created_on,
      versions: active.versions.map(({ version_id, percentage }) => ({ version_id, percentage }))
    };
  }
  const [plans, address, settings, deployment] = await Promise.all([
    api('/subscriptions'), api('/workers/subdomain'), api(script + '/settings'), currentDeployment()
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
  const before = { capturedAt: new Date().toISOString(), subscriptions: plans, deployment };
  async function readDb() {
    const results = await Promise.all(config.d1_databases.map((db) => query(db, 'SELECT * FROM submissions')));
    return {
      rows: results.flatMap((result, shard) => result.results.map((row) => ({ ...row, shard }))),
      logicalBytes: results.reduce((sum, result) => sum + (result.meta?.size_after ?? 0), 0) || null
    };
  }
  async function captureEvidence(start, end, posts) {
    const evidence = { before, after: null, window: { start, end }, analytics: null, analyticsStatus: 'unavailable', errors: [] };
    try {
      const [subscriptions, deployment] = await Promise.all([api('/subscriptions'), currentDeployment()]);
      if (!Array.isArray(subscriptions)) throw new Error('Không đọc được danh sách subscription.');
      evidence.after = { capturedAt: new Date().toISOString(), subscriptionCount: subscriptions.length, deployment };
    } catch (error) {
      evidence.errors.push(error.message);
    }
    if (!start) return evidence;
    try {
      // Query a short tail on this dedicated Worker so delayed Analytics buckets are included.
      for (let attempt = 0; attempt < 5; attempt++) {
        const analyticsEnd = new Date(Math.min(Date.now(), Date.parse(end) + 90000)).toISOString();
        const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
          method: 'POST', headers: apiHeaders, signal: AbortSignal.timeout(12000),
          body: JSON.stringify({ query: ANALYTICS, variables: {
            account: config.account_id, script: config.name, start, end: analyticsEnd
          } })
        });
        const result = await response.json();
        const data = result.data?.viewer?.accounts?.[0];
        if (!response.ok || result.errors?.length || !data) throw new Error(`Workers Analytics chưa có dữ liệu (HTTP ${response.status}).`);
        evidence.analytics = { capturedAt: new Date().toISOString(), window: { start, end: analyticsEnd }, ...data };
        evidence.analyticsStatus = (data.aggregate?.[0]?.sum?.requests ?? 0) >= posts * 0.9 ? 'available' : 'partial';
        if (evidence.analyticsStatus === 'available' || attempt === 4) break;
        await delay(15000);
      }
    } catch (error) {
      evidence.errors.push(error.message);
    }
    return evidence;
  }
  return {
    origin, readDb, dispose: async () => {}, dropped: new Map(), dropAtClient: true,
    token: SODITEC_ADMIN_TOKEN, loadToken: SODITEC_LOAD_TOKEN,
    edge: ready.headers.get('CF-Ray')?.split('-').at(-1), captureEvidence
  };
}
