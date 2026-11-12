// Repeatable check of the running app; changes only the record it creates.
import assert from 'node:assert/strict';
const base = 'http://localhost:3000';
async function list() { return (await fetch(`${base}/api/ideas`)).json(); }
const before = await list();
let id;
try {
  const response = await fetch(`${base}/api/ideas`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'тест: проверка сохранения', description: 'тест', benefit: 5, confidence: 80, effort: 2 }),
  });
  assert.equal(response.status, 201);
  id = (await response.json()).id;
  assert.equal((await list()).find(idea => idea.id === id).priority, 2);
  const update = await fetch(`${base}/api/ideas/${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'тест: проверка редактирования', description: '', benefit: 3, confidence: 60, effort: 1 }),
  });
  assert.equal(update.status, 200);
  assert.equal((await list()).find(idea => idea.id === id).priority.toFixed(2), '1.80');
} finally {
  if (id) assert.equal((await fetch(`${base}/api/ideas/${id}`, { method: 'DELETE' })).status, 204);
}
assert.deepEqual(await list(), before);
console.log(`PASS: live app CRUD; ${before.length} existing ideas unchanged; test record deleted.`);
