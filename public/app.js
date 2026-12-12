import { createDraft, fetchWithin, normalizeCode, setAnswer, SHORT_LIMIT, studentNumber,
  submission, submitWithRetry, validReceipt } from './session.js';

const $ = (id) => document.getElementById(id);
const ACTIVE = 'soditec:active';
const screens = ['welcome', 'quiz', 'pending', 'receipt'];
let exam;
let draft;
let sending = false;
const unsavedAnswers = new Set();

function screen(name) {
  for (const id of screens) $(id).hidden = id !== name;
}

function key(code) {
  return `soditec:${exam.id}:${code}`;
}

function answerKey(code, question) {
  return key(code) + ':answer:' + question.id;
}

function save(value) {
  const draftKey = key(value.studentCode);
  localStorage.setItem(value.status === 'editing' ? draftKey : draftKey + ':submitted', JSON.stringify(value));
}

function saveEdit(value = draft, question) {
  try {
    if (question) localStorage.setItem(answerKey(value.studentCode, question), value.answers[question.id]);
    else save(value);
    $('draft-status').textContent = 'Bản nháp đã lưu trên thiết bị này.';
    return true;
  } catch {
    $('draft-status').textContent = 'Không lưu được bản nháp. Hãy giải phóng bộ nhớ trình duyệt và thử lại.';
    return false;
  }
}

function read(code) {
  try {
    const draftKey = key(code);
    const stored = JSON.parse(localStorage.getItem(draftKey + ':submitted') ?? localStorage.getItem(draftKey));
    if (stored?.examId === exam.id && stored.studentCode === code &&
        typeof stored.attemptId === 'string' && Number.isInteger(stored.index) &&
        exam.questions[stored.index] && exam.questions.every(({ id }) => typeof stored.answers?.[id] === 'string') &&
        ['editing', 'pending', 'received'].includes(stored.status) &&
        (stored.status !== 'received' || validReceipt(stored.confirmation))) {
      if (stored.status === 'editing') {
        for (const question of exam.questions) {
          setAnswer(stored, question, localStorage.getItem(answerKey(code, question)) ?? stored.answers[question.id]);
        }
      }
      return stored;
    }
  } catch {
    // A corrupt value cannot be used as a draft.
  }
  return null;
}

async function loadExam() {
  if (exam) return;
  exam = await fetchWithin('/exam.json', {}, (response) => {
    if (!response.ok) throw new Error('Không mở được đề.');
    return response.json();
  });
}

function answered() {
  return exam.questions.filter(({ id }) => draft.answers[id].trim()).length;
}

function progress() {
  $('progress-text').textContent = `Đã trả lời ${answered()}/${exam.questions.length} câu`;
  $('progress-bar').max = exam.questions.length;
  $('progress-bar').value = answered();
  for (const [index, button] of [...$('question-list').children].entries()) {
    const hasAnswer = Boolean(draft.answers[exam.questions[index].id].trim());
    button.classList.toggle('answered', hasAnswer);
    button.setAttribute('aria-label', `Câu ${index + 1}${hasAnswer ? ', đã trả lời' : ', chưa trả lời'}`);
    if (index === draft.index) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  }
}

function changeAnswer(question, value) {
  setAnswer(draft, question, value);
  if (saveEdit(draft, question)) unsavedAnswers.delete(question.id);
  else unsavedAnswers.add(question.id);
  progress();
}

function renderQuestion(focus) {
  const question = exam.questions[draft.index];
  $('question-position').textContent = `Câu ${draft.index + 1} / ${exam.questions.length} · ${question.kind === 'choice' ? 'Trắc nghiệm' : 'Điền ngắn'}`;
  $('question-title').textContent = question.prompt;
  const field = $('answer-field');
  field.replaceChildren();
  if (question.kind === 'choice') {
    field.setAttribute('role', 'group');
    field.setAttribute('aria-labelledby', 'question-title');
    for (const [index, option] of question.options.entries()) {
      const value = String.fromCharCode(65 + index);
      const label = document.createElement('label');
      label.className = 'option';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = question.id;
      input.value = value;
      input.checked = draft.answers[question.id] === value;
      input.addEventListener('change', () => changeAnswer(question, value));
      const text = document.createElement('span');
      text.textContent = `${value}. ${option}`;
      label.append(input, text);
      field.append(label);
    }
  } else {
    field.removeAttribute('role');
    field.removeAttribute('aria-labelledby');
    const label = document.createElement('label');
    label.htmlFor = 'short-answer';
    label.textContent = 'Câu trả lời của em';
    const input = document.createElement('input');
    input.id = 'short-answer';
    input.type = 'text';
    input.maxLength = SHORT_LIMIT;
    input.autocomplete = 'off';
    input.value = draft.answers[question.id];
    input.addEventListener('input', () => {
      changeAnswer(question, input.value);
      const cleaned = draft.answers[question.id];
      if (input.value !== cleaned) {
        const position = input.selectionStart;
        input.value = cleaned;
        input.setSelectionRange(position, position);
      }
    });
    field.append(label, input);
  }
  $('previous').disabled = draft.index === 0;
  $('next').textContent = draft.index === exam.questions.length - 1 ? 'Xem trước khi nộp' : 'Câu tiếp';
  progress();
  if (focus) $('question-title').focus();
}

function move(index) {
  draft.index = index;
  saveEdit();
  renderQuestion(true);
}

function showReview() {
  const count = answered();
  $('review-count').textContent = count === exam.questions.length ?
    `Em đã trả lời đủ ${count} câu.` : `Em đã trả lời ${count}/${exam.questions.length} câu. Các câu bỏ trống được tính 0 điểm.`;
  $('review').returnValue = '';
  $('review').showModal();
}

function showDraft() {
  if (draft.status === 'received') {
    $('receipt-student').textContent = draft.studentCode;
    $('receipt-code').textContent = draft.confirmation.receipt;
    $('receipt-time').textContent = new Intl.DateTimeFormat('vi-VN', {
      dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Ho_Chi_Minh'
    }).format(new Date(draft.confirmation.submittedAt)) + ' (giờ Việt Nam)';
    screen('receipt');
    $('receipt').querySelector('h1').focus();
    return;
  }
  if (draft.status === 'pending') {
    showPending('Chờ xác nhận', 'Bài vẫn được giữ trên thiết bị này. Bấm “Gửi lại bài” để nhận xác nhận.', true);
    return;
  }
  $('exam-title').textContent = exam.title;
  $('student-label').textContent = draft.studentCode;
  $('draft-status').textContent = 'Bản nháp được lưu trên thiết bị này.';
  $('question-list').replaceChildren(...exam.questions.map((_, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = index + 1;
    button.addEventListener('click', () => move(index));
    return button;
  }));
  screen('quiz');
  renderQuestion(true);
}

function showPending(title, message, retry) {
  screen('pending');
  $('pending-title').textContent = title;
  $('submit-status').textContent = message;
  $('retry').hidden = !retry;
  $('pending').querySelector('.switch-code').hidden = sending;
  $('pending-title').focus();
}

async function send() {
  if (!draft || draft.status !== 'pending' || sending) return;
  const pending = draft;
  sending = true;
  showPending('Đang gửi bài', 'Đang chờ xác nhận từ máy chủ.', false);
  try {
    const result = await submitWithRetry(() => fetchWithin('/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(submission(pending))
    }, async (response) => ({
      ok: response.ok,
      status: response.status,
      result: await response.json().catch(() => null)
    })), () => {
      $('submit-status').textContent = 'Chưa nhận được xác nhận. Đang tự gửi lại bài…';
    });
    sending = false;
    if (result?.status === 400 && result.result?.code === 'INVALID_SUBMISSION') {
      const editing = { ...pending, status: 'editing' };
      save(editing);
      localStorage.removeItem(key(pending.studentCode) + ':submitted');
      draft = read(pending.studentCode) ?? editing;
      showDraft();
      $('draft-status').textContent = 'Máy chủ từ chối đáp án. Kiểm tra lại các câu rồi nộp lại.';
      return;
    }
    if (result?.status === 409) {
      showPending('Cần đối chiếu bài nộp', result.result?.error ?? 'Mã học sinh đã có bài nộp.', false);
      return;
    }
    if (!result?.ok) throw new Error('Chưa có xác nhận.');
    pending.status = 'received';
    pending.confirmation = result.result;
    try { save(pending); } catch { /* The persisted pending draft can recover this receipt later. */ }
    showDraft();
  } catch {
    sending = false;
    showPending('Chưa có xác nhận', 'Bài vẫn được giữ trên thiết bị này. Kiểm tra kết nối rồi bấm “Gửi lại bài”.', true);
  } finally {
    sending = false;
  }
}

function startError(message) {
  $('start-error').textContent = message;
  $('start-error').hidden = false;
}

async function start(code) {
  const button = $('start-form').querySelector('button');
  button.disabled = true;
  $('start-error').hidden = true;
  try {
    await loadExam();
  } catch {
    startError('Không mở được đề. Hãy kiểm tra kết nối rồi thử lại.');
    button.disabled = false;
    return;
  }
  try {
    draft = read(code);
    if (!draft) {
      draft = createDraft(exam, code);
      save(draft);
    }
    unsavedAnswers.clear();
    localStorage.setItem(ACTIVE, code);
    showDraft();
  } catch {
    startError('Trình duyệt không lưu được bản nháp. Hãy cho phép lưu dữ liệu trang rồi thử lại.');
  } finally {
    button.disabled = false;
  }
}

$('start-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const code = normalizeCode($('student-code').value);
  if (studentNumber(code)) void start(code);
  else {
    startError('Nhập mã từ SDT-00001 đến SDT-05000.');
    $('student-code').focus();
  }
});
$('previous').addEventListener('click', () => move(draft.index - 1));
$('next').addEventListener('click', () => {
  if (draft.index === exam.questions.length - 1) showReview();
  else move(draft.index + 1);
});
$('review-button').addEventListener('click', showReview);
$('review').addEventListener('close', async () => {
  if ($('review').returnValue !== 'submit' || draft.status !== 'editing') return;
  const code = draft.studentCode;
  function freeze() {
    if ($('quiz').hidden || draft.studentCode !== code) return false;
    for (const question of exam.questions) {
      if (!unsavedAnswers.has(question.id)) continue;
      if (!saveEdit(draft, question)) return false;
      unsavedAnswers.delete(question.id);
    }
    const current = read(code);
    if (current && current.status !== 'editing') {
      draft = current;
      showDraft();
      return false;
    }
    const pending = { ...(current ?? draft), index: draft.index, status: 'pending' };
    if (!saveEdit(pending)) return false;
    draft = pending;
    return true;
  }
  const frozen = navigator.locks ? await navigator.locks.request(key(code), freeze) : freeze();
  if (frozen) void send();
});
$('retry').addEventListener('click', send);
window.addEventListener('storage', (event) => {
  if (!draft || ($('quiz').hidden && $('pending').hidden) || sending) return;
  const prefix = key(draft.studentCode);
  if (event.key !== prefix + ':submitted' && !event.key?.startsWith(prefix + ':answer:')) return;
  const current = read(draft.studentCode);
  if (!current) return;
  if (current.status === 'editing' && draft.status === 'editing') {
    const question = exam.questions[draft.index];
    for (const id of unsavedAnswers) current.answers[id] = draft.answers[id];
    const changed = current.answers[question.id] !== draft.answers[question.id];
    draft.answers = current.answers;
    if (changed) renderQuestion(false);
    else progress();
    if ($('review').open) {
      $('review').returnValue = '';
      $('review').close();
    }
    return;
  }
  draft = current;
  $('review').close();
  showDraft();
});
for (const button of document.querySelectorAll('.switch-code')) {
  button.addEventListener('click', () => {
    try { localStorage.removeItem(ACTIVE); } catch { /* Keep the current draft on disk. */ }
    screen('welcome');
    $('student-code').value = '';
    $('student-code').focus();
  });
}
try {
  const active = localStorage.getItem(ACTIVE);
  if (studentNumber(active)) {
    $('student-code').value = active;
    void start(active);
  }
} catch {
  // The code form can show the storage error if the student tries to start.
}
