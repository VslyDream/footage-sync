"use strict";
const fs=require("./io"), P=require("../core/paths"), {parseMarkers,signature}=require("../core/markers");
const MEDIA=/\.(mp4|mov|m4v|mxf|avi|mkv|webm|mts|m2ts|wav|mp3|aac|m4a|aif|aiff|flac|ogg|png|jpg|jpeg|tif|tiff|psd|exr|bmp)$/i;
const yieldUI=()=>new Promise(r=>setTimeout(r,0));
// One time limit for every disk operation of the scanner. A native call cannot be
// cancelled: after the limit the scanner stops waiting for it, remembers the path
// as "not answering" and starts nothing new on that path until the old call settles
// or the pause passes (the pause doubles per consecutive timeout, up to maxPauseMs),
// so hung native calls cannot pile up. Tests shorten these values.
// maxScanTimeouts: after this many timeouts in a row one scan of a link stops asking the
// disk; the unread rest is "not observed" this time and is read again on the next scan.
const LIMITS={timeoutMs:10000,pauseMs:30000,maxPauseMs:600000,maxScanTimeouts:3};
const stuck=new Map(), stats={timeouts:0}, timeoutListeners=new Set();
function onScanTimeout(fn){timeoutListeners.add(fn);return ()=>timeoutListeners.delete(fn);}
function scanTimeouts(){return stats.timeouts;}
function resetScanLimits(){stuck.clear();stats.timeouts=0;}
function timeoutError(path,op,message,waited=false){const e=new Error(message);e.code="scan-timeout";e.path=P.clean(path);e.op=op;e.waited=waited;return e;}
function limited(path,op,run) {
  const key=P.key(path), previous=stuck.get(key), now=Date.now();
  if(previous&&now<previous.until)return Promise.reject(timeoutError(path,op,"The disk did not answer an earlier request for this path. It is retried after a pause."));
  return new Promise((resolve,reject)=>{
    let expired=false;
    const timer=setTimeout(()=>{
      expired=true;
      const strikes=(previous?.strikes||0)+1, entry={strikes,until:Date.now()+Math.min(LIMITS.maxPauseMs,LIMITS.pauseMs*2**(strikes-1))};
      stuck.set(key,entry);done.entry=entry;stats.timeouts++;
      for(const fn of timeoutListeners)try{fn({path:P.clean(path),op,count:stats.timeouts});}catch(_){/* A listener never breaks scanning. */}
      reject(timeoutError(path,op,"The disk did not answer within "+Math.round(LIMITS.timeoutMs/1000)+" s ("+op+").",true));
    },LIMITS.timeoutMs);
    const done={entry:null}, settle=()=>{clearTimeout(timer);if(done.entry&&stuck.get(key)===done.entry)stuck.delete(key);else if(!expired&&stuck.get(key)===previous)stuck.delete(key);};
    Promise.resolve().then(run).then(value=>{settle();if(!expired)resolve(value);},error=>{settle();if(!expired)reject(error);});
  });
}
const missing=e=>e?.code==="ENOENT"||/no such|not found|does not exist/i.test(e?.message||"");
function identity(stat) {
  // Never use filename/size as proof of identity. Unsupported/unsafe inode values disable matching.
  const ino=Number(stat.ino); if(!Number.isSafeInteger(ino)||ino<=0 || stat.dev===undefined) return null;
  return String(stat.dev)+":"+String(ino)+":"+String(Number(stat.birthtimeMs || new Date(stat.birthtime).getTime()) || 0);
}
async function readAt(fd,pos,length) {
  const data=new ArrayBuffer(length); const r=await fs.read(fd,data,0,length,pos);
  return new Uint8Array(r.buffer||data,0,r.bytesRead);
}
function boxHeader(bytes,offset,end) {
  if(bytes.length<8) throw new Error("Incomplete MP4 box header.");
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength); let length=v.getUint32(0), header=8;
  if(length===1) { if(bytes.length<16) throw new Error("Incomplete extended MP4 header."); length=v.getUint32(8)*4294967296+v.getUint32(12); header=16; }
  if(length===0) length=end-offset;
  if(!Number.isSafeInteger(length)||length<header||offset+length>end) throw new Error("Incomplete or invalid MP4 container.");
  return {length,header,type:String.fromCharCode(...bytes.slice(4,8))};
}
async function fragmented(path,size) {
  const fd=await fs.open(path,"r");
  try {
    let pos=0, count=0, moov=false;
    while(pos<size && count++<10000) {
      const box=boxHeader(await readAt(fd,pos,Math.min(16,size-pos)),pos,size);
      if(box.type==="moof") return true;
      if(box.type==="moov") {
        moov=true; let child=pos+box.header;
        while(child<pos+box.length && count++<10000) {
          const sub=boxHeader(await readAt(fd,child,Math.min(16,pos+box.length-child)),child,pos+box.length);
          if(sub.type==="mvex") return true; child+=sub.length;
        }
      }
      pos+=box.length;
    }
    if(count>=10000) throw new Error("MP4 box scan limit reached.");
    if(!moov) throw new Error("MP4 has no complete movie header yet.");
    return false;
  } finally { await fs.close(fd); }
}
const lstat=path=>limited(path,"read file info",()=>fs.lstat(path));
class Scanner {
  constructor() { this.cache=new Map(); }
  async validate(file) {
    const st=await lstat(file.path), mtime=Number(st.mtimeMs || new Date(st.mtime).getTime());
    if(!st.isFile() || Number(st.size)!==file.size || mtime!==file.mtime || (file.identity && identity(st)!==file.identity)) throw new Error("Source changed after analysis. Scan again.");
  }
  async txt(path) {
    let source={path:P.clean(path)};
    try {
      const st=await lstat(path), size=Number(st.size),mtime=Number(st.mtimeMs||new Date(st.mtime).getTime());
      source={path:P.clean(path),size,mtime,identity:identity(st)};
      if(!st.isFile()||st.isSymbolicLink?.())throw new Error("Marker source is not a regular TXT file.");
      if(size>1024*1024)throw new Error("Marker TXT exceeds the 1 MB read limit.");
      if(Date.now()-mtime<2000)return {...source,transient:true,error:"Marker TXT is still being written. Wait for the next scan."};
      const stamp=size+":"+mtime+":"+source.identity,key="txt:"+P.key(path);let cached=this.cache.get(key);
      if(!cached||cached.stamp!==stamp) {
        const parsed=parseMarkers(await limited(path,"read marker TXT",()=>fs.readFile(path,{encoding:"utf-8"})));
        cached={stamp,markers:parsed.markers,signature:signature(parsed.markers),empty:parsed.errors[0]?.code==="empty",error:parsed.errors.map(e=>(e.line?"Line "+e.line+": ":"")+e.message).join(" ")};
        await this.validate(source);this.cache.set(key,cached);
      }
      return {...source,...cached};
    }catch(e){return {...source,error:e.message,...(e.code==="scan-timeout"?{code:e.code,waited:Boolean(e.waited)}:{})};}
  }
  // Only the link root decides availability. A failing or hung file/subfolder becomes a
  // problem of that path (`problems`); the rest of the link is scanned as usual. A problem
  // with `unobserved` means its contents are unknown this time, so the planner must not
  // treat previously managed items under it as disappeared.
  async scan(link,projectPath,onProgress,ignored=[]) {
    const root=P.resolve(P.dirname(projectPath),link.folderPath), files=[], dirs=[], txts=[], problems=[], started=Date.now();
    const ancestors=new Map();let current=root,checked=0;
    const Ignore=require("../core/ignore");
    if(Ignore.matches(root,ignored))return {root,files,dirs,txts,problems,ignored:true,duration:0};
    const problem=(path,rel,e,unobserved=true)=>problems.some(p=>P.key(p.path)===P.key(path)&&p.message===(e?.message||String(e)))||problems.push({kind:e?.code==="scan-timeout"?"scan-timeout":"scan-error",path:P.clean(path),rel,message:e?.message||String(e),unobserved});
    let rootStat,rootEntries;
    try {
      rootStat=await lstat(root); if(!rootStat.isDirectory()) throw new Error("Source is not a folder.");
      rootEntries=await limited(root,"read folder",()=>fs.readdir(root));
    } catch(e) { return {root,files:[],dirs:[],txts:[],problems:[],error:e.message+" Path: "+current,errorKind:e.code==="scan-timeout"?"scan-timeout":"scan-error",duration:Date.now()-started}; }
    const same=(a,b)=>a.length>0&&a.length===b.length&&a.every((v,i)=>v===b[i]);
    // Consecutive real timeouts of this scan. Only delivered data (a folder listing, an MP4
    // header, a TXT) resets the run: file info often answers while reads hang. An instant
    // refusal of a paused path neither counts nor resets.
    const budget={run:0,stopped:false};
    const answered=()=>{budget.run=0;};
    const timedOut=e=>{if(e?.code==="scan-timeout"&&e.waited&&++budget.run>=LIMITS.maxScanTimeouts)budget.stopped=true;};
    const watch=async(run,data=true)=>{try{const value=await run();if(data)answered();return value;}catch(e){if(e?.code==="scan-timeout")timedOut(e);throw e;}};
    async function walk(scanner,path,rel,stat,depth,entries) {
      current=path;
      let id=identity(stat), dir={path,rel,identity:id};
      const names=entries.map(String).sort();
      if(id&&ancestors.has(id)) {
        const ancestor=ancestors.get(id);
        // Same identity as an ancestor. A real loop lists the very same entries; different
        // contents mean this volume reports unreliable identities (network/cloud drives):
        // keep scanning and stop trusting those identities.
        if(same(ancestor.names,names)) { problem(path,rel,new Error("Folder skipped: it leads back to a parent folder (folder loop).")); return; }
        ancestor.dir.identity=null; id=null; dir.identity=null;
      }
      if(budget.stopped)return;
      if(depth>=256) { problem(path,rel,new Error("Folder skipped: maximum safe nesting depth reached.")); return; }
      if(id)ancestors.set(id,{names,dir});
      onProgress?.({current:path,completed:files.length,total:null});
      dirs.push(dir);
      try {
        for(const name of entries) {
          if(budget.stopped)break;
          if(!name||name==="."||name===".."||/[\\/]/.test(name)) { problem(path,rel,new Error("Folder listing contains an invalid entry; its contents are not trusted this time.")); continue; }
          const child=P.join(path,name), childRel=P.join(rel,name);
          if(Ignore.matches(child,ignored))continue;
          current=child;
          onProgress?.({current:child,completed:files.length,total:null});
          let st;
          try { st=await watch(()=>lstat(child),false); } catch(e) { if(!missing(e)) problem(child,childRel,e); continue; }
          if(st.isSymbolicLink && st.isSymbolicLink()) continue;
          if(st.isDirectory()) {
            if(link.subfolders) {
              let list;
              try { list=await watch(()=>limited(child,"read folder",()=>fs.readdir(child))); } catch(e) { if(!missing(e)) problem(child,childRel,e); continue; }
              await walk(scanner,child,childRel,st,depth+1,list);
            }
          }
          else if(st.isFile() && /\.txt$/i.test(name)) { const txt=await scanner.txt(child); if(txt.code==="scan-timeout")timedOut(txt); else if(!txt.error||txt.markers)answered(); txts.push(txt); }
          else if(st.isFile() && MEDIA.test(name)) {
            const mtime=Number(st.mtimeMs || new Date(st.mtime).getTime()), size=Number(st.size), fileIdentity=identity(st), stamp=size+":"+mtime+":"+fileIdentity;
            let cached=scanner.cache.get(P.key(child));
            if(!cached || cached.stamp!==stamp) {
              cached={stamp,fragmented:false,issue:null,issueKind:null};
              if(Date.now()-mtime<2000) { cached.issue="Source is still being written. Wait for the next scan."; cached.transient=true; }
              else if(/\.mp4$/i.test(name)) { try { cached.fragmented=await watch(()=>limited(child,"read MP4 header",()=>fragmented(child,size))); } catch(e) { cached.issue=e.message; if(e.code==="scan-timeout")cached.issueKind="scan-timeout"; } }
              // A transient/growing file must be retried even if its size is unchanged.
              if(!cached.issue && fileIdentity) scanner.cache.set(P.key(child),cached);
            }
            files.push({path:child,rel:childRel,size,mtime,identity:fileIdentity,fragmented:cached.fragmented,issue:cached.issue,...(cached.issueKind?{issueKind:cached.issueKind}:{}),...(cached.transient?{transient:true}:{})});
          }
          if(++checked%25===0) await yieldUI();
        }
      } finally { if(id&&ancestors.get(id)?.dir===dir)ancestors.delete(id); }
    }
    try {
      await walk(this,root,"",rootStat,0,rootEntries);
      if(budget.stopped) {
        // One clear problem for the link instead of a row per slow path. The root is not
        // observed this time, so nothing already known is treated as removed or renamed.
        const slow=p=>p.kind==="scan-timeout";
        return {root,files:files.filter(f=>f.issueKind!=="scan-timeout"),dirs,txts:txts.filter(t=>t.code!=="scan-timeout"),
          problems:[...problems.filter(p=>!slow(p)),{kind:"scan-slow",path:P.clean(root),rel:"",message:"The disk answers too slowly: "+LIMITS.maxScanTimeouts+" requests in a row timed out. The rest of this folder is checked again on the next scan.",unobserved:true}],
          duration:Date.now()-started};
      }
      return {root,files,dirs,txts,problems,duration:Date.now()-started};
    } catch(e) {
      // Disk answers are handled per path above. Anything else is unexpected: an aborted
      // walk leaves unknown gaps, so never hand a partial snapshot to the planner.
      return {root,files:[],dirs:[],txts:[],problems:[],error:e.message+" Path: "+current,errorKind:"scan-error",duration:Date.now()-started};
    }
  }
}
module.exports={Scanner,identity,fragmented,boxHeader,MEDIA,LIMITS,limited,onScanTimeout,scanTimeouts,resetScanLimits};
