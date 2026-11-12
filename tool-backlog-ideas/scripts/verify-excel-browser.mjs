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
const directory = await mkdtemp(path.join(tmpdir(), 'excel-browser-'));
const app = await createApp(path.join(directory, 'db.json'), {reviewer:null});
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
try {
  await send('Page.navigate', {url:`http://127.0.0.1:${server.address().port}`});
  await until("!!document.querySelector('.empty')");
  assert.equal(await evaluate("document.querySelector('#import-file').textContent"), 'Загрузить из файла');
  const file = path.join(process.env.USERPROFILE, 'Desktop', 'список идей — шаблон.xlsx');
  const {root} = await send('DOM.getDocument');
  const {nodeId} = await send('DOM.querySelector', {nodeId:root.nodeId,selector:'#excel-file'});
  await send('DOM.setFileInputFiles', {nodeId,files:[file]});
  await until("document.querySelectorAll('.idea').length === 3 && !document.querySelector('#import-file').disabled");
  assert.match(await evaluate("document.querySelector('#status').textContent"), /Добавлено: 3/);
  await send('DOM.setFileInputFiles', {nodeId,files:[file]});
  await until("document.querySelector('#status').textContent.includes('Без изменений: 3')");
  assert.equal(await evaluate("document.querySelectorAll('.idea').length"), 3);
  await send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'),true);
  console.log('PASS: actual workbook upload, cards, counts, repeat without duplicates, mobile layout; temporary database only.');
} finally {
 socket.close(); await app.locals.closeAI(); await new Promise(resolve => server.close(resolve));
 await rm(directory,{recursive:true,force:true});
}