// Requires a local Edge/Chrome instance with --remote-debugging-port=9229.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { writeFile } from 'node:fs/promises';
import { exportIdeas } from '../integrations/excel-export.js';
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
const directory = await mkdtemp(path.join(tmpdir(), 'cloudru-browser-'));
let aiCalls = 0;
const app = await createApp(path.join(directory, 'db.json'), {
  resumeAnalysis: false, analyzeEdits: false,
  reviewer: async () => { aiCalls++; return { score: 8, reasoning: 'Тестовая оценка', conditions: 'Подставная модель' }; },
});
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
try {
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}` });
  await until("!!document.querySelector('.empty')");
  async function upload(title) {
    const filename = path.join(directory, 'ideas.xlsx');
    await writeFile(filename, exportIdeas([{ title, description: 'Только вымышленные данные', benefit: 3, confidence: 70, effort: 2 }]));
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#excel-file' });
    await send('DOM.setFileInputFiles', { nodeId, files: [filename] });
    await until("document.querySelector('#import-analysis-dialog').open");
  }
  await upload('Отказ');
  assert.equal(aiCalls, 0);
  assert.match(await evaluate("document.querySelector('#import-analysis-list').textContent"), /Отказ/);
  await evaluate("document.querySelector('#import-analysis-dialog button[value=no]').click()");
  await until("!document.querySelector('#import-file').disabled");
  assert.equal(aiCalls, 0);
  assert.match(await evaluate("document.querySelector('#status').textContent"), /не запущен/);
  await upload('Согласие');
  assert.equal(aiCalls, 0);
  await send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  await evaluate("document.querySelector('#import-analysis-dialog button[value=yes]').click()");
  await until("!document.querySelector('#import-file').disabled");
  assert.equal(aiCalls, 1);
  await evaluate("document.querySelector('#title').value='Из формы';document.querySelector('#description').value='Вымышленная идея';document.querySelector('#benefit').value='3';document.querySelector('#confidence').value='70';document.querySelector('#effort').value='2';document.querySelector('#idea-form').requestSubmit()");
  await until("!document.querySelector('#save').disabled && document.querySelectorAll('.idea').length === 3");
  assert.equal(aiCalls, 2);
  console.log('PASS: import consent and refusal, no AI before consent, automatic form analysis, mobile dialog; mock model and temporary database.');
} finally {
  await send('Emulation.clearDeviceMetricsOverride');
  socket.close(); await app.locals.closeAI(); await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
