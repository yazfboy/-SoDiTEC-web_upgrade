import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportCsv } from '../public/export.js';
import { createDraft, SHARD_COUNT, submission } from '../public/session.js';
import { parseExport, send, TOKEN } from './fixture.js';
import { workerdFixture } from './workerd-fixture.js';

test('gom lô Workerd giữ một biên nhận và CSV khớp D1 sau khi lưu', async (t) => {
  const context = await workerdFixture();
  t.after(context.dispose);
  const { origin } = context;
  const exam = await fetch(origin + '/exam.json').then((response) => response.json());
  const payloads = Array.from({ length: 12 }, (_, index) => {
    const code = 'SDT-' + String(index * SHARD_COUNT + 1).padStart(5, '0');
    const draft = createDraft(exam, code);
    Object.assign(draft.answers, { q1: 'B', q2: 'bit', q3: 'D', q4: '10', q5: 'A' });
    return submission(draft);
  });
  const repeated = payloads[0];
  const changed = { ...repeated, answers: { ...repeated.answers, q1: 'C' } };
  const responses = await Promise.all([...payloads, repeated].map((payload) => send(origin, payload)));
  assert.ok(responses.every((response) => response.status === 200));
  const measurements = responses.map((response) => JSON.parse(response.headers.get('X-SoDiTEC-Measure')));
  assert.ok(measurements.some((result) => result.size > 1));
  const confirmations = await Promise.all(responses.map((response) => response.json()));
  assert.deepEqual(confirmations[0], confirmations.at(-1));
  assert.equal((await send(origin, changed)).status, 409);
  assert.deepEqual(await send(origin, repeated).then((response) => response.json()), confirmations[0]);

  const [, ...csv] = parseExport(await exportCsv(TOKEN, origin));
  assert.equal(csv.length, payloads.length);
  const { rows } = await context.readDb();
  assert.equal(rows.length, payloads.length);
  for (const [index, row] of rows.entries()) {
    assert.equal(row.shard, 0);
    assert.equal(row.receipt, confirmations[index].receipt);
    assert.equal(row.score, 5);
    assert.deepEqual(csv[index], [row.student_code, row.attempt_id, row.submitted_at,
      row.receipt, 'B', 'bit', 'D', '10', 'A', '5', '5']);
  }
});
