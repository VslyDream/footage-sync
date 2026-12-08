"use strict";
// Usage statistics service (SPEC §20.7, payload: docs/STATS_PAYLOAD.md).
//
// API (the default export is a ready instance; createStats(deps) builds one for tests):
//   recordSync({mode:"auto"|"manual", files:{video,audio,other}, timelineClips, markers, ms})
//   recordScan({ms, timeouts})
//   recordFragmented("seen"|"original"|"skip", count=1)
//   recordProblem(kind, "error"|"warning", count=1)   kind from core/stats PROBLEM_KINDS, else "other"
//   recordSettings({links, timeline, auto})            last known settings, sent with the snapshot
//   flush()                 -> Promise; writes pending counters now (call after Sync)
//   maybeSend()             -> Promise<boolean>; sends at most once per UTC day if enabled and ENDPOINT set
//   summary()               -> Promise<[{label,value}]> for Settings (English)
//   nextPayloadText()       -> Promise<string>; formatted JSON of the next send ("What is sent")
//   isSendingEnabled()      -> boolean (default true; accurate once loaded)
//   setSendingEnabled(bool) -> Promise; saved immediately
//   load()                  -> Promise; optional, every call above loads lazily
//
// Every call is safe: nothing throws or rejects, record* are synchronous and cheap.
// Counters live in memory and reach disk after Sync (recordSync) at most once per
// FLUSH_INTERVAL_MS, or on flush(). Storage: plugin-data:/stats.json (atomic via .tmp).
// Only integers, booleans, versions and a random install id are ever stored or sent.

const Core=require("../core/stats");

// Receiver address, e.g. "https://stats.example.com". Empty: nothing is sent.
const ENDPOINT="https://footage-sync-stats.roliki2222222.workers.dev";
const FILE="stats.json";
const FLUSH_INTERVAL_MS=30*1000;
const SEND_TIMEOUT_MS=10*1000;

function uuid4(randomBytes) {
  const b=randomBytes(16);
  b[6]=(b[6]&0x0f)|0x40;b[8]=(b[8]&0x3f)|0x80;
  const h=Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
  return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20);
}
function defaultRandomBytes(n) {
  const out=new Uint8Array(n);
  if(globalThis.crypto?.getRandomValues)return globalThis.crypto.getRandomValues(out);
  for(let i=0;i<n;i++)out[i]=Math.floor(Math.random()*256);
  return out;
}

// plugin-data:/ storage through the UXP file system API. Atomic write: .tmp, then move over.
function uxpStorage(uxp) {
  const lfs=uxp.storage.localFileSystem,formats=uxp.storage.formats;
  const folder=()=>lfs.getEntryWithUrl("plugin-data:/");
  return {
    async read(name) {
      const dir=await folder();let entry;
      try{entry=await dir.getEntry(name);}catch(_){return null;}
      return entry.read({format:formats.utf8});
    },
    async write(name,text) {
      const dir=await folder(),temp=await dir.createFile(name+".tmp",{overwrite:true});
      await temp.write(text,{format:formats.utf8});
      await temp.moveTo(dir,{newName:name,overwrite:true});
    }
  };
}
function defaultDeps() {
  let uxp=null;try{uxp=require("uxp");}catch(_){}
  return {
    storage:uxp?uxpStorage(uxp):null,
    fetch:(...args)=>globalThis.fetch(...args),
    now:()=>Date.now(),
    randomBytes:defaultRandomBytes,
    setTimeout:(fn,ms)=>setTimeout(fn,ms),
    clearTimeout:id=>clearTimeout(id),
    premiereVersion:()=>uxp?.host?.version,
    platform:()=>{try{return require("os").platform();}catch(_){return "";}},
    pluginVersion:async()=>{
      if(uxp?.versions?.plugin)return uxp.versions.plugin;
      const text=await require("./io").readFile("plugin:/manifest.json",{encoding:"utf-8"});
      return JSON.parse(text).version;
    },
    endpoint:ENDPOINT,
    flushIntervalMs:FLUSH_INTERVAL_MS,
    sendTimeoutMs:SEND_TIMEOUT_MS
  };
}

function createStats(overrides={}) {
  const d={...defaultDeps(),...overrides};
  let state=Core.emptyState(),loaded=false,loading=null,dirty=false,lastFlush=-Infinity,timer=null,writing=Promise.resolve(),pending=[];
  const quiet=fn=>{try{return fn();}catch(_){return undefined;}};

  function load() {
    if(loaded)return Promise.resolve();
    if(loading)return loading;
    loading=(async()=>{
      let stored=null;
      try{const text=d.storage?await d.storage.read(FILE):null;if(text)stored=JSON.parse(text);}catch(_){stored=null;}
      state=Core.normalizeState(stored);
      if(!state.installId){state.installId=quiet(()=>uuid4(d.randomBytes))||uuid4(defaultRandomBytes);dirty=true;}
      for(const fn of pending)quiet(()=>fn(state));
      if(pending.length)dirty=true;
      pending=[];loaded=true;
    })().catch(()=>{loaded=true;});
    return loading;
  }
  // Applies an event now if loaded, otherwise right after loading.
  function apply(fn) {
    quiet(()=>{
      if(loaded){fn(state);dirty=true;}
      else{pending.push(fn);load();}
    });
  }
  function write() {
    if(!dirty||!d.storage)return writing;
    dirty=false;lastFlush=quiet(d.now)??0;
    const text=JSON.stringify(state);
    writing=writing.then(()=>d.storage.write(FILE,text)).catch(()=>{dirty=true;});
    return writing;
  }
  async function flush() {
    try{
      await load();
      if(timer!==null){quiet(()=>d.clearTimeout(timer));timer=null;}
      await write();
    }catch(_){}
  }
  // Throttled flush: now if the interval has passed, otherwise once at its end.
  function requestFlush() {
    quiet(()=>{
      if(timer!==null)return;
      const wait=lastFlush+d.flushIntervalMs-d.now();
      if(wait<=0&&loaded){write();return;}
      timer=d.setTimeout(()=>{timer=null;flush();},Math.max(0,Number.isFinite(wait)?wait:0));
    });
  }

  async function environment() {
    let plugin,premiere,os;
    try{plugin=await d.pluginVersion();}catch(_){}
    try{premiere=d.premiereVersion();}catch(_){}
    try{os=d.platform()==="darwin"?"mac":"win";}catch(_){os="win";}
    return {plugin,premiere,os};
  }
  async function payload() {
    await load();
    return Core.buildPayload(state,{installId:state.installId,now:quiet(d.now)??Date.now(),...await environment()});
  }
  async function maybeSend() {
    try{
      await load();
      const now=d.now(),endpoint=typeof d.endpoint==="string"?d.endpoint.trim():"";
      if(!Core.shouldSend(state,{endpoint,now}))return false;
      const body=await payload();
      if(!Core.validatePayload(body))return false;
      state.lastAttemptDay=Core.utcDay(now);dirty=true;await flush();
      const ok=await post(endpoint.replace(/\/+$/,"")+"/v1/stats",JSON.stringify(body));
      if(ok){state.lastSentDay=Core.utcDay(now);dirty=true;await flush();}
      return ok;
    }catch(_){return false;}
  }
  async function post(url,body) {
    let id=null,controller=null;
    try{
      controller=typeof AbortController==="function"?new AbortController():null;
      const timeout=new Promise(resolve=>{id=d.setTimeout(()=>{quiet(()=>controller?.abort());resolve(null);},d.sendTimeoutMs);});
      const request=Promise.resolve(d.fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body,...(controller?{signal:controller.signal}:{})})).catch(()=>null);
      const response=await Promise.race([request,timeout]);
      return Boolean(response&&(response.status===204||response.ok===true));
    }catch(_){return false;}
    finally{if(id!==null)quiet(()=>d.clearTimeout(id));}
  }

  return {
    load:()=>load().catch(()=>{}),
    recordSync(args){apply(s=>Core.recordSync(s,args));requestFlush();},
    recordScan(args){apply(s=>Core.recordScan(s,args));},
    recordFragmented(decision,count){apply(s=>Core.recordFragmented(s,decision,count));},
    recordProblem(kind,level,count){apply(s=>Core.recordProblem(s,kind,level,count));},
    recordSettings(settings){apply(s=>Core.recordSettings(s,settings));},
    flush,
    maybeSend,
    async summary(){try{await load();return Core.summary(state);}catch(_){return Core.summary(Core.emptyState());}},
    async nextPayloadText(){try{return Core.payloadText(await payload());}catch(_){return "";}},
    isSendingEnabled:()=>state.enabled!==false,
    async setSendingEnabled(value){try{await load();state.enabled=value===true;dirty=true;await flush();}catch(_){}}
  };
}

module.exports=createStats();
module.exports.createStats=createStats;
module.exports.ENDPOINT=ENDPOINT;
module.exports.FILE=FILE;
module.exports.uuid4=uuid4;
module.exports.uxpStorage=uxpStorage;
