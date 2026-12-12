import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, platform, release, totalmem } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { exportCsv } from '../public/export.js';
import { createDraft, setAnswer, submission, submitWithRetry } from '../public/session.js';
import { fixture, parseExport, readDb, send, sqliteFileBytes, TOKEN } from './fixture.js';

const options = process.argv.slice(2);
const reportPath = options.find((arg) => !arg.startsWith('--')) ?? 'load-results.json';
const mode = options.includes('--cloudflare') ? 'cloudflare' :
  options.includes('--workerd-direct') ? 'workerd-direct' :
  options.includes('--workerd') ? 'workerd-batch' : 'node';
let dispatcher;
let httpAgent;
let transport = fetch;
let submitTransport = fetch;
function socketFetch(sendRequest, agent) {
  return (url, { body, ...options }) => new Promise((resolve, reject) => {
    const request = sendRequest(url, {
      ...options, agent,
      headers: { ...options.headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }
    }, (response) => {
      const chunks = [];
      response.on('data', (value) => chunks.push(value));
      response.on('error', reject);
      response.on('end', () => resolve(new Response(Buffer.concat(chunks),
        { status: response.statusCode, headers: response.headers })));
    });
    request.on('error', reject);
    request.end(body);
  });
}
if (mode === 'cloudflare') {
  const { Agent, setGlobalDispatcher } = await import('undici');
  dispatcher = new Agent({ connections: 12, allowH2: true, maxConcurrentStreams: 80 });
  setGlobalDispatcher(dispatcher);
  httpAgent = new HttpsAgent({ keepAlive: true, maxSockets: 192 });
  submitTransport = socketFetch(httpsRequest, httpAgent);
} else if (mode.startsWith('workerd')) {
  httpAgent = new HttpAgent({ keepAlive: true, maxSockets: 128 });
  submitTransport = transport = socketFetch(httpRequest, httpAgent);
}
const scenarios = [];
let source = null;
try {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  source = { commit: git('rev-parse', 'HEAD'),
    workingTreeChanged: Boolean(git('status', '--porcelain', '--untracked-files=no')) };
} catch {
  // A source archive can run the tests without Git metadata.
}
const report = {
  startedAt: new Date().toISOString(),
  source,
  environment: {
    host: platform(), release: release(), cpu: cpus()[0].model, threads: availableParallelism(),
    ramGiB: Math.round(totalmem() / 2 ** 30), node: process.version,
    server: mode === 'node' ? 'loopback; Node.js; five SQLite files, WAL, synchronous FULL, 12 ms write batches' :
      mode === 'cloudflare' ? 'HTTPS; Cloudflare Workers Free and five hosted D1' :
        `loopback; Wrangler 4.173.1 Workerd; five simulated D1; ${mode}`,
    connections: mode === 'cloudflare' ? 'opening over HTTP/2; separate pool of up to 192 HTTPS connections for submissions' :
      mode === 'node' ? 'Node default' : 'up to 128 HTTP/1.1 connections',
    faultInjection: mode === 'node' ? 'server closes socket after commit' : 'client discards a committed HTTP response'
  },
  scenarios
};

function milliseconds(value) {
  return Number(value.toFixed(2));
}

function percentile(samples, p) {
  if (!samples.length) return null;
  return milliseconds(samples.slice().sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1]);
}

function instant(time) {
  return new Date(performance.timeOrigin + time).toISOString();
}

async function when(time) {
  const remaining = time - performance.now();
  if (remaining > 0) await delay(Math.ceil(remaining));
}

async function openExam(origin, events) {
  async function get(path) {
    for (let attempt = 0; ; attempt++) {
      events.openRequests++;
      try {
        const response = await transport(origin + path, {
          headers: { 'User-Agent': 'SoDiTEC-LoadTest/1.0' }, signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) {
          await response.arrayBuffer();
          const failure = new Error(`${path}: HTTP ${response.status} ${response.headers.get('cf-mitigated') ?? ''}`.trim());
          failure.status = response.status;
          throw failure;
        }
        return Buffer.from(await response.arrayBuffer());
      } catch (error) {
        if (mode === 'node' || attempt === 2 || (error.status && error.status !== 429 && error.status < 500)) throw error;
        events.openRetries++;
        await delay(200 * (attempt + 1));
      }
    }
  }
  await get('/');
  await Promise.all(['/styles.css', '/app.js'].map(get));
  await get('/session.js');
  return JSON.parse((await get('/exam.json')).toString('utf8'));
}

function work(exam, number) {
  const code = 'SDT-' + String(number).padStart(5, '0');
  const draft = createDraft(exam, code);
  const expected = {
    q1: number % 2 === 0 ? 'B' : 'C',
    q2: number % 3 === 0 ? ' BiT ' : `mã giả ${number}, "CLB"`,
    q3: number % 5 === 0 ? 'C' : 'D',
    q4: number % 7 === 0 ? '11' : '10',
    q5: number % 11 === 0 ? 'B' : 'A'
  };
  const expectedScore = Number(number % 2 === 0) + Number(number % 3 === 0) +
    Number(number % 5 !== 0) + Number(number % 7 !== 0) + Number(number % 11 !== 0);
  setAnswer(draft, exam.questions[0], 'A');
  setAnswer(draft, exam.questions[1], 'đang làm');
  for (const [index, question] of exam.questions.entries()) {
    draft.index = index;
    setAnswer(draft, question, expected[question.id]);
  }
  assert.deepEqual(draft.answers, expected);
  return { draft, expected, expectedScore, number };
}

async function submitSession(context, session, events) {
  session.clicked = performance.now();
  session.draft.status = 'pending';
  const payload = submission(session.draft);
  const drop = session.number % 100 === 0 ? session.draft.studentCode : undefined;
  session.drop = Boolean(drop);
  session.errors = [];
  const outcome = await submitWithRetry(async (attempt) => {
    events.posts.push(performance.now());
    const droppedId = attempt === 0 ? drop : undefined;
    const response = await send(context.origin, payload,
      context.dropAtClient ? undefined : droppedId, context.loadToken, submitTransport);
    const timing = response.headers.get('X-SoDiTEC-Measure');
    if (timing) {
      const measurement = JSON.parse(timing);
      if (Number.isFinite(measurement.workerMs)) events.workerTimes.push(measurement.workerMs);
      events.d1.set(measurement.id ?? events.posts.length + ':' + payload.studentCode, measurement);
    }
    const result = await response.json().catch(() => null);
    if (context.dropAtClient && droppedId && response.ok && result?.receipt) {
      context.dropped.set(droppedId, result);
      throw new TypeError('Response intentionally dropped after commit');
    }
    return { ok: response.ok, status: response.status, result };
  }, (failure, attempt) => {
    const injected = context.dropAtClient ? failure?.message === 'Response intentionally dropped after commit' :
      attempt === 0 && drop && failure?.name === 'TypeError';
    session.errors.push(injected ? 'response intentionally dropped' :
      (typeof failure?.cause?.code === 'string' ? failure.cause.code : failure?.message ?? String(failure)));
  });
  if (outcome?.ok) {
    session.confirmation = outcome.result;
    session.confirmed = performance.now();
  } else if (outcome) {
    session.errors.push(`HTTP ${outcome.status}`);
  }
}

function submissionOffset(index, size, scenario, windowMs) {
  if (scenario !== 'spike') return index * windowMs / size;
  // Twenty percent over the first 52 seconds, then eighty percent in the last 8 seconds.
  const early = size / 5;
  return index < early ? index * 52000 / early : 52000 + (index - early) * 7900 / (size - early);
}

function peakPerSecond(timestamps) {
  const sorted = timestamps.slice().sort((a, b) => a - b);
  let peak = 0;
  let start = 0;
  for (const [index, time] of sorted.entries()) {
    while (time - sorted[start] >= 1000) start++;
    peak = Math.max(peak, index - start + 1);
  }
  return peak;
}

function audit(rows, csv, sessions, dropped) {
  const [headers, ...csvRows] = parseExport(csv);
  assert.deepEqual(headers, ['ma_hoc_sinh', 'ma_luot', 'thoi_gian_nop_utc', 'ma_xac_nhan',
    'q1', 'q2', 'q3', 'q4', 'q5', 'diem', 'diem_toi_da']);
  const byStudent = new Map(rows.map((row) => [row.student_code, row]));
  const csvByStudent = new Map(csvRows.map((row) => [row[0], row]));
  const result = {
    db: rows.length, csv: csvRows.length, lost: 0, csvMissing: 0, unexpected: 0,
    dbDuplicates: rows.length - byStudent.size, csvDuplicates: csvRows.length - csvByStudent.size,
    receiptDuplicates: rows.length - new Set(rows.map(({ receipt }) => receipt)).size,
    mismatches: 0, recoveredDrops: 0, faultTestFailures: 0
  };
  const studentSet = new Set(sessions.map((session) => session.draft.studentCode));
  for (const code of new Set([...byStudent.keys(), ...csvByStudent.keys()])) {
    if (!studentSet.has(code)) result.unexpected++;
  }
  for (const session of sessions) {
    const { studentCode, attemptId } = session.draft;
    const saved = byStudent.get(studentCode);
    const inExport = csvByStudent.get(studentCode);
    if (!saved) result.lost++;
    if (!inExport) result.csvMissing++;
    if (!saved || !inExport) continue;
    try {
      assert.equal(saved.attempt_id, attemptId);
      assert.equal(saved.score, session.expectedScore);
      assert.equal(saved.shard, (session.number - 1) % 5);
      assert.deepEqual(JSON.parse(saved.answers_json), session.expected);
      assert.deepEqual(inExport, [studentCode, attemptId, saved.submitted_at, saved.receipt,
        ...Object.values(session.expected), String(session.expectedScore), '5']);
      assert.deepEqual(session.confirmation, { receipt: saved.receipt, submittedAt: saved.submitted_at });
    } catch {
      result.mismatches++;
    }
    if (session.drop) {
      try {
        assert.equal(session.errors[0], 'response intentionally dropped');
        assert.deepEqual(session.confirmation, dropped.get(studentCode));
        result.recoveredDrops++;
      } catch {
        result.faultTestFailures++;
      }
    }
  }
  return result;
}

async function measure(size, scenario) {
  const context = mode === 'node' ? await fixture() :
    mode === 'cloudflare' ? await (await import('./cloudflare-fixture.js')).cloudflareFixture() :
      await (await import('./workerd-fixture.js')).workerdFixture(mode === 'workerd-direct');
  if (context.edge) Object.assign(report.environment, { edge: context.edge, origin: context.origin });
  const events = { openRequests: 0, openRetries: 0, warmupRequests: 0, posts: [], d1: new Map(), workerTimes: [] };
  const openErrors = [];
  try {
    const openingWindowMs = size * (mode === 'cloudflare' ? 25 : mode.startsWith('workerd') ? 20 : 5);
    const submitWindowMs = scenario === 'spike' ? 60000 : Math.round(size * (scenario === 'spread' ? 48 : 11.6));
    const start = performance.now() + 250;
    const opens = await Promise.all(Array.from({ length: size }, async (_, index) => {
      await when(start + index * openingWindowMs / size);
      const opened = performance.now();
      try {
        const session = work(await openExam(context.origin, events), index + 1);
        session.openLatency = performance.now() - opened;
        return session;
      } catch (error) {
        openErrors.push(typeof error.cause?.code === 'string' ? error.cause.code : error.message);
        return null;
      }
    }));
    const active = opens.filter(Boolean);
    const activeAt = performance.now();
    console.log(JSON.stringify({ scenario, size, active: active.length, activeAt: instant(activeAt),
      openErrorExamples: [...new Set(openErrors)].slice(0, 6) }));

    if (mode === 'cloudflare' && active.length === size) {
      await Promise.all(Array.from({ length: 192 }, async () => {
        events.warmupRequests++;
        const response = await submitTransport(context.origin + '/exam.json', {
          signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'SoDiTEC-LoadTest/1.0' }
        }).catch(() => null);
        if (response) await response.arrayBuffer();
      }));
    }
    const begin = performance.now() + 1000;
    const deadline = begin + (size === 5000 && scenario !== 'spread' ? 60000 : submitWindowMs + 2000);
    await Promise.all((active.length === size ? active : []).map(async (session) => {
      session.due = begin + submissionOffset(session.number - 1, size, scenario, submitWindowMs);
      await when(session.due);
      await submitSession(context, session, events);
    }));

    const acknowledged = active.filter((session) => session.confirmation);
    const latencies = acknowledged.map((session) => session.confirmed - session.clicked);
    const clicks = active.filter((session) => session.clicked !== undefined).map((session) => session.clicked);
    const within2s = latencies.filter((ms) => ms <= 2000).length;
    const allErrors = active.flatMap((session) => session.errors ?? []);
    const injected = allErrors.filter((error) => error === 'response intentionally dropped').length;
    if (mode === 'cloudflare') {
      const submissionMetrics = { active: active.length, attempts: events.posts.length,
        confirmed: acknowledged.length, within2s, p95: percentile(latencies, 0.95),
        errorExamples: [...new Set(allErrors)].slice(0, 6) };
      console.log(JSON.stringify({ submissionMetrics }));
      await writeFile(reportPath, JSON.stringify({ ...report, submissionMetrics }, null, 2) + '\n');
      const { Agent, setGlobalDispatcher } = await import('undici');
      const previous = dispatcher;
      dispatcher = new Agent({ connections: 8 });
      setGlobalDispatcher(dispatcher);
      await previous.destroy();
    }
    let csvRequests = 0;
    const exportStarted = performance.now();
    const csv = await exportCsv(context.token ?? TOKEN, context.origin, () => { csvRequests++; });
    const csvMs = milliseconds(performance.now() - exportStarted);
    const { rows, logicalBytes } = context.readDb ? await context.readDb() : readDb(context.dataDir);
    const data = audit(rows, csv, active.filter((session) => session.clicked !== undefined), context.dropped);
    const d1 = [...events.d1.values()];
    if (context.stop) await context.stop();
    const result = {
      scenario, size, openingWindowMs, submitWindowMs, active: active.length,
      activeAt: instant(activeAt),
      firstClickAt: clicks.length ? instant(Math.min(...clicks)) : null,
      lastClickAt: clicks.length ? instant(Math.max(...clicks)) : null,
      clickSpanMs: clicks.length ? milliseconds(Math.max(...clicks) - Math.min(...clicks)) : null,
      clicksBeforeDeadline: clicks.filter((time) => time < deadline).length,
      scheduledInFinal8s: scenario === 'spike' ?
        active.filter((session) => session.due >= deadline - 8000).length : undefined,
      clicksInFinal8s: scenario === 'spike' ?
        clicks.filter((time) => time >= deadline - 8000 && time < deadline).length : undefined,
      openP95Ms: percentile(active.map((session) => session.openLatency), 0.95),
      submitP95Ms: percentile(latencies, 0.95), confirmed: acknowledged.length, within2s,
      submitFromDueP95Ms: percentile(acknowledged.map((s) => s.confirmed - s.due), 0.95),
      openErrors: openErrors.length, missingConfirmation: size - acknowledged.length,
      totalPostErrors: allErrors.length, injectedErrors: injected, unexpectedPostErrors: allErrors.length - injected,
      errorExamples: [...new Set([...openErrors, ...allErrors])].slice(0, 6),
      requests: { static: events.openRequests, staticRetries: events.openRetries, warmup: events.warmupRequests,
        post: events.posts.length, csv: csvRequests },
      peakPostsPerSecond: peakPerSecond(events.posts),
      p95ScheduleLagMs: percentile(active.filter((session) => session.clicked !== undefined)
        .map((session) => session.clicked - session.due), 0.95),
      d1: d1.length ? {
        calls: d1.reduce((sum, m) => sum + (m.calls ?? 1), 0),
        maxBatchSize: Math.max(...d1.map((m) => m.size)),
        p95CallMs: percentile(d1.map((m) => m.elapsed), 0.95),
        rowsRead: d1[0].rowsRead === undefined ? null : d1.reduce((sum, m) => sum + m.rowsRead, 0),
        rowsWritten: d1[0].rowsWritten === undefined ? null : d1.reduce((sum, m) => sum + m.rowsWritten, 0)
      } : undefined,
      workerP95Ms: percentile(events.workerTimes, 0.95),
      data, logicalDbBytes: logicalBytes, sqliteFilesBytes: context.dataDir ? await sqliteFileBytes(context.dataDir) : null,
      csvBytes: Buffer.byteLength(csv), csvMs
    };
    result.pass = result.active === size && result.clicksBeforeDeadline === size &&
      (scenario !== 'spike' || result.clicksInFinal8s >= size * 0.8) &&
      result.within2s >= Math.ceil(size * 0.95) && result.missingConfirmation === 0 &&
      result.unexpectedPostErrors === 0 && data.db === size && data.csv === size &&
      injected === Math.floor(size / 100) && data.recoveredDrops === injected && data.faultTestFailures === 0 &&
      ['lost', 'csvMissing', 'unexpected', 'dbDuplicates', 'csvDuplicates', 'receiptDuplicates', 'mismatches']
        .every((metric) => data[metric] === 0);
    if (context.captureEvidence) {
      const evidence = await context.captureEvidence(result.firstClickAt, new Date().toISOString(), events.posts.length);
      report.cloudflareEvidence = evidence;
      result.pass = result.pass && evidence.after?.subscriptionCount === 0 &&
        evidence.after?.deployment.id === evidence.before.deployment.id;
    }
    return result;
  } finally {
    await context.dispose();
  }
}

const spikeOnly = mode === 'cloudflare' || options.includes('--spike-only');
for (const size of (spikeOnly ? [5000] : [300, 1000, 5000])) {
  const cases = spikeOnly ? ['spike'] :
    size === 5000 ? ['spread', 'last-minute', 'spike'] : ['spread', 'last-minute'];
  for (const scenario of cases) {
    const result = await measure(size, scenario);
    scenarios.push(result);
    report.updatedAt = new Date().toISOString();
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(result));
    if (!result.pass) {
      process.exitCode = 1;
      break;
    }
  }
  if (process.exitCode) break;
}
await dispatcher?.close();
httpAgent?.destroy();
