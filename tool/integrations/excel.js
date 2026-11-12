import { Worker } from 'node:worker_threads';

function readWorkbook(buffer) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./excel-worker.js', import.meta.url), {
      workerData: buffer, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
    });
    const timeout = setTimeout(() => { worker.terminate(); reject(new Error('Timeout')); }, 5000);
    worker.once('message', result => { clearTimeout(timeout); worker.terminate(); result.error ? reject(new Error(result.error)) : resolve(result.rows); });
    worker.once('error', error => { clearTimeout(timeout); reject(error); });
    worker.once('exit', code => { clearTimeout(timeout); if (code !== 0) reject(new Error('Reader stopped')); });
  });
}

export const columns = ['Название идеи', 'Описание', 'Польза (1–5)', 'Уверенность (%)', 'Трудозатраты (дни)'];
export const titleKey = title => title.trim().normalize('NFC').toLocaleLowerCase('ru-RU');
export function importError(message) { return Object.assign(new Error(message), { status: 400, importMessage: message }); }

export async function readIdeas(buffer, validate) {
  let rows;
  try { rows = await readWorkbook(buffer); }
  catch { throw importError('Не удалось прочитать Excel. Выберите исправный файл .xlsx без пароля.'); }
  if (!rows.length || rows[0].length !== columns.length || columns.some((name, i) => rows[0][i]?.trim?.() !== name)) {
    throw importError(`Первая строка должна содержать колонки: ${columns.join('; ')}.`);
  }
  if (rows.length > 1001) throw importError('В файле допускается не больше 1000 идей.');
  const seen = new Set();
  const ideas = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.every(value => value === null || value === '')) continue;
    const [title, description, benefit, confidence, effort] = row;
    const idea = { title: typeof title === 'string' ? title.trim() : title,
      description: description == null ? '' : description, benefit, confidence, effort };
    const errors = validate(idea);
    if (Object.keys(errors).length) throw importError(`Строка ${i + 1}: ${Object.values(errors).join(' ')}`);
    if (idea.title.length > 500 || idea.description.length > 15500) throw importError(`Строка ${i + 1}: слишком длинный текст.`);
    idea.description = idea.description.trim();
    const key = titleKey(idea.title);
    if (seen.has(key)) throw importError(`Строка ${i + 1}: название повторяется. Названия в файле должны быть уникальны.`);
    seen.add(key); ideas.push(idea);
  }
  if (!ideas.length) throw importError('В файле нет идей для загрузки.');
  return ideas;
}
