// Requires a local Edge/Chrome instance with --remote-debugging-port=9229.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
const tabs = await (await fetch('http://127.0.0.1:9229/json')).json();
const socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
let counter = 0;
const pending = new Map();
socket.addEventListener('message', event => {
  const data = JSON.parse(event.data);
  if (pending.has(data.id)) { pending.get(data.id)(data); pending.delete(data.id); }
});
async function send(method, params = {}) {
  const id = ++counter;
  const result = new Promise(resolve => pending.set(id, resolve));
  socket.send(JSON.stringify({ id, method, params }));
  const response = await result;
  if (response.error) throw new Error(JSON.stringify(response.error));
  return response.result;
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function until(expression) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${expression}`);
}
async function fill(title, benefit, confidence, effort) {
  await evaluate(`(() => { const values = ${JSON.stringify({ title, benefit, confidence, effort })}; for (const [key,value] of Object.entries(values)) document.getElementById(key).value = value; document.querySelector('#idea-form').requestSubmit(); })()`);
  await until("document.querySelector('#save').disabled === false");
}
const directory = await mkdtemp(path.join(tmpdir(), 'backlog-browser-'));
const app = await createApp(path.join(directory, 'db.json'), {reviewer: null});
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
try {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: base });
  await until("!!document.querySelector('#ideas') && document.querySelector('#ideas').getAttribute('aria-busy') === 'false'");
  await until("!!document.querySelector('.empty')");
  assert.equal(await evaluate("document.querySelector('#save').getBoundingClientRect().bottom < innerHeight"), true);
  await fill('', '', '', '');
  assert.match(await evaluate("document.querySelector('#title-error').textContent"), /название/);
  await fill('тест: Упростить поиск', 5, 80, 2);
  await until("document.querySelectorAll('.idea').length === 1");
  await fill('тест: Обновить подсказки', 3, 60, 1);
  await until("document.querySelectorAll('.idea').length === 2");
  await fill('тест: Добавить обзор', 4, 75, 4);
  await until("document.querySelectorAll('.idea').length === 3");
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.score strong'), e => e.textContent)"), ['2,00', '1,80', '0,75']);
  await evaluate(`(async () => {
    const idea = (await (await fetch('/api/ideas')).json())[2];
    const response = await fetch('/api/ideas/' + idea.id + '/assessment', {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({title:idea.title,description:idea.description,score:7,reasoning:'тест: предварительный анализ',conditions:'тест: уточнить условия'})});
    if (!response.ok) throw new Error('Assessment failed');
  })()`);
  await send('Page.reload');
  await until("document.querySelectorAll('.idea').length === 3");
  assert.equal(await evaluate("document.querySelector('.assessment h4').textContent"), 'Реализуемость: 7 / 10');
  await evaluate("document.querySelectorAll('.idea')[2].querySelector('.actions button').click()");
  await fill('тест: Добавить обзор', 4, 75, .5);
  await until("document.querySelector('.idea h3').textContent === 'тест: Добавить обзор'");
  const special = 'тест: <script>window.injected=true</script> "кавычки" & ' + 'ДлинноеНазвание'.repeat(80);
  await evaluate("document.querySelector('#description').value = 'описание'.repeat(1200)");
  await fill(special, 1, 0, 1);
  await until("document.querySelectorAll('.idea').length === 4");
  assert.equal(await evaluate('window.injected === undefined'), true);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.idea h3')).some(e => e.textContent === ${JSON.stringify(special)})`), true);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await evaluate('window.scrollTo(0, 0)');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.equal(await evaluate("document.querySelector('#save').getBoundingClientRect().bottom < innerHeight"), true);
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  await evaluate('window.confirm = () => true');
  for (let i = 4; i > 0; i--) {
    await evaluate("document.querySelector('.delete').click()");
    await until(`document.querySelectorAll('.idea').length === ${i - 1} && !document.querySelector('#save').disabled`);
  }
  await until("!!document.querySelector('.empty')");
  console.log('PASS: browser CRUD, validation, example display, reload, special characters/XSS, long text, desktop and mobile layouts (390/320×844). Test ideas removed.');
} finally {
  socket.close();
  await app.locals.closeAI();
  await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
