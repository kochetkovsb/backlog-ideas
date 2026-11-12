import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile, readFile, mkdir} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createApp} from '../server.js';
import {createReviewer} from '../ai-review.js';

const fields = {title:'тест: новый проект',description:'Описание',benefit:5,confidence:80,effort:2};
const review = {score:7,reasoning:'Реалистично при указанных условиях.',conditions:'Начать с пилота.',model:'test-model'};
async function fixture(t, options = {}, initial) {
  const directory = await mkdtemp(path.join(tmpdir(),'backlog-auto-'));
  const file = path.join(directory,'db.json');
  if(initial) await writeFile(file,JSON.stringify(initial));
  const app = await createApp(file, options);
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/ideas`;
  t.after(async()=>{await app.locals.closeAI();await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});});
  async function request(method='GET',suffix='',body){
    const response = await fetch(base+suffix,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,body:response.status===204?null:await response.json()};
  }
  async function wait(predicate){
    for(let i=0;i<200;i++){const list=(await request()).body;if(predicate(list)) return list;await new Promise(resolve=>setTimeout(resolve,10));}
    throw new Error('Analysis did not reach expected state');
  }
  return {request,wait,file,app};
}

test('new idea analyzed automatically; score edits preserve result and old reviews are not reanalyzed',async t=>{
  let calls=0;
  const existing={id:'existing',...fields,assessment:{...review,source:'Анализ в чате',reviewedAt:'2026-11-07T00:00:00Z'}};
  const f=await fixture(t,{reviewer:async()=>{calls++;return review;}},{ideas:[existing]});
  assert.equal(calls,0);
  const saved=await f.request('POST','',fields);
  assert.equal(saved.status,201);
  const list=await f.wait(items=>items.some(item=>item.id===saved.body.id&&item.analysis?.status==='done'));
  const result=list.find(item=>item.id===saved.body.id);
  assert.equal(result.assessment.score,7); assert.equal(result.priority,2); assert.equal(calls,1);
  await f.request('PUT',`/${result.id}`,{...fields,benefit:4});
  assert.equal(calls,1);
  assert.deepEqual((await f.request()).body.find(item=>item.id==='existing'),{...existing,priority:2});
});

test('pending requests do not block CRUD; edited/deleted ideas reject old results',async t=>{
  const releases=[];
  const f=await fixture(t,{reviewer:()=>new Promise(resolve=>releases.push(resolve)),analysisTimeout:1000});
  const first=(await f.request('POST','',fields)).body;
  await f.wait(items=>items[0]?.analysis?.status==='running');
  const originalJob=(await f.request()).body[0].analysis.jobId;
  await f.request('PUT',`/${first.id}`,{...fields,title:'тест: изменено'});
  await f.request('PUT',`/${first.id}`,fields); // A → B → A still rejects the old job.
  const second=(await f.request('POST','',{...fields,title:'тест: вторая'})).body;
  assert.notEqual((await f.request()).body.find(item=>item.id===first.id).analysis.jobId,originalJob);
  releases[0]({...review,score:1});
  await f.wait(items=>items.find(item=>item.id===first.id)?.analysis?.status==='running');
  assert.equal((await f.request()).body.find(item=>item.id===first.id).assessment,undefined);
  await f.request('DELETE',`/${first.id}`);
  releases[1](review);
  await f.wait(items=>items.find(item=>item.id===second.id)?.analysis?.status==='running');
  releases[2](review);
  const final=await f.wait(items=>items[0]?.analysis?.status==='done');
  assert.equal(final.length,1); assert.equal(final[0].id,second.id);
});

test('manual result wins over automatic response already in flight',async t=>{
  let release;
  const f=await fixture(t,{reviewer:()=>new Promise(resolve=>{release=resolve;}),analysisTimeout:1000});
  const saved=(await f.request('POST','',fields)).body;
  await f.wait(items=>items[0]?.analysis?.status==='running');
  assert.equal((await f.request('PUT',`/${saved.id}/assessment`,{...fields,...review,score:9})).status,200);
  release(review);
  await new Promise(resolve=>setTimeout(resolve,30));
  const current=(await f.request()).body[0];
  assert.equal(current.assessment.score,9);assert.equal(current.analysis,undefined);
});

test('model failure and timeout preserve ideas; retry possible and duplicate retry is idempotent',async t=>{
  let calls=0;
  const f=await fixture(t,{analysisTimeout:30,reviewer:async()=>{calls++;if(calls===1) return new Promise(()=>{});return review;}});
  const saved=(await f.request('POST','',fields)).body;
  const failed=(await f.wait(items=>items[0]?.analysis?.status==='error'))[0];
  assert.equal(failed.title,fields.title);assert.match(failed.analysis.message,/вовремя/);
  await f.request('POST',`/${saved.id}/analyze`);
  await f.wait(items=>items[0]?.analysis?.status==='done');
  assert.equal(calls,2);
});

test('missing configuration and daily cap never prevent saving',async t=>{
  const disabled=await fixture(t,{reviewer:null});
  const saved=(await disabled.request('POST','',fields)).body;
  assert.equal(saved.analysis.status,'blocked');
  let calls=0;
  const capped=await fixture(t,{reviewer:async()=>{calls++;return review;},dailyLimit:1});
  await capped.request('POST','',fields);
  await capped.wait(items=>items[0]?.analysis?.status==='done');
  await capped.request('POST','',{...fields,title:'тест: ещё одна'});
  const list=await capped.wait(items=>items.some(item=>item.analysis?.status==='error'));
  assert.equal(list.length,2);assert.equal(calls,1);
});

test('restart resumes only unfinished jobs; persists assessment and usage',async t=>{
  const pending={id:'unfinished',...fields,analysis:{jobId:'old',status:'running'}};
  const f=await fixture(t,{reviewer:async()=>review},{ideas:[pending]});
  await f.wait(items=>items[0]?.analysis?.status==='done');
  const disk=JSON.parse(await readFile(f.file,'utf8'));
  assert.equal(disk.ideas[0].assessment.score,7);assert.equal(disk.aiUsage.count,1);
});

test('temporary disk failure retries the same successful result without another model call',async t=>{
  let release; let calls=0;
  const f=await fixture(t,{commitRetryDelay:20,reviewer:()=>{calls++;return new Promise(resolve=>{release=resolve;});}});
  await f.request('POST','',fields);
  await f.wait(items=>items[0]?.analysis?.status==='running');
  await mkdir(`${f.file}.tmp`);
  release(review);
  await new Promise(resolve=>setTimeout(resolve,60));
  assert.equal((await f.request()).body[0].analysis.status,'running');
  await rm(`${f.file}.tmp`,{recursive:true});
  const list=await f.wait(items=>items[0]?.analysis?.status==='done');
  assert.equal(list[0].assessment.score,7);assert.equal(calls,1);
});

test('provider uses only title/description; validates malformed results and redacts upstream errors',async()=>{
  let body;
  const provider=createReviewer({AI_API_KEY:'test-secret',AI_MODEL:'test',AI_BASE_URL:'https://example.test/v1'},async(url,options)=>{
    body=JSON.parse(options.body);assert.equal(url,'https://example.test/v1/chat/completions');
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(review)}}]}));
  });
  assert.equal((await provider(fields)).score,7);
  assert.deepEqual(JSON.parse(body.messages[1].content),{title:fields.title,description:fields.description});
  assert.equal(body.max_tokens,1400);
  for(const content of ['not JSON',JSON.stringify({...review,score:11})]){
    const invalid=createReviewer({AI_API_KEY:'secret',AI_MODEL:'test'},async()=>new Response(JSON.stringify({choices:[{message:{content}}]})));
    await assert.rejects(()=>invalid(fields),/Модель вернула/);
  }
  const failed=createReviewer({AI_API_KEY:'secret',AI_MODEL:'test'},async()=>new Response('secret upstream details',{status:402}));
  await assert.rejects(()=>failed(fields),/Недостаточно средств/);
  assert.equal(createReviewer({}),null);
});
