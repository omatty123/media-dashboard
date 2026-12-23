const vm = require('node:vm'), fs = require('node:fs'), assert = require('node:assert/strict');
const code = fs.readFileSync(__dirname+'/../hopper-sync.js','utf8');
const store = new Map(), blank = () => ({hopper:[], watched:[], watching:[]});
let server = {...blank(),linkChecks:{ready:{test:true}}}, fail=false, calls=0;
const db={ref:()=>({transaction:async fn=>{
  calls++;
  await new Promise(resolve=>setImmediate(resolve));
  if (fail) throw Error('Offline');
  const next = fn(server);
  if (next) server = JSON.parse(JSON.stringify(next));
  return {committed:!!next,snapshot:{val:()=>server}};
}})};
function client() {
  const noop=()=>{};
  const ctx=vm.createContext({db,window:{addEventListener:noop},setTimeout,clearTimeout,queueMicrotask,
    SECTION_KEYS:Object.keys(blank()),data:blank(),undoStack:[],document:{getElementById:()=>({})},
    sessionStorage:{hopperTab:'tab'},localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    normalizeData:v=>JSON.parse(JSON.stringify({hopper:v.hopper,watched:v.watched,watching:v.watching})),
    render:noop,showToast:noop,updateUndoButtons:noop,setStatus:noop});
  vm.runInContext(code,ctx);
  return ctx;
}
const add=(c,name)=>{c.pushUndo(name);c.data.hopper.unshift({name});c.saveToFirebase()};
const settle=async()=>{for(let n=0;n<4;n++)await new Promise(resolve=>setImmediate(resolve))};
(async()=>{
  let c=client();
  assert.equal(c.readyToChange(),false);c.saveToFirebase();assert.equal(calls,0);
  c.receiveLists(server);add(c,'A');await settle();
  server.hopper.push({name:'B'});c.receiveLists(server);c.undoLastAction();await settle();
  assert.deepEqual(server.hopper,[{name:'B'}]);
  assert.equal(server.linkChecks.ready.test,true);
  add(c,'C');add(c,'D');await settle();
  assert.deepEqual(server.hopper.map(i=>i.name),['D','C','B']);
  const orig=c.data.hopper[2];
  c.pushUndo('move',orig);c.data.hopper.unshift(c.data.hopper.pop());c.saveToFirebase();await settle();
  server.hopper.unshift({name:'other'});c.receiveLists(server);c.undoLastAction();await settle();
  assert.deepEqual(server.hopper.map(i=>i.name),['other','D','C','B']);
  fail=true;add(c,'E');await settle();
  assert(store.has('hopper.draft.tab'));fail=false;
  c=client();c.receiveLists(server);assert.equal(c.data.hopper[0].name,'E');
  await c.flushDraft();assert.equal(server.hopper[0].name,'E');
  assert(!store.has('hopper.draft.tab'));
  server.hopper.unshift({name:'newer'});add(c,'stale');await settle();
  assert.equal(server.hopper[0].name,'newer');assert(store.has('hopper.draft.tab'));
  console.log('Passed startup guard, Undo across devices, report preservation, queued edits, reorder, draft recovery, retry and conflict protection');
})().catch(e=>{console.error(e);process.exitCode=1});
