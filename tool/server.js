import express from 'express';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReviewer, validateReview } from './ai-review.js';
import { createCloudruReviewer, loadCloudruSettings } from './integrations/cloudru.js';
import { readIdeas, titleKey, importError } from './integrations/excel.js';
import { exportIdeas } from './integrations/excel-export.js';

const root = path.dirname(fileURLToPath(import.meta.url));
export const priority = idea => idea.benefit * (idea.confidence / 100) / idea.effort;

export function validate(body) {
  const errors = {};
  if (typeof body.title !== 'string' || !body.title.trim()) errors.title = 'Напишите название идеи.';
  if (typeof body.description !== 'string') errors.description = 'Описание должно быть текстом.';
  for (const [field, min, max, message] of [
    ['benefit', 1, 5, 'Укажите пользу числом от 1 до 5.'],
    ['confidence', 0, 100, 'Укажите уверенность числом от 0 до 100.'],
    ['effort', Number.MIN_VALUE, Infinity, 'Укажите трудозатраты числом больше нуля.'],
  ]) {
    const value = body[field];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) errors[field] = message;
  }
  if (!Object.keys(errors).length && !Number.isFinite(priority(body))) errors.effort = 'Укажите большее число дней.';
  return errors;
}

export async function createApp(dataFile = path.join(root, 'data/db.json'), options = {}) {
  const reviewer = options.reviewer === undefined ? createReviewer() : options.reviewer;
  const dailyLimit = options.dailyLimit ?? Number(process.env.AI_DAILY_LIMIT || 20);
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 1000) throw new Error('Некорректный AI_DAILY_LIMIT.');
  const analysisTimeout = options.analysisTimeout ?? 45000;
  await mkdir(path.dirname(dataFile), { recursive: true });
  let db;
  try { db = JSON.parse(await readFile(dataFile, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    db = { ideas: [] };
    await writeFile(dataFile, JSON.stringify(db));
  }
  if (db && !Array.isArray(db.ideas) && db.lists && typeof db.lists === 'object' && !Array.isArray(db.lists)) {
    const lists = Object.values(db.lists);
    if (!lists.every(Array.isArray)) throw new Error('Некорректный файл данных');
    // Keep every existing idea and each list's insertion order during migration.
    const ideas = lists.flat();
    if (ideas.some(idea => !idea || Object.keys(validate(idea)).length || typeof idea.id !== 'string')) throw new Error('Некорректный файл данных');
    const seen = new Set();
    for (const idea of ideas) {
      if (seen.has(idea.id)) idea.id = randomUUID();
      seen.add(idea.id);
    }
    await copyFile(dataFile, `${dataFile}.backup-${Date.now()}.json`);
    db = { ideas };
    await writeFile(`${dataFile}.tmp`, JSON.stringify(db, null, 2));
    await rename(`${dataFile}.tmp`, dataFile);
  }
  if (!db || !Array.isArray(db.ideas) || db.ideas.some(idea => !idea || Object.keys(validate(idea)).length || typeof idea.id !== 'string')) throw new Error('Некорректный файл данных');
  let queue = Promise.resolve();
  function change(callback) {
    const operation = queue.then(async () => {
      const next = structuredClone(db);
      const result = callback(next);
      const temporary = `${dataFile}.tmp`;
      await writeFile(temporary, JSON.stringify(next, null, 2));
      await rename(temporary, dataFile);
      db = next;
      return result;
    });
    queue = operation.catch(() => {});
    return operation;
  }
  const activeJobs = new Set();
  function enqueue(idea) {
    idea.analysis = {
      jobId: randomUUID(), status: reviewer ? 'pending' : 'blocked',
      message: reviewer ? '' : 'Автоматический анализ не подключён. Идея сохранена; доступен анализ через чат.',
    };
    activeJobs.add(idea.analysis.jobId);
  }
  let working = false;
  let closed = false;
  let activeController;
  let workerRetryTimer;
  let workerPromise = Promise.resolve();
  async function persistOutcome(callback) {
    while (!closed) {
      try { await change(callback); return; }
      catch {
        // Retry the same local result, never another paid model request.
        await new Promise(resolve => setTimeout(resolve, options.commitRetryDelay ?? 1000));
      }
    }
  }
  async function drain() {
    if (working || closed || !reviewer) return;
    working = true;
    try {
      while (!closed) {
        const candidate = db.ideas.find(idea => idea.analysis?.status === 'pending' && activeJobs.has(idea.analysis.jobId));
        if (!candidate) break;
        const id = candidate.id;
        const jobId = candidate.analysis.jobId;
        const today = new Date().toISOString().slice(0, 10);
        const input = await change(next => {
          const idea = next.ideas.find(item => item.id === id);
          if (!idea || idea.analysis?.jobId !== jobId || idea.analysis.status !== 'pending') return null;
          if (next.aiUsage?.day !== today) next.aiUsage = { day: today, count: 0 };
          if (next.aiUsage.count >= dailyLimit) {
            idea.analysis.status = 'error';
            idea.analysis.message = 'Дневной лимит анализа исчерпан. Повторите завтра или запросите анализ через чат.';
            return null;
          }
          next.aiUsage.count++;
          idea.analysis.status = 'running';
          return { title: idea.title, description: idea.description };
        });
        if (!input) continue;
        activeController = new AbortController();
        let timeout;
        try {
          const expired = new Promise((resolve, reject) => {
            timeout = setTimeout(() => { activeController?.abort(); reject(new Error('Модель не ответила вовремя. Идея сохранена.')); }, analysisTimeout);
          });
          const result = await Promise.race([reviewer(input, activeController.signal), expired]);
          clearTimeout(timeout);
          if (!validateReview(result)) throw new Error('Модель вернула некорректную оценку. Идея сохранена.');
          await persistOutcome(next => {
            const idea = next.ideas.find(item => item.id === id);
            if (!idea || idea.analysis?.jobId !== jobId || idea.analysis.status !== 'running') return;
            idea.assessment = { score: result.score, reasoning: result.reasoning.trim(), conditions: result.conditions.trim(),
              reviewedAt: new Date().toISOString(), source: 'Автоматический анализ ИИ', ...(result.model ? { model: result.model } : {}) };
            idea.analysis.status = 'done'; idea.analysis.message = '';
          });
        } catch (error) {
          const knownMessages = /^(Для анализа сократите|Недостаточно средств|Нет доступа к модели|Модель временно|Сервис модели|Модель вернула|Модель не ответила)/;
          const message = knownMessages.test(error.message || '') ? error.message : 'Не удалось выполнить анализ. Идея сохранена. Повторите позже.';
          await persistOutcome(next => {
            const idea = next.ideas.find(item => item.id === id);
            if (!idea || idea.analysis?.jobId !== jobId || idea.analysis.status !== 'running') return;
            idea.analysis.status = closed ? 'pending' : 'error'; idea.analysis.message = closed ? '' : message;
          });
        } finally { clearTimeout(timeout); activeController = null; activeJobs.delete(jobId); }
      }
    } finally { working = false; }
  }
  function startWorker() {
    if (working || closed) return;
    clearTimeout(workerRetryTimer);
    workerPromise = drain().catch(() => {
      console.error('Не удалось сохранить состояние анализа.');
      if (!closed) workerRetryTimer = setTimeout(startWorker, 1000);
    });
  }
  // Only resume persisted jobs; do not spend tokens re-reviewing existing ideas.
  if (options.resumeAnalysis !== false && db.ideas.some(idea => ['pending', 'running'].includes(idea.analysis?.status))) {
    await change(next => {
      for (const idea of next.ideas) if (['pending', 'running'].includes(idea.analysis?.status)) enqueue(idea);
    });
    startWorker();
  }
  const app = express();
  app.locals.closeAI = async () => { closed = true; clearTimeout(workerRetryTimer); activeController?.abort(); await workerPromise; };
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/ideas', (req, res) => {
    const ideas = db.ideas.map(idea => ({ ...idea, priority: priority(idea),
      ...(['pending', 'running'].includes(idea.analysis?.status) && !activeJobs.has(idea.analysis.jobId)
        ? { analysis: { ...idea.analysis, status: 'blocked', message: 'Анализ приостановлен после перезапуска. Запустите его вручную.' } } : {}),
    }));
    // Stable sort preserves insertion order for equal scores.
    ideas.sort((a, b) => b.priority - a.priority);
    res.json(ideas);
  });
  app.get('/api/export/excel', (req, res) => {
    const ideas = [...db.ideas].sort((a, b) => priority(b) - priority(a));
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="ideas.xlsx"; filename*=UTF-8''${encodeURIComponent('список идей.xlsx')}`);
    res.send(exportIdeas(ideas));
  });
  app.post('/api/import/excel', express.raw({ type: 'application/octet-stream', limit: '1mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw importError('Выберите файл .xlsx размером до 1 МБ.');
    const incoming = await readIdeas(req.body, validate);
    const imported = await change(next => {
      const result = { added: 0, updated: 0, unchanged: 0 };
      const candidates = [];
      for (const fields of incoming) {
        const matches = next.ideas.filter(idea => titleKey(idea.title) === titleKey(fields.title));
        if (matches.length > 1) throw importError(`В приложении несколько идей с названием «${fields.title}». Уточните названия перед загрузкой.`);
        const idea = matches[0];
        if (!idea) {
          const created = { id: randomUUID(), ...fields };
          next.ideas.push(created); result.added++;
          candidates.push({ id: created.id, title: created.title, description: created.description });
        } else if (Object.keys(fields).some(field => idea[field] !== fields[field])) {
          if (idea.title !== fields.title || idea.description !== fields.description) {
            delete idea.assessment; delete idea.analysis;
            candidates.push({ id: idea.id, title: fields.title, description: fields.description });
          }
          Object.assign(idea, fields); result.updated++;
        } else result.unchanged++;
      }
      return { result, candidates };
    });
    res.json(req.query.reviewCandidates === 'true' ? { ...imported.result, candidates: imported.candidates } : imported.result);
  });
  for (const method of ['post', 'put']) app[method](method === 'post' ? '/api/ideas' : '/api/ideas/:id', async (req, res) => {
    const body = req.body || {};
    const errors = validate(body);
    if (Object.keys(errors).length) return res.status(400).json({ message: 'Проверьте поля формы.', errors });
    const result = await change(next => {
      const list = next.ideas;
      const fields = { title: body.title.trim(), description: body.description.trim(), benefit: body.benefit, confidence: body.confidence, effort: body.effort };
      if (method === 'post') { const idea = { id: randomUUID(), ...fields }; enqueue(idea); list.push(idea); return idea; }
      const idea = list.find(item => item.id === req.params.id);
      if (!idea) return null;
      if (idea.title !== fields.title || idea.description !== fields.description) {
        delete idea.assessment;
        if (options.analyzeEdits !== false) enqueue(idea); else delete idea.analysis;
      }
      Object.assign(idea, fields);
      return idea;
    });
    if (!result) return res.status(404).json({ message: 'Идея уже удалена. Обновите список.' });
    res.status(method === 'post' ? 201 : 200).json(result);
    startWorker();
  });
  app.post('/api/ideas/:id/analyze', async (req, res) => {
    const result = await change(next => {
      const idea = next.ideas.find(item => item.id === req.params.id);
      if (!idea) return null;
      if (req.body && ('title' in req.body || 'description' in req.body) &&
          (req.body.title !== idea.title || req.body.description !== idea.description)) return { stale: true };
      if (!['pending', 'running'].includes(idea.analysis?.status) || !activeJobs.has(idea.analysis.jobId)) enqueue(idea);
      return idea.analysis;
    });
    if (!result) return res.status(404).json({ message: 'Идея не найдена.' });
    if (result.stale) return res.status(409).json({ message: 'Текст идеи изменился. Обновите список и подтвердите анализ заново.' });
    res.status(202).json(result); startWorker();
  });
  app.put('/api/ideas/:id/assessment', async (req, res) => {
    const body = req.body || {};
    if (!Number.isInteger(body.score) || body.score < 1 || body.score > 10 ||
        !['title', 'description', 'reasoning', 'conditions'].every(field => typeof body[field] === 'string') ||
        !body.reasoning.trim() || !body.conditions.trim()) {
      return res.status(400).json({ message: 'Нужны оценка от 1 до 10, объяснение, условия и исходный текст идеи.' });
    }
    const result = await change(next => {
      const idea = next.ideas.find(item => item.id === req.params.id);
      if (!idea) return 404;
      if (idea.title !== body.title || idea.description !== body.description) return 409;
      idea.assessment = {
        score: body.score, reasoning: body.reasoning.trim(), conditions: body.conditions.trim(),
        reviewedAt: new Date().toISOString(), source: 'Анализ в чате',
      };
      delete idea.analysis;
      return idea.assessment;
    });
    if (result === 404) return res.status(404).json({ message: 'Идея не найдена.' });
    if (result === 409) return res.status(409).json({ message: 'Текст идеи изменился. Нужен новый анализ.' });
    res.json(result);
  });
  app.delete('/api/ideas/:id', async (req, res) => {
    const found = await change(next => {
      const list = next.ideas;
      const index = list.findIndex(idea => idea.id === req.params.id);
      if (index < 0) return false;
      list.splice(index, 1);
      return true;
    });
    if (!found) return res.status(404).json({ message: 'Идея уже удалена. Обновите список.' });
    res.sendStatus(204);
  });
  app.use('/api', (req, res) => res.status(404).json({ message: 'Адрес не найден.' }));
  app.use(express.static(path.join(root, 'public')));
  app.use((error, req, res, next) => {
    if (error.importMessage) return res.status(400).json({ message: error.importMessage });
    console.error(error.message);
    res.status(error.status || 500).json({ message: error.status === 413 ? 'Слишком длинный текст. Сократите название или описание и попробуйте снова.' : error.status === 400 ? 'Не удалось прочитать запрос.' : 'Не удалось сохранить данные. Попробуйте ещё раз.' });
  });
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Optional local settings. On UNO use a server-only .env with a limited AI key.
  try { process.loadEnvFile(path.join(root, '.env')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const cloudruSettings = loadCloudruSettings();
  const app = await createApp(undefined, cloudruSettings.CLOUDRU_ENABLED === 'true'
    ? { reviewer: createCloudruReviewer(cloudruSettings), analyzeEdits: false, resumeAnalysis: false, analysisTimeout: 120000 } : {});
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  const server = app.listen(port, host, () => console.log(`Бэклог идей: http://${host}:${port}`));
  async function shutdown() { await app.locals.closeAI(); server.close(); }
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
}
