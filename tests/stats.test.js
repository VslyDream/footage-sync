"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const Core=require("../plugin/core/stats");
const {createStats,uxpStorage,uuid4}=require("../plugin/host/stats");

const DAY=24*60*60*1000,T0=Date.UTC(2026,11,9,10,0,0);
function memoryStorage(initial) {
  const files=new Map(initial===undefined?[]:[["stats.json",initial]]),writes=[];
  return {files,writes,
    async read(name){return files.has(name)?files.get(name):null;},
    async write(name,text){writes.push(text);files.set(name,text);}};
}
function setup(options={}) {
  const clock={now:options.now??T0},storage=options.storage||memoryStorage(options.file),requests=[];
  const fetch=options.fetch||(async(url,init)=>{requests.push({url,init,body:JSON.parse(init.body)});return {status:204,ok:true};});
  const stats=createStats({storage,fetch,now:()=>clock.now,randomBytes:n=>Uint8Array.from({length:n},(_,i)=>i*17+3),
    premiereVersion:()=>"25.6.2",platform:()=>options.platform||"win32",pluginVersion:async()=>"0.3.0",
    endpoint:options.endpoint??"https://stats.example.test/",flushIntervalMs:options.flushIntervalMs??30000,sendTimeoutMs:options.sendTimeoutMs??50,
    setTimeout:(fn,ms)=>setTimeout(fn,ms),clearTimeout:id=>clearTimeout(id),...options.deps});
  return {stats,storage,clock,requests};
}
const stored=storage=>JSON.parse(storage.files.get("stats.json"));

test("uuid4 has version and variant bits",()=>{
  assert.match(uuid4(n=>new Uint8Array(n).fill(255)),Core.UUID_RE);
  assert.match(uuid4(n=>new Uint8Array(n)),Core.UUID_RE);
});

test("events accumulate across calls and survive a reload",async()=>{
  const x=setup();
  x.stats.recordSync({mode:"manual",files:{video:2,audio:1,other:0},timelineClips:2,markers:5,ms:1500});
  x.stats.recordSync({mode:"auto",files:{video:1},ms:500});
  x.stats.recordScan({ms:200,timeouts:1});x.stats.recordScan({ms:400});
  x.stats.recordFragmented("seen",3);x.stats.recordFragmented("original");x.stats.recordFragmented("skip",2);
  x.stats.recordProblem("conflict","warning");x.stats.recordProblem("conflict","warning");x.stats.recordProblem("media-error","error");
  x.stats.recordSettings({links:3,timeline:true,auto:false});
  await x.stats.flush();
  const again=setup({storage:x.storage}).stats,p=JSON.parse(await again.nextPayloadText());
  assert.deepEqual(p.counters,{syncManual:1,syncAuto:1,filesVideo:3,filesAudio:1,filesOther:0,timelineClips:2,markersAdded:5,fragmentedSeen:3,fragmentedImportOriginal:1,fragmentedSkipped:2,scanTimeouts:1,errors:{"media-error":1},warnings:{conflict:2}});
  assert.deepEqual(p.timing,{scanCount:2,scanMsTotal:600,syncCount:2,syncMsTotal:2000});
  assert.deepEqual(p.settings,{links:3,timeline:true,auto:false});
  assert.equal(p.installId,stored(x.storage).installId);
});

test("snapshot matches schema 1 exactly",async()=>{
  const x=setup({platform:"darwin"});x.stats.recordSync({mode:"manual",ms:10});
  const p=JSON.parse(await x.stats.nextPayloadText());
  assert.deepEqual(Object.keys(p),["schema","installId","day","plugin","premiere","os","settings","counters","timing"]);
  assert.deepEqual(Object.keys(p.settings),["links","timeline","auto"]);
  assert.deepEqual(Object.keys(p.counters),[...Core.COUNTER_KEYS,"errors","warnings"]);
  assert.deepEqual(Object.keys(p.timing),Core.TIMING_KEYS);
  assert.equal(p.schema,1);assert.match(p.installId,Core.UUID_RE);assert.equal(p.day,"2026-12-09");
  assert.equal(p.plugin,"0.3.0");assert.equal(p.premiere,"25.6.2");assert.equal(p.os,"mac");
  assert.ok(Core.validatePayload(p));
  assert.equal(await x.stats.nextPayloadText(),JSON.stringify(p,null,2));
});

test("validatePayload rejects extra fields, wrong types and unknown kinds",()=>{
  const ok=Core.buildPayload(Core.emptyState(),{installId:uuid4(n=>new Uint8Array(n)),now:T0,plugin:"0.3.0",premiere:"25.6.2",os:"win"});
  assert.ok(Core.validatePayload(ok));
  const bad=[p=>{p.extra=1;},p=>{p.counters.syncManual=-1;},p=>{p.counters.syncAuto=1.5;},p=>{p.settings.timeline="yes";},
    p=>{p.counters.errors["D:/secret"]=1;},p=>{p.counters.warnings.unlisted=1;},p=>{p.os="linux";},p=>{p.installId="abc";},p=>{p.timing.extra=0;},p=>{delete p.day;}];
  for(const change of bad){const p=structuredClone(ok);change(p);assert.equal(Core.validatePayload(p),false);}
});

test("unknown problem kinds and levels fold into fixed identifiers",async()=>{
  const x=setup();
  x.stats.recordProblem("Some error text","error");x.stats.recordProblem(42,"error");x.stats.recordProblem("toString","warning");
  x.stats.recordProblem("unavailable","weird-level");x.stats.recordProblem("__proto__","error");
  const p=JSON.parse(await x.stats.nextPayloadText());
  assert.deepEqual(p.counters.errors,{other:3});assert.deepEqual(p.counters.warnings,{other:1,unavailable:1});
  assert.ok(Core.validatePayload(p));
  for(const kind of Core.PROBLEM_KINDS)assert.match(kind,/^[a-z0-9-]{1,32}$/);
  assert.ok(Core.PROBLEM_KINDS.length<=32);
});

test("sends at most once per UTC day and to /v1/stats",async()=>{
  const x=setup();x.stats.recordSync({mode:"auto"});
  assert.equal(await x.stats.maybeSend(),true);
  assert.equal(x.requests.length,1);assert.equal(x.requests[0].url,"https://stats.example.test/v1/stats");
  assert.equal(x.requests[0].init.method,"POST");assert.equal(x.requests[0].init.headers["Content-Type"],"application/json");
  assert.equal(x.requests[0].body.counters.syncAuto,1);
  x.clock.now=T0+3*60*60*1000;assert.equal(await x.stats.maybeSend(),false);assert.equal(x.requests.length,1);
  const reloaded=setup({storage:x.storage});reloaded.clock.now=x.clock.now;
  assert.equal(await reloaded.stats.maybeSend(),false);assert.equal(reloaded.requests.length,0);
  x.clock.now=T0+DAY;assert.equal(await x.stats.maybeSend(),true);assert.equal(x.requests.length,2);
  assert.equal(x.requests[1].body.day,"2026-12-10");
});

test("switch off stops sending, is saved and defaults to on",async()=>{
  const x=setup();assert.equal(x.stats.isSendingEnabled(),true);
  await x.stats.setSendingEnabled(false);assert.equal(x.stats.isSendingEnabled(),false);
  assert.equal(await x.stats.maybeSend(),false);assert.equal(x.requests.length,0);
  const again=setup({storage:x.storage});await again.stats.load();assert.equal(again.stats.isSendingEnabled(),false);
  assert.equal((await again.stats.summary()).find(r=>r.label==="Sending").value,"Off");
  await again.stats.setSendingEnabled(true);assert.equal(await again.stats.maybeSend(),true);
});

test("empty address sends nothing while counters and summary still work",async()=>{
  let calls=0;const x=setup({endpoint:"",fetch:async()=>{calls++;return {status:204};}});
  x.stats.recordSync({mode:"manual",files:{video:4},ms:2000});x.stats.recordScan({ms:1000});
  assert.equal(await x.stats.maybeSend(),false);assert.equal(calls,0);
  const rows=await x.stats.summary(),value=label=>rows.find(r=>r.label===label).value;
  assert.equal(value("Syncs (manual)"),"1");assert.equal(value("Video files imported"),"4");
  assert.equal(value("Average sync time"),"2.0 s");assert.equal(value("Average scan time"),"1.0 s");
  assert.ok(rows.every(r=>typeof r.label==="string"&&typeof r.value==="string"));
  assert.equal(JSON.parse(await x.stats.nextPayloadText()).counters.filesVideo,4);
  await x.stats.flush();assert.equal(stored(x.storage).lastAttemptDay,null);
});

test("network failures, bad statuses and hangs are silent and retried the next day",async()=>{
  const failures=[async()=>{throw new Error("offline");},async()=>({status:500,ok:false}),()=>new Promise(()=>{}),()=>{throw new Error("sync throw");}];
  for(const fetch of failures){
    const x=setup({fetch,sendTimeoutMs:20});
    assert.equal(await x.stats.maybeSend(),false);
    assert.equal(stored(x.storage).lastAttemptDay,"2026-12-09");assert.equal(stored(x.storage).lastSentDay,null);
    assert.equal(await x.stats.maybeSend(),false);
  }
  let calls=0;const x=setup({fetch:async()=>{calls++;if(calls===1)throw new Error("offline");return {status:204};}});
  assert.equal(await x.stats.maybeSend(),false);x.clock.now=T0+DAY;assert.equal(await x.stats.maybeSend(),true);assert.equal(calls,2);
});

test("corrupt or foreign state file starts from zero without throwing",async()=>{
  for(const file of ["{not json","null","[]",JSON.stringify({version:2,counters:{syncManual:9}}),JSON.stringify({version:1,installId:"not-a-uuid",counters:{syncManual:"lots",errors:"x"},timing:null,settings:"x"})]){
    const x=setup({file});x.stats.recordSync({mode:"manual"});
    const p=JSON.parse(await x.stats.nextPayloadText());
    assert.equal(p.counters.syncManual,1);assert.match(p.installId,Core.UUID_RE);assert.ok(Core.validatePayload(p));
    await x.stats.flush();assert.equal(stored(x.storage).counters.syncManual,1);
  }
  const broken=setup({storage:{read:async()=>{throw new Error("disk");},write:async()=>{throw new Error("disk");}}});
  broken.stats.recordSync({mode:"manual"});await broken.stats.flush();
  assert.equal(JSON.parse(await broken.stats.nextPayloadText()).counters.syncManual,1);
  assert.equal(await broken.stats.maybeSend(),true);
});

test("no call throws even with hostile dependencies or arguments",async()=>{
  const boom=()=>{throw new Error("boom");};
  const {stats}=setup({deps:{now:boom,premiereVersion:boom,platform:boom,pluginVersion:boom,setTimeout:boom,clearTimeout:boom,randomBytes:boom},fetch:boom});
  stats.recordSync(null);stats.recordSync({files:null,mode:{}});stats.recordScan(undefined);stats.recordFragmented();stats.recordProblem();stats.recordSettings(null);
  await stats.flush();assert.equal(await stats.maybeSend(),false);
  assert.ok(Array.isArray(await stats.summary()));assert.equal(typeof await stats.nextPayloadText(),"string");
  await stats.setSendingEnabled("yes");assert.equal(stats.isSendingEnabled(),false);
});

test("writes are throttled: counters reach disk after Sync at most once per interval",async()=>{
  const x=setup({flushIntervalMs:60000});
  x.stats.recordScan({ms:5});await x.stats.load();await new Promise(r=>setTimeout(r,5));
  assert.equal(x.storage.writes.length,0,"scans alone do not write");
  x.stats.recordSync({mode:"manual"});await new Promise(r=>setTimeout(r,5));
  assert.equal(x.storage.writes.length,1);
  x.stats.recordSync({mode:"manual"});x.stats.recordSync({mode:"manual"});await new Promise(r=>setTimeout(r,5));
  assert.equal(x.storage.writes.length,1,"inside the interval the write is deferred");
  await x.stats.flush();assert.equal(x.storage.writes.length,2);assert.equal(stored(x.storage).counters.syncManual,3);
  await x.stats.flush();assert.equal(x.storage.writes.length,2,"nothing new, nothing written");
});

test("privacy: secret strings in arguments never reach the file, payload or summary",async()=>{
  const secrets=["D:\\Clients\\SecretProject\\A001.mp4","SecretSequence","/Users/vasya/secret.prproj","Error: cannot open SecretFile.mov","vasya-pc"];
  const x=setup();
  for(const s of secrets){
    x.stats.recordSync({mode:s,files:{video:s,audio:2,other:s,[s]:5},timelineClips:s,markers:1,ms:s,project:s,sequence:s,[s]:s});
    x.stats.recordScan({ms:s,timeouts:s,path:s});
    x.stats.recordFragmented(s,s);x.stats.recordFragmented("seen",1);
    x.stats.recordProblem(s,"error");x.stats.recordProblem("conflict",s,1);x.stats.recordProblem(s,s,s);
    x.stats.recordSettings({links:s,timeline:s,auto:true,project:s,[s]:1});
  }
  await x.stats.flush();await x.stats.maybeSend();
  const texts=[x.storage.files.get("stats.json"),...x.storage.writes,await x.stats.nextPayloadText(),JSON.stringify(await x.stats.summary()),...x.requests.map(r=>r.init.body)];
  for(const text of texts)for(const s of secrets){
    assert.equal(text.includes(s),false,"leaked "+s);
    for(const part of s.split(/[\\/ .:]+/).filter(p=>/secret|vasya|A001|Clients|Users/i.test(p)))assert.equal(text.includes(part),false,"leaked part "+part);
  }
  assert.ok(Core.validatePayload(x.requests[0].body));
  assert.deepEqual(Object.keys(stored(x.storage)).sort(),["counters","enabled","installId","lastAttemptDay","lastSentDay","settings","timing","version"]);
});

test("UXP storage adapter writes through a temp file and reads back",async()=>{
  const files=new Map(),calls=[];
  const entry=name=>({read:async({format})=>{calls.push(["read",name,format]);return files.get(name);},
    write:async(text,{format})=>{calls.push(["write",name,format]);files.set(name,text);},
    moveTo:async(dir,{newName,overwrite})=>{calls.push(["move",name,newName,overwrite]);files.set(newName,files.get(name));files.delete(name);}});
  const folder={getEntry:async name=>{if(!files.has(name))throw new Error("not found");return entry(name);},createFile:async(name,{overwrite})=>{assert.equal(overwrite,true);return entry(name);}};
  const urls=[],uxp={storage:{formats:{utf8:"utf8"},localFileSystem:{getEntryWithUrl:async url=>{urls.push(url);return folder;}}}};
  const s=uxpStorage(uxp);
  assert.equal(await s.read("stats.json"),null);
  await s.write("stats.json","{\"a\":1}");
  assert.equal(await s.read("stats.json"),"{\"a\":1}");assert.equal(files.has("stats.json.tmp"),false);
  assert.ok(urls.every(u=>u==="plugin-data:/"));
  assert.deepEqual(calls.filter(c=>c[0]!=="read"),[["write","stats.json.tmp","utf8"],["move","stats.json.tmp","stats.json",true]]);
});
