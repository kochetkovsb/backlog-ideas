import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server.js';

test('CRUD, examples, exact sorting, validation, shared access and restart persistence', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'backlog-'));
  const file = path.join(directory, 'db.json');
  let server;
  let base;
  const browser = randomUUID();
  async function start() {
    const app = await createApp(file, {reviewer:null});
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  const stop = () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  async function request(method = 'GET', suffix = '', body, id = browser) {
    const response = await fetch(`${base}/api/ideas${suffix}`, { method, headers: { 'Content-Type': 'application/json', 'X-Backlog-Id': id }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: response.status === 204 ? null : await response.json() };
  }
  try {
    await start();
    assert.equal((await fetch(base)).status, 200);
    assert.deepEqual((await request()).data, []);
    const examples = [
      { title: 'Упростить поиск', description: 'Добавить фильтр по категории', benefit: 5, confidence: 80, effort: 2 },
      { title: 'Обновить подсказки', description: '', benefit: 3, confidence: 60, effort: 1 },
      { title: 'Добавить обзор', description: '', benefit: 4, confidence: 75, effort: 4 },
    ];
    const records = [];
    for (const example of examples) { const result = await request('POST', '', example); assert.equal(result.status, 201); records.push(result.data); }
    let list = (await request()).data;
    assert.deepEqual(list.map(item => item.title), examples.map(item => item.title));
    assert.deepEqual(list.map(item => item.priority), [2, 1.7999999999999998, .75]);
    for (const bad of [{ title: ' ' }, { benefit: '' }, { benefit: null }, { benefit: 0 }, { benefit: 6 }, { confidence: -1 }, { confidence: 101 }, { effort: 0 }, { effort: -1 }, { effort: 5e-324 }, { effort: '2' }]) {
      assert.equal((await request('POST', '', { ...examples[0], ...bad })).status, 400);
    }
    assert.equal((await request()).data.length, 3);
    assert.deepEqual((await request('GET', '', undefined, randomUUID())).data, list);
    assert.deepEqual(await (await fetch(`${base}/api/ideas`)).json(), list);
    await request('PUT', `/${records[2].id}`, { ...examples[2], effort: .5 });
    assert.equal((await request()).data[0].id, records[2].id);
    await request('PUT', `/${records[2].id}`, { ...examples[0], title: 'Равенство' });
    list = (await request()).data;
    assert.deepEqual(list.slice(0, 2).map(item => item.id), [records[0].id, records[2].id]);
    await request('PUT', `/${records[2].id}`, { ...examples[0], title: 'Точная сортировка', effort: 1.99999 });
    assert.equal((await request()).data[0].id, records[2].id);
    await Promise.all(Array.from({ length: 8 }, (_, i) => request('POST', '', { ...examples[0], title: `Параллельная ${i}` })));
    assert.equal((await request()).data.length, 11);
    const before = (await request()).data;
    await stop(); await start();
    assert.deepEqual((await request()).data, before);
    assert.equal((await request('DELETE', `/${records[0].id}`)).status, 204);
    assert.equal((await request()).data.length, 10);
    assert.equal((await request('DELETE', `/${records[0].id}`)).status, 404);
  } finally { if (server?.listening) await stop(); await rm(directory, { recursive: true, force: true }); }
});

test('migrates all browser lists without losing ideas and keeps a backup', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'backlog-migration-'));
  const file = path.join(directory, 'db.json');
  const first = { id: randomUUID(), title: 'Первая идея', description: '', benefit: 3, confidence: 50, effort: 2 };
  const second = { ...first, id: randomUUID(), title: 'Вторая идея' };
  const legacy = { lists: { [randomUUID()]: [], [randomUUID()]: [first], [randomUUID()]: [second] } };
  try {
    await writeFile(file, JSON.stringify(legacy));
    await createApp(file, {reviewer:null});
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { ideas: [first, second] });
    const backups = (await readdir(directory)).filter(name => name.includes('.backup-'));
    assert.equal(backups.length, 1);
    assert.deepEqual(JSON.parse(await readFile(path.join(directory, backups[0]), 'utf8')), legacy);
    await createApp(file, {reviewer:null});
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).ideas, [first, second]);
    assert.equal((await readdir(directory)).filter(name => name.includes('.backup-')).length, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

