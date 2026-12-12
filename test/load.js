import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, platform, release, totalmem } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { exportCsv } from '../public/export.js';
import { createDraft, setAnswer, submission, submitWithRetry } from '../public/session.js';
import { fixture, parseExport, readDb, send, sqliteFileBytes, TOKEN } from './fixture.js';

const options = process.argv.slice(2);
const reportPath = options.find((arg) => !arg.startsWith('--')) ?? 'load-results.json';
const scenarios = [];
let source = null;
try {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  source = { commit: git('rev-parse', 'HEAD'), workingTreeChanged: Boolean(git('status', '--porcelain')) };
} catch {
  // A source archive can run the tests without Git metadata.
}
const report = {
  startedAt: new Date().toISOString(),
  source,
  environment: {
    host: platform(), release: release(), cpu: cpus()[0].model, threads: availableParallelism(),
    ramGiB: Math.round(totalmem() / 2 ** 30), node: process.version,
    server: 'loopback; separate Node.js process; five SQLite files, WAL, synchronous FULL, 12 ms write batches'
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

async function openExam(origin, count) {
  async function get(path) {
    count();
    const response = await fetch(origin + path, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response;
  }
  await (await get('/')).arrayBuffer();
  const moduleGraph = Promise.all(['/styles.css', '/app.js'].map(async (path) =>
    (await get(path)).arrayBuffer()));
  await moduleGraph;
  await (await get('/session.js')).arrayBuffer();
  return (await get('/exam.json')).json();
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
    const response = await send(context.origin, payload, attempt === 0 ? drop : undefined);
    return { ok: response.ok, status: response.status, result: await response.json().catch(() => null) };
  }, (failure, attempt) => {
    session.errors.push(attempt === 0 && drop && failure?.name === 'TypeError' ?
      'response intentionally dropped' : failure?.message ?? String(failure));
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
    mismatches: 0, recoveredDrops: 0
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
      if (session.drop) {
        assert.equal(session.errors[0], 'response intentionally dropped');
        assert.deepEqual(session.confirmation, dropped.get(studentCode));
        result.recoveredDrops++;
      }
    } catch {
      result.mismatches++;
    }
  }
  return result;
}

async function measure(size, scenario) {
  const context = await fixture();
  const events = { openRequests: 0, posts: [] };
  const openErrors = [];
  try {
    const openingWindowMs = size * 5;
    const submitWindowMs = scenario === 'spike' ? 60000 : Math.round(size * (scenario === 'spread' ? 48 : 11.6));
    const start = performance.now() + 250;
    const opens = await Promise.all(Array.from({ length: size }, async (_, index) => {
      await when(start + index * openingWindowMs / size);
      const opened = performance.now();
      try {
        const session = work(await openExam(context.origin, () => { events.openRequests++; }), index + 1);
        session.openLatency = performance.now() - opened;
        return session;
      } catch (error) {
        openErrors.push(error.message);
        return null;
      }
    }));
    const active = opens.filter(Boolean);
    const activeAt = performance.now();
    console.log(JSON.stringify({ scenario, size, active: active.length, activeAt: instant(activeAt) }));

    const begin = activeAt + 1000;
    const deadline = begin + (size === 5000 && scenario !== 'spread' ? 60000 : submitWindowMs + 2000);
    await Promise.all(active.map(async (session) => {
      session.due = begin + submissionOffset(session.number - 1, size, scenario, submitWindowMs);
      await when(session.due);
      await submitSession(context, session, events);
    }));

    const acknowledged = active.filter((session) => session.confirmation);
    const latencies = acknowledged.map((session) => session.confirmed - session.clicked);
    const clicks = active.map((session) => session.clicked);
    const within2s = latencies.filter((ms) => ms <= 2000).length;
    const allErrors = active.flatMap((session) => session.errors);
    const injected = allErrors.filter((error) => error === 'response intentionally dropped').length;
    let csvRequests = 0;
    const exportStarted = performance.now();
    const csv = await exportCsv(TOKEN, context.origin, () => { csvRequests++; });
    const csvMs = milliseconds(performance.now() - exportStarted);
    const { rows, logicalBytes } = readDb(context.dataDir);
    const data = audit(rows, csv, active, context.dropped);
    await context.stop();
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
      openErrors: openErrors.length, missingConfirmation: size - acknowledged.length,
      totalPostErrors: allErrors.length, injectedErrors: injected, unexpectedPostErrors: allErrors.length - injected,
      errorExamples: [...new Set([...openErrors, ...allErrors])].slice(0, 6),
      requests: { static: events.openRequests, post: events.posts.length, csv: csvRequests },
      peakPostsPerSecond: peakPerSecond(events.posts),
      p95ScheduleLagMs: percentile(active.map((session) => session.clicked - session.due), 0.95),
      data, logicalDbBytes: logicalBytes, sqliteFilesBytes: await sqliteFileBytes(context.dataDir),
      csvBytes: Buffer.byteLength(csv), csvMs
    };
    result.pass = result.active === size && result.clicksBeforeDeadline === size &&
      (scenario !== 'spike' || result.clicksInFinal8s >= size * 0.8) &&
      result.within2s >= Math.ceil(size * 0.95) && result.missingConfirmation === 0 &&
      result.unexpectedPostErrors === 0 && data.db === size && data.csv === size &&
      injected === Math.floor(size / 100) && data.recoveredDrops === injected &&
      ['lost', 'csvMissing', 'unexpected', 'dbDuplicates', 'csvDuplicates', 'receiptDuplicates', 'mismatches']
        .every((metric) => data[metric] === 0);
    return result;
  } finally {
    await context.dispose();
  }
}

for (const size of (options.includes('--spike-only') ? [5000] : [300, 1000, 5000])) {
  const cases = options.includes('--spike-only') ? ['spike'] :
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
