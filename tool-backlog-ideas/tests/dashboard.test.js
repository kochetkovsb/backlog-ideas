import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { evaluateIdeas } from '../public/dashboard-model.js';
import { createApp } from '../server.js';
const idea = (fields = {}) => ({ id: 'a', title: 'Идея', description: '', benefit: 5, confidence: 70, effort: 1, assessment: { score: 1 }, ...fields });
test('formula and categories match approved examples', () => {
  const rows = evaluateIdeas([idea(), idea({ id: 'b', confidence: 100, effort: 3, assessment: { score: 5 } }), idea({ id: 'c', benefit: 3, confidence: 20, effort: 2, assessment: { score: 7 } })]);
  assert.deepEqual(rows.map(r => Math.round(r.score * 100) / 100), [59.52, 51.71, 43]);
  assert.deepEqual(rows.map(r => r.category), ['good', 'good', 'bad']);
});
test('missing values, zero priority and invalid values', () => {
  assert.deepEqual(evaluateIdeas([]), []); assert.throws(() => evaluateIdeas({}));
  assert.equal(evaluateIdeas([idea({ assessment: null })])[0].category, 'unknown');
  for (const effort of [0, -1, null, '2']) assert.equal(evaluateIdeas([idea({ effort })])[0].score, null);
  const zero = evaluateIdeas([idea({ confidence: 0, assessment: { score: 6 } })])[0];
  assert.equal(zero.score, 46); assert.equal(zero.category, 'bad'); assert.equal(zero.components.priority, 0);
  assert.equal(evaluateIdeas([null])[0].category, 'unknown');
  assert.equal(evaluateIdeas([idea({ effort: Number.MIN_VALUE })])[0].category, 'unknown');
  const atThreshold = evaluateIdeas([idea({ id: 'threshold', confidence: 50, effort: 2.5, assessment: { score: 5 } }), idea({ confidence: 100, effort: 1.25 })]).find(r => r.idea.id === 'threshold');
  assert.equal(atThreshold.score, 50); assert.equal(atThreshold.category, 'good');
  assert.equal(evaluateIdeas([idea({ assessment: { score: 4 }, confidence: 100 })])[0].category, 'bad');
});
test('dashboard served, main link present, GET leaves database unchanged', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'backlog-dashboard-'));
  const file = path.join(dir, 'db.json');
  const source = JSON.stringify({ ideas: [idea({ assessment: undefined })] });
  await writeFile(file, source);
  const app = await createApp(file, { reviewer: null, resumeAnalysis: false });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.match(await (await fetch(base)).text(), /href="\/dashboard.html"/);
    for (const name of ['dashboard.html', 'dashboard.css', 'dashboard.js', 'dashboard-model.js']) assert.equal((await fetch(`${base}/${name}`)).status, 200, name);
    assert.equal(evaluateIdeas(await (await fetch(`${base}/api/ideas`)).json()).length, 1);
    assert.equal(await readFile(file, 'utf8'), source);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
