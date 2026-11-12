// Deterministic browser QA: a temporary database and fake model, no paid requests.
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createApp} from '../server.js';
const tabs=await (await fetch('http://127.0.0.1:9229/json')).json();
const socket=new WebSocket(tabs.find(tab=>tab.type==='page').webSocketDebuggerUrl);
await new Promise(resolve=>socket.addEventListener('open',resolve,{once:true}));
let sequence=0;const pending=new Map();
socket.addEventListener('message',event=>{const data=JSON.parse(event.data);if(pending.has(data.id)){pending.get(data.id)(data);pending.delete(data.id);}});
async function call(method,params={}){const id=++sequence;const result=new Promise(resolve=>pending.set(id,resolve));socket.send(JSON.stringify({id,method,params}));return(await result).result;}
async function evaluate(expression){const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;}
async function until(expression){const end=Date.now()+15000;while(Date.now()<end){if(await evaluate(expression))return;await new Promise(resolve=>setTimeout(resolve,100));}throw new Error(`Timed out: ${expression}`);}
const directory=await mkdtemp(path.join(tmpdir(),'backlog-ai-browser-'));
let calls=0;
const app=await createApp(path.join(directory,'db.json'),{reviewer:async()=>{
  const number=++calls;await new Promise(resolve=>setTimeout(resolve,2500));
  if(number===2)throw new Error('Test failure must not be echoed');
  return{score:7,reasoning:'тест: Обоснование ИИ',conditions:'тест: Проверить условия',model:'fake'};
}});
const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
try{
  await call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate',{url:`http://127.0.0.1:${server.address().port}`});
  await until("!!document.querySelector('.empty')");
  await evaluate(`(()=>{const values={title:'тест: автоанализ',description:'Описание',benefit:5,confidence:80,effort:2};for(const [key,value]of Object.entries(values))document.getElementById(key).value=value;document.querySelector('form').requestSubmit();})()`);
  await until("document.querySelectorAll('.idea').length===1 && !document.querySelector('#save').disabled");
  await evaluate("document.querySelector('.assessment summary').click();document.querySelector('#title').value='Несохранённый черновик';document.querySelector('#description').value='Не потерять';");
  await until("!!document.querySelector('.assessment h4')");
  assert.equal(await evaluate("document.querySelector('.assessment h4').textContent"),'Реализуемость: 7 / 10');
  assert.equal(await evaluate("document.querySelector('#title').value"),'Несохранённый черновик');
  assert.equal(await evaluate("document.querySelector('.assessment').open"),true);
  await evaluate("document.querySelector('[data-action=edit]').click();document.querySelector('#description').value='Изменённый смысл';document.querySelector('form').requestSubmit()");
  await until("!document.querySelector('#save').disabled");
  await evaluate("document.querySelector('[data-action=delete]').focus()");
  await until("document.querySelector('.assessment summary').textContent.includes('ошибка анализа')");
  assert.equal(await evaluate('document.activeElement.dataset.action'),'delete');
  assert.equal(await evaluate("document.querySelector('.idea h3').textContent"),'тест: автоанализ');
  await evaluate("document.querySelector('[data-action=analyze]').click()");
  await until("!!document.querySelector('.assessment h4')");
  assert.equal(calls,3);
  await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
  console.log('PASS: automatic result without reload, draft and disclosure preserved, edit reanalysis, failure preserves idea/focus, retry, mobile layout. Fake model only.');
}finally{socket.close();await app.locals.closeAI();await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});}
