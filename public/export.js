export async function exportCsv(token, origin = '', onPage = () => {}) {
  let shard = '0';
  let after = '';
  const chunks = ['\uFEFF'];
  while (shard) {
    const query = new URLSearchParams({ shard, after });
    const response = await fetch(`${origin}/api/export?${query}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw new Error(problem.error ?? 'Không tải được CSV. Hãy thử lại.');
    }
    chunks.push(await response.text());
    const nextAfter = response.headers.get('X-Next-After');
    after = nextAfter || '';
    if (!after) shard = response.headers.get('X-Next-Shard');
    onPage();
  }
  return chunks.join('');
}
