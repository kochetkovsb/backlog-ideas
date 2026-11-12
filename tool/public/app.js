const form = document.querySelector('#idea-form');
const status = document.querySelector('#status');
const container = document.querySelector('#ideas');
const retry = document.querySelector('#retry');
const save = document.querySelector('#save');
const cancel = document.querySelector('#cancel');
const fields = ['title', 'description', 'benefit', 'confidence', 'effort'];
const importButton = document.querySelector('#import-file');
const excelFile = document.querySelector('#excel-file');
const exportButton = document.querySelector('#export-file');
let ideas = [];
let editing = null;
let busy = false;
let loadVersion = 0;
let pollingTimer;

async function confirmImportAnalysis(candidates) {
  if (!candidates.length) return false;
  const dialog = document.querySelector('#import-analysis-dialog');
  document.querySelector('#import-analysis-list').textContent = candidates.map((idea, index) =>
    `${index + 1}. ${idea.title}\n${idea.description || '(без описания)'}`).join('\n\n');
  document.querySelector('#import-analysis-count').textContent = String(candidates.length);
  return new Promise(resolve => {
    dialog.returnValue = 'no';
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
    dialog.showModal();
  });
}

async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json' } });
  if (response.status === 204) return;
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message || 'Не удалось выполнить действие.'), { errors: data.errors });
  return data;
}
function message(error) { return error instanceof TypeError ? 'Нет связи с приложением. Проверьте, что оно запущено, и попробуйте снова.' : error.message; }
function setBusy(value) {
  busy = value;
  importButton.disabled = value;
  exportButton.disabled = value;
  excelFile.disabled = value;
  if (value) loadVersion++;
  form.querySelectorAll('input, textarea, button').forEach(element => { element.disabled = value; });
  container.querySelectorAll('button').forEach(element => { element.disabled = value; });
}
function reset() {
  editing = null; form.reset(); cancel.hidden = true;
  document.querySelector('#form-title').textContent = 'Новая идея'; save.textContent = 'Добавить идею';
  showErrors({});
}
function showErrors(errors) {
  for (const field of fields) {
    document.querySelector(`#${field}-error`).textContent = errors[field] || '';
    form.elements[field].setAttribute('aria-invalid', Boolean(errors[field]));
  }
}
function textElement(tag, text, className) {
  const element = document.createElement(tag); element.textContent = text;
  if (className) element.className = className;
  return element;
}
function render() {
  const openReviews = new Set(Array.from(container.querySelectorAll('.assessment[open]'), element => element.dataset.ideaId));
  const focusedCard = document.activeElement?.closest('.idea');
  const focusedId = focusedCard?.dataset.ideaId;
  const focusedAction = document.activeElement?.dataset.action;
  container.replaceChildren();
  document.querySelector('#count').textContent = ideas.length;
  if (!ideas.length) {
    const empty = textElement('div', '', 'empty');
    empty.append(textElement('div', '+', 'empty-icon'), textElement('h3', 'Здесь начинается следующий шаг'), textElement('p', 'Добавьте первую идею в форму слева. Мы рассчитаем приоритет и расставим идеи по порядку.'));
    container.append(empty); return;
  }
  for (const [index, idea] of ideas.entries()) {
    const card = textElement('article', '', 'idea');
    card.dataset.ideaId = idea.id;
    const heading = textElement('div', '', 'idea-heading');
    const title = textElement('div', '', 'idea-name');
    title.append(textElement('span', String(index + 1).padStart(2, '0'), 'rank'), textElement('h3', idea.title));
    const score = textElement('div', '', 'score');
    score.append(textElement('strong', idea.priority.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })), textElement('small', 'приоритет'));
    heading.append(title, score); card.append(heading);
    if (idea.description) card.append(textElement('p', idea.description, 'description'));
    card.append(textElement('p', `Польза ${idea.benefit} / 5 · Уверенность ${idea.confidence}% · ${idea.effort} дн.`, 'metrics'));
    const review = textElement('details', '', 'assessment');
    review.dataset.ideaId = idea.id;
    review.open = openReviews.has(idea.id);
    const analysisStatus = idea.analysis?.status;
    const statusLabel = {pending: 'в очереди', running: 'анализируем…', error: 'ошибка анализа', blocked: 'не подключено'}[analysisStatus];
    const summary = textElement('summary', `Экспертное мнение ИИ${statusLabel ? ` · ${statusLabel}` : ''}`, 'assessment-label');
    summary.dataset.action = 'summary'; review.append(summary);
    if (idea.assessment) {
      const assessment = idea.assessment;
      review.append(
        textElement('h4', `Реализуемость: ${assessment.score} / 10`),
        textElement('p', `Обоснование: ${assessment.reasoning}`),
        textElement('p', `Условия и следующий шаг: ${assessment.conditions}`),
        textElement('small', `${assessment.source === 'Автоматический анализ ИИ' ? 'Автоматический анализ ИИ' : 'Подготовлено ИИ в чате'} · ${new Date(assessment.reviewedAt).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })} · Предварительное мнение по описанию, не гарантия результата`),
      );
    } else {
      if (analysisStatus === 'pending' || analysisStatus === 'running') {
        review.append(textElement('p', 'Идея сохранена. ИИ готовит оценку реализуемости; она появится здесь автоматически.'));
      } else {
        review.append(textElement('p', idea.analysis?.message || 'Пока не подготовлено. Можно запросить анализ этой идеи.'));
      }
    }
    if (!['pending', 'running'].includes(analysisStatus) && (!idea.assessment || analysisStatus === 'error')) {
      const analyze = textElement('button', 'Повторить анализ'); analyze.type = 'button';
      analyze.dataset.action = 'analyze';
      analyze.addEventListener('click', async () => {
        if (busy) return;
        if (!confirm(`Отправить название и описание идеи «${idea.title}» в Cloud.ru для анализа? Запрос оплачивается по тарифу сервиса.\n\n${idea.description || '(без описания)'}`)) return;
        setBusy(true);
        try { await api(`/api/ideas/${idea.id}/analyze`, {method:'POST', body:JSON.stringify({title:idea.title,description:idea.description})}); await load('Запрос на анализ сохранён.'); }
        catch(error) { status.textContent = message(error); }
        finally { setBusy(false); }
      });
      review.append(analyze);
    }
    card.append(review);
    const actions = textElement('div', '', 'actions');
    const edit = textElement('button', 'Редактировать'); edit.type = 'button';
    edit.dataset.action = 'edit';
    edit.addEventListener('click', () => {
      if (busy) return;
      editing = idea.id; fields.forEach(field => { form.elements[field].value = idea[field]; });
      showErrors({}); cancel.hidden = false; save.textContent = 'Сохранить изменения';
      document.querySelector('#form-title').textContent = 'Редактирование идеи';
      form.elements.title.focus(); form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    const remove = textElement('button', 'Удалить', 'delete'); remove.type = 'button';
    remove.dataset.action = 'delete';
    remove.addEventListener('click', async () => {
      if (busy || !confirm(`Удалить идею «${idea.title}»?`)) return;
      setBusy(true);
      try {
        await api(`/api/ideas/${idea.id}`, { method: 'DELETE' });
        if (editing === idea.id) reset();
        await load('Идея удалена.');
      } catch (error) { status.textContent = message(error); }
      finally { setBusy(false); }
    });
    actions.append(edit, remove); card.append(actions); container.append(card);
  }
  if (focusedId && focusedAction) {
    const card = Array.from(container.querySelectorAll('.idea')).find(element => element.dataset.ideaId === focusedId);
    Array.from(card?.querySelectorAll('[data-action]') || []).find(element => element.dataset.action === focusedAction)?.focus({preventScroll:true});
  }
}
function schedulePolling() {
  clearTimeout(pollingTimer);
  if (document.hidden || !ideas.some(idea => ['pending', 'running'].includes(idea.analysis?.status))) return;
  pollingTimer = setTimeout(() => load('', true).catch(() => { schedulePolling(); }), 2000);
}
async function load(notice = '', background = false) {
  if (background && busy) { schedulePolling(); return; }
  const version = ++loadVersion;
  container.setAttribute('aria-busy', 'true');
  try {
    const incoming = await api('/api/ideas');
    if (version !== loadVersion) return;
    if (JSON.stringify(ideas) !== JSON.stringify(incoming) || !container.children.length) { ideas = incoming; render(); }
    if (!background) status.textContent = notice;
    retry.hidden = true;
  } catch (error) { if (!background && version === loadVersion) retry.hidden = false; throw error; }
  finally { if (version === loadVersion) container.setAttribute('aria-busy', 'false'); schedulePolling(); }
}
form.addEventListener('submit', async event => {
  event.preventDefault(); if (busy) return;
  const body = {}; const errors = {};
  for (const field of fields) {
    const raw = form.elements[field].value.trim();
    body[field] = ['title', 'description'].includes(field) ? raw : raw === '' ? null : Number(raw);
  }
  if (!body.title) errors.title = 'Напишите название идеи.';
  if (body.benefit === null || !Number.isFinite(body.benefit) || body.benefit < 1 || body.benefit > 5) errors.benefit = 'Укажите пользу числом от 1 до 5.';
  if (body.confidence === null || !Number.isFinite(body.confidence) || body.confidence < 0 || body.confidence > 100) errors.confidence = 'Укажите уверенность числом от 0 до 100.';
  if (!Number.isFinite(body.effort) || body.effort <= 0) errors.effort = 'Укажите трудозатраты числом больше нуля.';
  showErrors(errors);
  if (Object.keys(errors).length) { form.elements[Object.keys(errors)[0]].focus(); return; }
  setBusy(true); status.textContent = 'Сохраняем…';
  try {
    await api(editing ? `/api/ideas/${editing}` : '/api/ideas', { method: editing ? 'PUT' : 'POST', body: JSON.stringify(body) });
    reset(); await load('Идея сохранена.');
  } catch (error) { showErrors(error.errors || {}); status.textContent = message(error); }
  finally { setBusy(false); }
});
cancel.addEventListener('click', reset);
exportButton.addEventListener('click', async () => {
  if (busy) return;
  setBusy(true); status.textContent = 'Готовим Excel…';
  try {
    const response = await fetch('/api/export/excel');
    if (!response.ok) throw new Error('Не удалось выгрузить реестр. Попробуйте снова.');
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url; link.download = 'список идей.xlsx';
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    status.textContent = 'Файл Excel передан браузеру для скачивания.';
  } catch (error) { status.textContent = message(error); }
  finally { setBusy(false); }
});
importButton.addEventListener('click', () => { if (!busy) excelFile.click(); });
excelFile.addEventListener('change', async () => {
  const file = excelFile.files[0];
  if (!file || busy) return;
  if (!file.name.toLowerCase().endsWith('.xlsx') || file.size > 1024 * 1024) {
    status.textContent = 'Выберите файл .xlsx размером до 1 МБ.'; excelFile.value = ''; return;
  }
  setBusy(true); status.textContent = 'Читаем таблицу…';
  try {
    const response = await fetch('/api/import/excel?reviewCandidates=true', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'Не удалось загрузить файл.');
    reset();
    await load(`Добавлено: ${result.added}. Обновлено: ${result.updated}. Без изменений: ${result.unchanged}.`);
    const candidates = result.candidates || [];
    if (await confirmImportAnalysis(candidates)) {
      let queued = 0;
      try {
        for (const idea of candidates) {
          await api(`/api/ideas/${idea.id}/analyze`, { method: 'POST', body: JSON.stringify({ title: idea.title, description: idea.description }) });
          queued++;
        }
        await load(`Файл загружен. Запросов на анализ сохранено: ${queued}.`);
      } catch (error) {
        await load(`Файл загружен. Запросов на анализ сохранено: ${queued}. ${message(error)}`);
      }
    } else if (candidates.length) status.textContent += ' Анализ ИИ не запущен.';
  } catch (error) { status.textContent = message(error); }
  finally { excelFile.value = ''; setBusy(false); }
});
retry.addEventListener('click', () => load().catch(error => { status.textContent = message(error); }));
load().catch(error => { status.textContent = message(error); });
window.addEventListener('focus', () => {
  if (!busy) load('', true).catch(() => { schedulePolling(); });
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(pollingTimer);
  else if (!busy) load('', true).catch(() => { schedulePolling(); });
});
