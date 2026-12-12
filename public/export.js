import { fetchWithin, SHARD_COUNT, studentNumber } from './session.js';

export async function exportCsv(token, origin = '', onPage = () => {}) {
  let shard = 0;
  let after = '';
  const chunks = ['\uFEFF'];
  while (shard < SHARD_COUNT) {
    const query = new URLSearchParams({ shard, after });
    const page = await fetchWithin(`${origin}/api/export?${query}`, {
      headers: { Authorization: `Bearer ${token}` }
    }, async (response) => {
      if (!response.ok) {
        const problem = await response.json().catch(() => ({}));
        throw new Error(problem.error ?? 'Không tải được CSV. Hãy thử lại.');
      }
      return {
        body: await response.text(),
        rows: response.headers.get('X-Page-Rows'),
        nextAfter: response.headers.get('X-Next-After'),
        nextShard: response.headers.get('X-Next-Shard')
      };
    });
    const expectedShard = page.nextAfter || shard + 1 === SHARD_COUNT ? '' : String(shard + 1);
    const hasHeader = shard === 0 && !after;
    const lines = page.body ? page.body.split('\r\n').length - 1 : 0;
    if (!/^\d+$/.test(page.rows ?? '') || page.nextAfter === null ||
        (page.nextAfter && (!studentNumber(page.nextAfter) || page.nextAfter <= after)) ||
        page.nextShard !== expectedShard || lines !== Number(page.rows) + Number(hasHeader)) {
      throw new Error('CSV thiếu dữ liệu phân trang. Hãy thử lại.');
    }
    chunks.push(page.body);
    onPage(Number(page.rows));
    after = page.nextAfter;
    if (!after) shard++;
  }
  return chunks.join('');
}
