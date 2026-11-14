import { evaluateIdeas } from './dashboard-model.js';
const content = document.querySelector('#dashboard-content');
const status = document.querySelector('#dashboard-status');
const refresh = document.querySelector('#refresh-dashboard');
const format = value => value === null || value === undefined ? 'нет данных' : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value);
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function detail(label, text) {
  const node = element('details');
  node.append(element('summary', label), element('p', text || 'Не указано'));
  return node;
}
function render(rows) {
  const fragment = document.createDocumentFragment();
  const aggregates = [
    ['Всего идей', rows.length, 'total'],
    ['Хорошие идеи', rows.filter(r => r.category === 'good').length, 'good'],
    ['Плохие идеи', rows.filter(r => r.category === 'bad').length, 'bad'],
    ['Без оценки', rows.filter(r => r.category === 'unknown').length, 'unknown'],
  ];
  const chart = element('section', undefined, 'panel rating-chart');
  chart.append(element('h2', 'Количество идей'));
  const list = element('ul', undefined, 'rating-list');
  for (const [label, count, category] of aggregates) {
    const item = element('li', undefined, 'rating-row ' + category);
    const track = element('div', undefined, 'rating-track');
    track.setAttribute('aria-hidden', 'true');
    const fill = element('span', undefined, 'rating-fill');
    fill.style.width = (rows.length ? count / rows.length * 100 : 0) + '%';
    track.append(fill);
    item.append(element('span', label, 'rating-name'), track, element('strong', format(count), 'rating-value'));
    list.append(item);
  }
  chart.append(list); fragment.append(chart);
  if (!rows.length) fragment.append(element('p', 'Идей пока нет. Добавьте их на главной странице.'));
  for (const row of rows) {
    const idea = row.idea || {};
    const card = element('article', undefined, `dashboard-card ${row.category}`);
    card.append(element('span', { good: 'Хорошая идея', bad: 'Плохая идея', unknown: 'Нет оценки' }[row.category], 'category'), element('h2', idea.title || 'Без названия'), element('div', row.score === null ? 'Нет оценки' : `${format(row.score)} / 100`, 'integral-score'));
    const bar = element('div', undefined, 'dashboard-bar');
    const fill = element('span'); fill.style.width = `${row.score ?? 0}%`; bar.append(fill); card.append(bar);
    card.append(element('p', `Реализуемость: ${format(idea.assessment?.score ?? null)}/10 · Приоритет: ${format(row.priority)} · Польза: ${format(idea.benefit)}/5 · Уверенность: ${format(idea.confidence)}% · Трудозатраты: ${format(idea.effort)} дней`, 'dashboard-meta'));
    card.append(element('p', `Что делать: ${row.category === 'good' ? 'проверить условия реализации и выбрать небольшой пилот с критериями результата.' : row.category === 'bad' ? 'пересмотреть предложенный способ и уточнить ограничения до решения о реализации.' : 'заполнить обязательные оценки и получить обоснование реализуемости.'}`));
    card.append(detail('Описание идеи', idea.description), detail('Почему такая оценка: мнение источника', idea.assessment?.reasoning), detail('Условия и следующий шаг', idea.assessment?.conditions));
    if (row.components) card.append(detail('Состав балла', `Реализуемость: ${format(row.components.feasibility)}; приоритет: ${format(row.components.priority)}; польза: ${format(row.components.benefit)}; уверенность: ${format(row.components.confidence)}. Итог считается до округления.`));
    card.append(element('p', `Источник оценки: ${idea.assessment?.source || 'не указан'} · Дата оценки: ${idea.assessment?.reviewedAt || 'не указана'} · ID: ${idea.id || 'не указан'}`, 'dashboard-meta'));
    fragment.append(card);
  }
  content.replaceChildren(fragment);
}
async function load() {
  refresh.disabled = true; content.setAttribute('aria-busy', 'true');
  status.textContent = 'Загрузка данных…'; content.replaceChildren();
  try {
    const response = await fetch('/api/ideas', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('HTTP error');
    render(evaluateIdeas(await response.json()));
    status.textContent = `Данные загружены с сервера: ${new Date().toLocaleString('ru-RU')}. Для обновления нажмите «Обновить данные».`;
  } catch {
    status.textContent = 'Не удалось загрузить идеи с сервера. Нажмите «Обновить данные», чтобы повторить.';
  } finally { refresh.disabled = false; content.setAttribute('aria-busy', 'false'); }
}
refresh.addEventListener('click', load);
load();
