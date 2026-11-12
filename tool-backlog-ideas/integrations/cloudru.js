import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReviewer } from '../ai-review.js';

const filename = fileURLToPath(import.meta.url);
const endpoint = 'https://foundation-models.api.cloud.ru/v1';
export const testIdea = Object.freeze({
  title: 'Добавить поиск по названиям в личный список заметок',
  description: 'Локальное приложение одного пользователя. Нужен поиск по подстроке названия без учёта регистра. Оцени реализуемость, риски архитектуры, безопасности и надёжности; неизвестные условия укажи явно.',
});

export function loadCloudruSettings() {
  try { return parseEnv(readFileSync(path.resolve(path.dirname(filename), process.env.CLOUDRU_ENV_FILE || '../../.env'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw new Error('Не удалось прочитать настройки Cloud.ru.'); }
}

export function createCloudruReviewer(settings, fetcher = fetch) {
  if (settings.CLOUDRU_BASE_URL && settings.CLOUDRU_BASE_URL !== endpoint) {
    throw new Error('Для Cloud.ru требуется официальный адрес Foundation Models.');
  }
  const reviewer = createReviewer({
    AI_API_KEY: settings.CLOUDRU_API_KEY,
    AI_MODEL: settings.CLOUDRU_MODEL,
    AI_BASE_URL: endpoint,
  }, fetcher);
  if (!reviewer) throw new Error('Заполните CLOUDRU_API_KEY и CLOUDRU_MODEL в корневом .env.');
  return (idea, signal) => reviewer({
    title: idea.title,
    description: `${idea.description}\n\nПри оценке отдельно учти архитектуру, безопасность и надёжность. Не считай эту оценку подтверждением соответствия требованиям или прохождения Quality Gate.`,
  }, signal);
}

if (process.argv[1] && path.resolve(process.argv[1]) === filename) {
  const action = process.argv[2];
  try {
    const settings = loadCloudruSettings();
    if (action === 'status') {
      console.log(JSON.stringify({ keyPresent: Boolean(settings.CLOUDRU_API_KEY?.trim()), model: settings.CLOUDRU_MODEL, enabled: settings.CLOUDRU_ENABLED === 'true' }));
    } else if (action === 'test' && process.argv.includes('--confirm-send')) {
      const result = await createCloudruReviewer(settings)(testIdea, AbortSignal.timeout(120000));
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log('status — проверка настроек без запроса; test --confirm-send — один запрос с вымышленной идеей, без записи в базу.');
      process.exitCode = 1;
    }
  } catch {
    console.error('Проверка Cloud.ru не выполнена. Проверьте настройки, доступ к модели и сеть. Секреты и ответ провайдера скрыты.');
    process.exitCode = 1;
  }
}
