import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDraft, setAnswer, submission, submitWithRetry } from '../public/session.js';
import { exportCsv } from '../public/export.js';
import { fixture, parseExport, readDb, send, TOKEN } from './fixture.js';
import exam from '../public/exam.json' with { type: 'json' };
import worker from '../src/worker.js';

test('đề tĩnh, kiểm tra đầu vào, mất phản hồi sau khi lưu, gửi lại và xuất CSV', async (t) => {
  const context = await fixture();
  t.after(context.dispose);
  const { origin, dataDir, dropped } = context;
  const html = await fetch(origin).then((response) => response.text());
  assert.match(html, /Phòng thi SoDiTEC/);
  const response = await fetch(`${origin}/exam.json`);
  const exam = await response.json();
  assert.ok(exam.questions.every((question) => !('answer' in question)));
  assert.equal((await fetch(`${origin}/src/worker.js`)).status, 404);
  assert.equal((await fetch(`${origin}/api/export?shard=0`)).status, 401);
  assert.equal((await fetch(`${origin}/admin.html`)).status, 200);
  const draft = createDraft(exam, 'SDT-00001');
  setAnswer(draft, exam.questions[0], 'C');
  setAnswer(draft, exam.questions[0], 'B');
  setAnswer(draft, exam.questions[1], ' BiT\t');
  assert.equal(draft.answers.q2, ' BiT ');
  setAnswer(draft, exam.questions[2], 'D');
  setAnswer(draft, exam.questions[3], '=1+1,"thử"');
  setAnswer(draft, exam.questions[4], 'A');
  const payload = submission(draft);
  assert.equal((await send(origin, { ...payload, studentCode: 'SDT-05001' })).status, 400);
  const invalid = await send(origin, { ...payload, answers: { ...payload.answers, q2: 'bit\t' } });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, 'INVALID_SUBMISSION');
  assert.equal(readDb(dataDir).rows.length, 0);

  await assert.rejects(send(origin, payload, 'flow'), { name: 'TypeError' });
  const first = readDb(dataDir).rows[0];
  assert.ok(first.receipt);
  assert.equal(first.score, 4);
  assert.deepEqual(JSON.parse(first.answers_json), payload.answers);
  const retries = await Promise.all([send(origin, payload), send(origin, payload)]);
  for (const retry of retries) {
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { receipt: first.receipt, submittedAt: first.submitted_at });
  }
  assert.equal(dropped.get('flow').receipt, first.receipt);
  assert.equal((await send(origin, { ...payload, attemptId: crypto.randomUUID() })).status, 409);
  assert.equal((await send(origin, { ...payload, answers: { ...payload.answers, q1: 'D' } })).status, 409);
  assert.equal(readDb(dataDir).rows.length, 1);
  const [header, data] = parseExport(await exportCsv(TOKEN, origin));
  assert.deepEqual(header, ['ma_hoc_sinh', 'ma_luot', 'thoi_gian_nop_utc', 'ma_xac_nhan',
    'q1', 'q2', 'q3', 'q4', 'q5', 'diem', 'diem_toi_da']);
  assert.deepEqual(data, [payload.studentCode, payload.attemptId, first.submitted_at,
    first.receipt, 'B', ' BiT ', 'D', "'=1+1,\"thử\"", 'A', '4', '5']);
});

test('thử lại 429 và 503 nhưng trả 400 do ứng dụng để người dùng sửa', async () => {
  const receipt = { receipt: crypto.randomUUID(), submittedAt: new Date().toISOString() };
  const responses = [
    { ok: false, status: 429 },
    { ok: false, status: 503 },
    { ok: true, status: 200, result: receipt }
  ];
  const failures = [];
  const confirmed = await submitWithRetry((attempt) => responses[attempt],
    (failure) => failures.push(failure), () => 0);
  assert.deepEqual(confirmed.result, receipt);
  assert.deepEqual(failures, ['HTTP 429', 'HTTP 503']);

  const invalid = { ok: false, status: 400, result: { code: 'INVALID_SUBMISSION' } };
  assert.equal(await submitWithRetry((attempt) => {
    assert.equal(attempt, 0);
    return invalid;
  }), invalid);
});

test('CSV báo lỗi nếu mất thông tin phân trang', async (t) => {
  t.mock.method(globalThis, 'fetch', () => new Response('"csv"\r\n', {
    headers: { 'X-Page-Rows': '0', 'X-Next-After': '' }
  }));
  await assert.rejects(exportCsv(TOKEN), /thiếu dữ liệu phân trang/);
});

test('thiếu biên nhận trả 503 và lần gửi lại nhận bản ghi đã lưu', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { examId, studentCode, attemptId, answers } = submission(createDraft(exam, 'SDT-00001'));
  const row = { attempt_id: attemptId, answers_json: JSON.stringify(answers), receipt: crypto.randomUUID(),
    submitted_at: new Date().toISOString() };
  let calls = 0;
  const env = { SUBMISSION_BATCHER: {
    getByName: () => ({ persist: async () => ({ row: ++calls === 1 ? undefined : row }) })
  } };
  function request() {
    return worker.fetch(new Request('http://127.0.0.1/api/submit', {
      method: 'POST', body: JSON.stringify({ examId, studentCode, attemptId, answers })
    }), env);
  }
  assert.equal((await request()).status, 503);
  const confirmed = await request();
  assert.equal(confirmed.status, 200);
  assert.deepEqual(await confirmed.json(), { receipt: row.receipt, submittedAt: row.submitted_at });
});
