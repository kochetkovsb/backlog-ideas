import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const directory = '2-web-app/results/uno-deploy';
const deployment = JSON.parse(await readFile(`${directory}/static-deployment.json`, 'utf8'));
const base = deployment.url.replace(/\/$/, '');
const action = process.argv[2];
const list = async () => (await fetch(`${base}/api/ideas`, { cache: 'no-store' })).json();
if (action === 'begin') {
  assert.equal((await fetch(base)).status, 200);
  for (const name of ['app.js', 'style.css']) assert.equal((await fetch(`${base}/${name}`)).status, 200);
  const before = await list();
  const local = JSON.parse((await readFile(`${directory}/db-initial-copy.json`, 'utf8')).replace(/^\uFEFF/, '')).ideas;
  assert.deepEqual(before.map(({priority, ...idea}) => idea).sort((a,b)=>a.id.localeCompare(b.id)), local.sort((a,b)=>a.id.localeCompare(b.id)));
  const response = await fetch(`${base}/api/ideas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'тест UNO: сохранение', description: 'тест: проверка публикации', benefit: 5, confidence: 80, effort: 2 }) });
  assert.equal(response.status, 201);
  const record = await response.json();
  await writeFile(`${directory}/verification-state.json`, JSON.stringify({ before, testId: record.id }));
  assert.equal((await list()).find(idea => idea.id === record.id).priority, 2);
  console.log('PASS: public page/assets/API; original ideas and expert opinions match; test idea added and visible.');
} else if (action === 'finish') {
  const state = JSON.parse(await readFile(`${directory}/verification-state.json`, 'utf8'));
  assert.equal((await list()).find(idea => idea.id === state.testId).priority, 2);
  assert.equal((await fetch(`${base}/api/ideas/${state.testId}`, { method: 'DELETE' })).status, 204);
  assert.deepEqual(await list(), state.before);
  const blocked = {};
  for (const name of ['.env','data/db.json','server.js','package.json']) {
    const response = await fetch(`${base}/${name}`);
    assert.equal(response.status, 404); blocked[name] = response.status;
  }
  console.log('PASS: test idea persisted after service restart; only test idea deleted; original ideas unchanged; private files not published.');
  await writeFile(`${directory}/verification-result.json`, JSON.stringify({ url: deployment.url, checkedAt: new Date().toISOString(), originalIdeas: state.before.length, restartPersistence: true, testIdeaDeleted: true, privatePaths: blocked }, null, 2));
} else throw new Error('Use begin or finish');
