import { exportCsv } from './export.js';

const form = document.getElementById('export-form');
const status = document.getElementById('export-status');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button');
  const token = document.getElementById('admin-token');
  button.disabled = true;
  status.textContent = 'Đang tải các bài đã nộp…';
  try {
    let rows = 0;
    const csv = await exportCsv(token.value.trim(), '', (count) => { rows += count; });
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'soditec-bai-nop.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    token.value = '';
    status.textContent = `CSV đã sẵn sàng với ${rows} bài nộp.`;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
