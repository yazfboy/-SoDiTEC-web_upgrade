export const SHORT_LIMIT = 120;
export const SHARD_COUNT = 5;

export function normalizeCode(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

export function studentNumber(code) {
  if (!/^SDT-\d{5}$/.test(code)) return 0;
  const number = Number(code.slice(4));
  return number >= 1 && number <= 5000 ? number : 0;
}

export function createDraft(exam, studentCode) {
  return {
    examId: exam.id,
    studentCode,
    attemptId: crypto.randomUUID(),
    index: 0,
    answers: Object.fromEntries(exam.questions.map(({ id }) => [id, ''])),
    status: 'editing'
  };
}

export function setAnswer(draft, question, value) {
  if (draft.status !== 'editing') return;
  draft.answers[question.id] = question.kind === 'short' ?
    value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, SHORT_LIMIT) : value;
}

export function submission(draft) {
  const { examId, studentCode, attemptId, answers } = draft;
  return { examId, studentCode, attemptId, answers };
}

export async function fetchWithin(url, options, read) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    return await read(await fetch(url, { ...options, signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

export function validReceipt(value) {
  return typeof value?.receipt === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.receipt) &&
    Number.isFinite(Date.parse(value.submittedAt));
}

export async function submitWithRetry(request, onFailure = () => {}, random = Math.random) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let failure;
    try {
      const response = await request(attempt);
      if (response.ok && validReceipt(response.result)) return response;
      if (!response.ok && response.status !== 429 && response.status < 500) return response;
      failure = response.ok ? 'Phản hồi thiếu mã xác nhận' : `HTTP ${response.status}`;
    } catch (error) {
      failure = error;
    }
    onFailure(failure, attempt);
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 150 * 2 ** attempt + 150 * random()));
    }
  }
  return null;
}
