import exam from '../public/exam.json' with { type: 'json' };
import { normalizeCode, SHARD_COUNT, SHORT_LIMIT, studentNumber } from '../public/session.js';

const KEY = { q1: 'B', q2: 'bit', q3: 'D', q4: '10', q5: 'A' };
const EXPORT_SIZE = 125;
const BODY_LIMIT = 4096;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const INSERT = `INSERT INTO submissions
  (student_code, attempt_id, receipt, submitted_at, answers_json, score)
  VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(student_code) DO NOTHING
  RETURNING attempt_id, receipt, submitted_at, answers_json`;
const EXISTING = `SELECT attempt_id, receipt, submitted_at, answers_json
  FROM submissions WHERE student_code = ?`;
const EXPORT = `SELECT student_code, attempt_id, receipt, submitted_at, answers_json, score
  FROM submissions WHERE student_code > ? ORDER BY student_code LIMIT ?`;

function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readBody(request) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(BODY_LIMIT);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > buffer.length) {
      await reader.cancel();
      return null;
    }
    buffer.set(value, size);
    size += value.length;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)));
  } catch {
    return null;
  }
}

async function submit(request, env) {
  const received = Date.now();
  const body = await readBody(request);
  const code = normalizeCode(body?.studentCode);
  const number = studentNumber(code);
  if (body?.examId !== exam.id || !number || typeof body.attemptId !== 'string' ||
      !UUID.test(body.attemptId) || !body.answers || typeof body.answers !== 'object' ||
      Object.keys(body.answers).length !== exam.questions.length) {
    return json({ code: 'INVALID_SUBMISSION', error: 'Thông tin lượt làm bài không hợp lệ.' }, 400);
  }

  const answers = {};
  let score = 0;
  for (const question of exam.questions) {
    const answer = body.answers[question.id];
    if (typeof answer !== 'string' || answer.length > SHORT_LIMIT || /[\u0000-\u001f\u007f]/.test(answer) ||
        (question.kind === 'choice' && answer !== '' &&
          !question.options.some((_, index) => answer === String.fromCharCode(65 + index)))) {
      return json({ code: 'INVALID_SUBMISSION', error: 'Có câu trả lời không hợp lệ.' }, 400);
    }
    answers[question.id] = answer;
    const graded = question.kind === 'short' ? answer.normalize('NFC').trim().toLowerCase() : answer;
    score += Number(graded === KEY[question.id]);
  }

  const shard = (number - 1) % SHARD_COUNT;
  const answersJson = JSON.stringify(answers);
  const values = [
    code, body.attemptId, crypto.randomUUID(), new Date().toISOString(), answersJson, score
  ];
  let row;
  let timing;
  if (env.SUBMISSION_BATCHER) {
    ({ row, timing } = await env.SUBMISSION_BATCHER.getByName(String(shard), { locationHint: 'apac' })
      .persist(shard, values));
  } else {
    const db = env[`DB${shard}`];
    const started = Date.now();
    const inserted = await db.prepare(INSERT).bind(...values).first();
    row = inserted ?? await db.prepare(EXISTING).bind(code).first();
    if (env.SODITEC_MEASURE === '1') timing = { size: 1, elapsed: Date.now() - started, calls: inserted ? 1 : 2 };
  }

  if (!row) throw new Error('D1 chưa trả về bản ghi để xác nhận.');
  if (row.attempt_id === body.attemptId && row.answers_json === answersJson) {
    const response = json({ receipt: row.receipt, submittedAt: row.submitted_at });
    if (timing) response.headers.set('X-SoDiTEC-Measure',
      JSON.stringify({ ...timing, workerMs: Date.now() - received }));
    return response;
  }
  return json({ error: 'Mã học sinh này đã có một bài nộp. Liên hệ người quản lý để đối chiếu.' }, 409);
}

async function authorized(request, token) {
  const authorization = request.headers.get('Authorization');
  if (!token || !authorization?.startsWith('Bearer ')) return false;
  const encoder = new TextEncoder();
  const hash = (value) => crypto.subtle.digest('SHA-256', encoder.encode(value));
  const [actual, expected] = await Promise.all([hash(authorization.slice(7)), hash(token)]);
  const actualBytes = new Uint8Array(actual);
  const expectedBytes = new Uint8Array(expected);
  let difference = 0;
  for (let index = 0; index < actualBytes.length; index++) {
    difference |= actualBytes[index] ^ expectedBytes[index];
  }
  return difference === 0;
}

function csvCell(value) {
  let text = String(value);
  // Escape formula prefixes and real leading apostrophes reversibly for spreadsheet imports.
  if (/^\s*[=+\-@']/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

async function exportPage(request, env, url) {
  if (!await authorized(request, env.ADMIN_TOKEN)) {
    return json({ error: 'Mã quản lý không đúng hoặc chưa được cấu hình.' }, 401);
  }
  const shard = url.searchParams.get('shard');
  const after = url.searchParams.get('after') ?? '';
  if (!/^[0-4]$/.test(shard ?? '') || (after && !studentNumber(after))) {
    return json({ error: 'Trang dữ liệu không hợp lệ.' }, 400);
  }
  const { results } = await env[`DB${shard}`].prepare(EXPORT).bind(after, EXPORT_SIZE + 1).all();
  const rows = results.slice(0, EXPORT_SIZE);
  const lines = [];
  if (shard === '0' && !after) {
    lines.push(['ma_hoc_sinh', 'ma_luot', 'thoi_gian_nop_utc', 'ma_xac_nhan',
      ...exam.questions.map(({ id }) => id), 'diem', 'diem_toi_da'].map(csvCell).join(','));
  }
  for (const row of rows) {
    const answers = JSON.parse(row.answers_json);
    const columns = [row.student_code, row.attempt_id, row.submitted_at, row.receipt,
      ...exam.questions.map(({ id }) => answers[id]), row.score, exam.questions.length];
    lines.push(columns.map(csvCell).join(','));
  }
  return new Response(lines.length ? lines.join('\r\n') + '\r\n' : '', {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Page-Rows': String(rows.length),
      'X-Next-After': results.length > EXPORT_SIZE ? rows.at(-1).student_code : '',
      'X-Next-Shard': results.length <= EXPORT_SIZE && Number(shard) + 1 < SHARD_COUNT ?
        String(Number(shard) + 1) : ''
    }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/submit' && request.method === 'POST') {
        if (env.LOAD_TOKEN && !await authorized(request, env.LOAD_TOKEN)) {
          return json({ error: 'Cần mã truy cập môi trường thử tải.' }, 401);
        }
        return await submit(request, env);
      }
      if (url.pathname === '/api/export' && request.method === 'GET') return await exportPage(request, env, url);
      return json({ error: 'Không tìm thấy trang.' }, 404);
    } catch (error) {
      console.error('Lỗi xử lý API', error.message);
      return json({ error: 'Máy chủ tạm thời chưa phản hồi. Hãy thử lại.' }, 503);
    }
  }
};
