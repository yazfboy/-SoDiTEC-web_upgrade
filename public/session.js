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
  draft.answers[question.id] = question.kind === 'short' ? value.slice(0, SHORT_LIMIT) : value;
}

export function submission(draft) {
  const { examId, studentCode, attemptId, answers } = draft;
  return { examId, studentCode, attemptId, answers };
}
