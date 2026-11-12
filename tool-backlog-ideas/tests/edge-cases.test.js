import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';

test('empty fields, wrong types, limits, special text, numeric boundaries and semantic limits', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'backlog-edge-'));
  const app = await createApp(path.join(directory, 'db.json'), {reviewer:null});
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const valid = { title: 'тест: идея', description: '', benefit: 5, confidence: 80, effort: 2 };
  async function post(body) {
    const response = await fetch(`${base}/api/ideas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  try {
    for (const field of ['title', 'benefit', 'confidence', 'effort']) {
      const missing = { ...valid }; delete missing[field];
      assert.equal((await post(missing)).status, 400);
      assert.equal((await post({ ...valid, [field]: '' })).status, 400);
    }
    for (const field of ['benefit', 'confidence', 'effort']) {
      for (const value of ['текст', true, {}, [], null, -1]) assert.equal((await post({ ...valid, [field]: value })).status, 400);
    }
    assert.equal((await post({ ...valid, benefit: 5.1 })).status, 400);
    assert.equal((await post({ ...valid, confidence: 100.1 })).status, 400);
    assert.equal((await post({ ...valid, effort: 0 })).status, 400);
    assert.equal((await post({ ...valid, confidence: 0, effort: .5 })).status, 201);
    assert.equal((await post({ ...valid, benefit: 1, confidence: 100, effort: .5 })).status, 201);
    const special = `тест: "кавычки" 'апостроф' <script>window.injected=true</script> & 😀`;
    const result = await post({ ...valid, title: special, description: 'я'.repeat(10000) });
    assert.equal(result.status, 201);
    assert.equal(result.body.title, special);
    assert.equal(result.body.description.length, 10000);
    const oversized = await post({ ...valid, description: 'я'.repeat(70000) });
    assert.equal(oversized.status, 413);
    assert.match(oversized.body.message, /Слишком длинный текст/);
    const malformed = await fetch(`${base}/api/ideas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
    assert.equal(malformed.status, 400);
    assert.equal((await fetch(`${base}/data/db.json`)).status, 404);
    // Document the intended limit: this calculator is not a semantic evaluator.
    for (const title of ['тест: Построить вечный двигатель без затрат энергии', 'тест: Одновременно полностью запретить и разрешить одну операцию']) {
      const semantic = await post({ ...valid, title });
      assert.equal(semantic.status, 201);
      assert.equal(semantic.body.title, title);
    }
    const list = await (await fetch(`${base}/api/ideas`)).json();
    assert.equal(list.length, 5);
    assert.equal(list.find(idea => idea.confidence === 0).priority, 0);
    assert.equal(list.find(idea => idea.title === special).description.length, 10000);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
