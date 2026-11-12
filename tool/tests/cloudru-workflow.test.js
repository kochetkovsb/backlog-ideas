import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { exportIdeas } from '../integrations/excel-export.js';

test('Cloud.ru: only new form ideas auto-run; imports require consent and snapshot; old queue stays paused', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'cloudru-workflow-'));
  const file = path.join(directory, 'db.json');
  const fields = { title: 'Прежняя идея', description: 'Старый текст', benefit: 3, confidence: 70, effort: 2 };
  const initial = JSON.stringify({ ideas: [{ id: 'old', ...fields, analysis: { jobId: 'previous-session', status: 'pending' } }] });
  await writeFile(file, initial);
  const calls = [];
  const app = await createApp(file, { resumeAnalysis: false, analyzeEdits: false, reviewer: async idea => {
    calls.push(idea);
    return { score: 8, reasoning: 'Реализуемо', conditions: 'Уточнить условия' };
  } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const json = (url, method, body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const list = async () => (await fetch(base + '/api/ideas')).json();
  const upload = async items => (await fetch(base + '/api/import/excel?reviewCandidates=true', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: exportIdeas(items),
  })).json();
  const waitForCalls = async number => {
    for (let i = 0; i < 100; i++) {
      const ideas = await list();
      if (calls.length === number && !ideas.some(idea => ['pending', 'running'].includes(idea.analysis?.status))) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`Unexpected calls: ${calls.length}, expected ${number}`);
  };
  try {
    assert.equal((await list())[0].analysis.status, 'blocked');
    assert.equal(await readFile(file, 'utf8'), initial);
    assert.equal(calls.length, 0);
    const created = await (await json('/api/ideas', 'POST', { ...fields, title: 'Из формы' })).json();
    await waitForCalls(1);
    assert.equal(calls[0].title, 'Из формы');
    await json(`/api/ideas/${created.id}`, 'PUT', { ...fields, title: 'Из формы', description: 'Редактура' });
    await waitForCalls(1);
    assert.equal((await list()).find(idea => idea.id === created.id).assessment, undefined);
    const numericOnly = { ...fields, benefit: 5 };
    let imported = await upload([numericOnly, { ...fields, title: 'Из Excel' }]);
    assert.equal(imported.candidates.length, 1);
    const snapshot = imported.candidates[0];
    await waitForCalls(1); // dismissing the dialog makes no API requests
    imported = await upload([numericOnly, { ...fields, title: 'Из Excel' }]);
    assert.equal(imported.candidates.length, 0);
    await json(`/api/ideas/${snapshot.id}`, 'PUT', { ...fields, title: 'Из Excel', description: 'Другой текст' });
    assert.equal((await json(`/api/ideas/${snapshot.id}/analyze`, 'POST', snapshot)).status, 409);
    await waitForCalls(1);
    assert.equal((await json(`/api/ideas/${snapshot.id}/analyze`, 'POST', { title: 'Из Excel', description: 'Другой текст' })).status, 202);
    await waitForCalls(2);
    assert.equal(calls[1].title, 'Из Excel');
    assert.equal((await list()).find(idea => idea.id === 'old').analysis.status, 'blocked');
    assert.equal((await json('/api/ideas/old/analyze', 'POST', { title: fields.title, description: fields.description })).status, 202);
    await waitForCalls(3);
  } finally {
    await app.locals.closeAI();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
