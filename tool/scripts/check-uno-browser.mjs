import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const deployment = JSON.parse(await readFile('2-web-app/results/uno-deploy/static-deployment.json', 'utf8'));
const state = JSON.parse(await readFile('2-web-app/results/uno-deploy/verification-state.json', 'utf8'));
const tabs = await (await fetch('http://127.0.0.1:9231/json')).json();
const socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
await new Promise(resolve => socket.addEventListener('open', resolve, {once:true}));
let id = 0; const pending = new Map();
socket.addEventListener('message', event => { const data=JSON.parse(event.data); if(pending.has(data.id)){pending.get(data.id)(data);pending.delete(data.id);} });
async function call(method,params={}){const requestId=++id;const result=new Promise(resolve=>pending.set(requestId,resolve));socket.send(JSON.stringify({id:requestId,method,params}));return (await result).result;}
async function evaluate(expression){return (await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result.value;}
try {
  await call('Page.navigate',{url:deployment.url});
  const deadline=Date.now()+20000;
  while(Date.now()<deadline){if(await evaluate(`document.querySelectorAll('.idea').length === ${state.before.length+1}`)) break;await new Promise(resolve=>setTimeout(resolve,200));}
  assert.equal(await evaluate(`document.querySelectorAll('.idea').length === ${state.before.length+1}`),true);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.idea h3')).some(e=>e.textContent==='тест UNO: сохранение')`),true);
  assert.equal(await evaluate("document.querySelectorAll('.assessment h4').length"),2);
  const reviewExists = await evaluate("Array.from(document.querySelectorAll('.assessment')).find(e=>e.querySelector('h4')) !== undefined");
  assert.equal(reviewExists,true);
  await evaluate("Array.from(document.querySelectorAll('.assessment')).find(e=>e.querySelector('h4')).querySelector('summary').click()");
  assert.equal(await evaluate("Array.from(document.querySelectorAll('.assessment')).find(e=>e.querySelector('h4')).open"),true);
  console.log('PASS: public website in independent Edge profile; 3 ideas including test, 2 AI opinions, disclosure opens.');
} finally {socket.close();}
