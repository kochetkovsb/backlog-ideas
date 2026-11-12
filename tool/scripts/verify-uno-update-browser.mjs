// Requires a local Edge/Chrome instance with --remote-debugging-port=9229.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
const tab = await (await fetch('http://127.0.0.1:9229/json/new?about:blank', {method:'PUT'})).json();
const socket = new WebSocket(tab.webSocketDebuggerUrl);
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
const directory=await mkdtemp(path.join(tmpdir(),'uno-export-check-'));
try {
 await send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:directory});
 await send('Page.navigate',{url:'https://idea-backlog-2786.uno4.me/'});
 await until("document.querySelectorAll('.idea').length===3 && !!document.querySelector('#export-file')");
 assert.equal(await evaluate("document.querySelector('#import-file').textContent"),'Загрузить из файла');
 await evaluate("document.querySelector('#export-file').click()");
 await until("document.querySelector('#status').textContent.includes('передан браузеру') && !document.querySelector('#export-file').disabled");
 let filename;
 for(let n=0;n<100;n++) {
  filename=(await readdir(directory)).find(name=>name.endsWith('.xlsx'));
  if(filename) break;
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.ok(filename);
 const rows=await readSheet(await readFile(path.join(directory,filename)));
 assert.equal(rows.length,4);
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
 console.log('PASS: public website shows 3 ideas and both buttons, real Excel download has 3 rows, mobile layout fits. No production writes.');
} finally {
 await send('Browser.setDownloadBehavior',{behavior:'default'}); socket.close();
 assert.ok(path.resolve(directory).startsWith(path.resolve(tmpdir())+path.sep));
 await rm(directory,{recursive:true,force:true});
}
