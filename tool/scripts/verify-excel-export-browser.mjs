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
const {readFile,readdir} = await import('node:fs/promises');
const {readSheet} = await import('read-excel-file/node');
const directory = await mkdtemp(path.join(tmpdir(), 'export-browser-'));
const app = await createApp(path.join(directory,'db.json'), {reviewer:null});
const server = app.listen(0,'127.0.0.1');
await new Promise(resolve => server.once('listening',resolve));
const base = `http://127.0.0.1:${server.address().port}`;
try {
 const idea = {title:'Проверка выгрузки',description:'Пример & <текст>',benefit:5,confidence:80,effort:2};
 await fetch(`${base}/api/ideas`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(idea)});
 await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:directory});
 await send('Page.navigate',{url:base});
 await until("document.querySelectorAll('.idea').length===1");
 await evaluate("document.querySelector('#title').value='Несохранённый текст';document.querySelector('#export-file').click()");
 await until("document.querySelector('#status').textContent.includes('передан браузеру') && !document.querySelector('#export-file').disabled");
 let downloaded;
 for(let n=0;n<100;n++) {
  downloaded=(await readdir(directory)).find(name=>name.endsWith('.xlsx'));
  if(downloaded) break;
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.ok(downloaded,'XLSX downloaded');
 const rows=await readSheet(await readFile(path.join(directory,downloaded)));
 assert.equal(rows.length,2); assert.deepEqual(rows[1],Object.values(idea));
 assert.equal(await evaluate("document.querySelector('#title').value"),'Несохранённый текст');
 await evaluate("window.originalFetch=window.fetch;window.fetch=async()=>new Response('',{status:500});document.querySelector('#export-file').click()");
 await until("document.querySelector('#status').textContent.includes('Не удалось выгрузить') && !document.querySelector('#export-file').disabled");
 await evaluate('window.fetch=window.originalFetch');
 for(const width of [390,320]) {
  await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'),true);
 }
 console.log('PASS: Excel download and contents, draft preserved, export error recovery, mobile layout (390/320). Temporary database only.');
} finally {
 await send('Browser.setDownloadBehavior',{behavior:'default'});
 socket.close();await app.locals.closeAI();await new Promise(resolve=>server.close(resolve));
 await rm(directory,{recursive:true,force:true});
}