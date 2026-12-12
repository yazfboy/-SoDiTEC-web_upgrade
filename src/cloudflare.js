import { DurableObject } from 'cloudflare:workers';
import worker from './worker.js';

export default worker;

const WAIT_MS = 100;
const BATCH_SIZE = 96;
const MAX_PENDING = 256;
const INSERT = `INSERT INTO submissions
  (student_code, attempt_id, receipt, submitted_at, answers_json, score)
  SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'),
    json_extract(value, '$[2]'), json_extract(value, '$[3]'),
    json_extract(value, '$[4]'), json_extract(value, '$[5]')
  FROM json_each(?) WHERE true ON CONFLICT(student_code) DO NOTHING`;
const RECEIPTS = `SELECT student_code, attempt_id, receipt, submitted_at, answers_json
  FROM submissions WHERE student_code IN (SELECT value FROM json_each(?))`;

export class SubmissionBatcher extends DurableObject {
  #pending = [];
  #running = false;

  persist(shard, submission) {
    if (this.#pending.length >= MAX_PENDING) throw new Error('Hàng đợi nộp đang đầy.');
    const result = new Promise((resolve, reject) => {
      this.#pending.push({ submission, resolve, reject });
    });
    if (!this.#running) {
      this.#running = true;
      this.ctx.waitUntil(this.#drain(shard));
    }
    return result;
  }

  async #drain(shard) {
    const db = this.env[`DB${shard}`];
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    while (this.#pending.length) {
      const pending = this.#pending.splice(0, BATCH_SIZE);
      try {
        const values = pending.map(({ submission }) => submission);
        const started = Date.now();
        // Read the winning row for each code in the same D1 transaction as the insert.
        const [write, read] = await db.batch([
          db.prepare(INSERT).bind(JSON.stringify(values)),
          db.prepare(RECEIPTS).bind(JSON.stringify(values.map(([code]) => code)))
        ]);
        const rows = new Map(read.results.map((row) => [row.student_code, row]));
        const timing = this.env.SODITEC_MEASURE === '1' ? {
          id: crypto.randomUUID(), size: pending.length, elapsed: Date.now() - started,
          rowsRead: write.meta.rows_read + read.meta.rows_read,
          rowsWritten: write.meta.rows_written + read.meta.rows_written
        } : undefined;
        for (const { submission: [code], resolve } of pending) {
          resolve({ row: rows.get(code), timing });
        }
      } catch (error) {
        for (const { reject } of pending) reject(error);
      }
    }
    this.#running = false;
  }
}
