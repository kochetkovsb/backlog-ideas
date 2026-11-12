import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';

test('manual assessment validation, persistence, stale result protection and invalidation', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'backlog-assessment-'));
  const file = path.join(directory, 'db.json');
  let server;
  let base;
  async function start() {
    server = (await createApp(file, {reviewer:null})).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}/api/ideas`;
  }
  const stop = () => new Promise(resolve => server.close(resolve));
  async function put(suffix, body) {
    return fetch(base + suffix, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }
  const fields = { title: 'тест: идея', description: '', benefit: 3, confidence: 60, effort: 1 };
  try {
    await start();
    const idea = await (await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) })).json();
    const analysis = { ...fields, score: 6, reasoning: 'Предварительная оценка', conditions: 'Проверить допущения' };
    const suffix = `/${idea.id}/assessment`;
    for (const score of [0, 11, 1.5, '5', null]) assert.equal((await put(suffix, { ...analysis, score })).status, 400);
    assert.equal((await put(suffix, { ...analysis, reasoning: '' })).status, 400);
    assert.equal((await put(suffix, { ...analysis, title: 'Старый текст' })).status, 409);
    assert.equal((await put(suffix, analysis)).status, 200);
    const saved = (await (await fetch(base)).json())[0];
    assert.equal(saved.assessment.score, 6);
    assert.equal(saved.priority.toFixed(2), '1.80');
    await stop(); await start();
    assert.deepEqual((await (await fetch(base)).json())[0], saved);
    await put(`/${idea.id}`, { ...fields, benefit: 5 });
    assert.equal((await (await fetch(base)).json())[0].assessment.score, 6);
    await put(`/${idea.id}`, { ...fields, description: 'Новый смысл' });
    assert.equal((await (await fetch(base)).json())[0].assessment, undefined);
    assert.equal((await put(suffix, analysis)).status, 409);
    assert.equal((await put('/missing/assessment', analysis)).status, 404);
  } finally { if (server?.listening) await stop(); await rm(directory, { recursive: true, force: true }); }
});
