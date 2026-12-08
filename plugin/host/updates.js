"use strict";
// Update check I/O (SPEC §20.5). No UI here; Settings and Main Panel call this API.
// Nothing ever throws to the caller; network/parse/storage errors are silent.
//   await check({force})   -> {current,latest,available,bannerPending,badge,releaseUrl,checkedAt,error}
//                             hits GitHub at most once a day unless force (Settings opened);
//                             without a due check it returns the remembered state.
//   await markBannerShown() -> same state; the banner is not offered again for this latest version,
//                             only the badge stays while the update is available.
//   await agentPrompt()     -> English task text for an AI agent (with install folder when known).
//   await installPath()     -> native path of the installed plugin folder, or null.
//   await copy(text)        -> {ok,reason}
//   await openUrl(url)      -> {ok,reason}   https only; release page by default
//   await openFolder(path)  -> {ok,reason}   installed plugin folder by default
// The user may decline the system consent dialog of openUrl/openFolder; that comes back as ok:false.
// create(deps) builds an instance with injected uxp/os/fetch/navigator/io/now for tests.
const U=require("../core/updates");
const STATE="plugin-data:/updates.json";
const TIMEOUT_MS=10000;
const reasonOf=e=>String(e&&e.message||e||"Unknown error");

function create(deps={}) {
  const uxp=deps.uxp,io=deps.io,os=deps.os,now=deps.now||(()=>Date.now());
  const fetchImpl=deps.fetch,nav=deps.navigator;
  const timers={set:deps.setTimeout||setTimeout,clear:deps.clearTimeout||clearTimeout};
  const timeoutMs=deps.timeoutMs||TIMEOUT_MS;
  let inflight=null,cachedPath;

  async function readState() {
    try{return U.normalizeState(JSON.parse(await io.readFile(STATE,{encoding:"utf-8"})));}
    catch(_){return U.normalizeState(null);} // missing, unreadable or new plugin-data folder
  }
  async function writeState(value) {
    try{
      await io.writeFile(STATE+".tmp",JSON.stringify(value,null,2),{encoding:"utf-8"});
      await io.rename(STATE+".tmp",STATE);
    }catch(_){}
  }
  async function currentVersion() {
    if(deps.currentVersion)return deps.currentVersion;
    try{const v=uxp?.versions?.plugin;if(U.parseVersion(v))return v;}catch(_){}
    try{return JSON.parse(await io.readFile("plugin:/manifest.json",{encoding:"utf-8"})).version||null;}catch(_){return null;}
  }
  async function installPath() {
    if(cachedPath!==undefined)return cachedPath;
    let path=null;
    try{
      const fsys=uxp?.storage?.localFileSystem;
      const entry=fsys?.getEntryWithUrl?await fsys.getEntryWithUrl("plugin:/"):await fsys?.getPluginFolder?.();
      path=typeof entry?.nativePath==="string"&&entry.nativePath.trim()?entry.nativePath.trim():null;
    }catch(_){path=null;}
    return cachedPath=path;
  }
  async function request() {
    if(typeof fetchImpl!=="function")return {error:"fetch unavailable"};
    const controller=typeof AbortController==="function"?new AbortController():null;
    let timer;
    const timeout=new Promise(resolve=>{timer=timers.set(()=>{try{controller?.abort();}catch(_){}resolve({error:"timeout"});},timeoutMs);});
    const work=(async()=>{
      // UXP does not document a User-Agent override, so no custom headers are relied on.
      const response=await fetchImpl(U.RELEASES_API+"?per_page=30",controller?{signal:controller.signal}:undefined);
      if(!response||!response.ok)return {error:"http "+(response&&response.status)}; // 403/429 = rate limit: retry tomorrow
      const body=typeof response.text==="function"?JSON.parse(await response.text()):await response.json();
      const found=U.pickLatest(body);
      return found?{found}:{error:"no release"};
    })().catch(e=>({error:reasonOf(e)}));
    try{return await Promise.race([work,timeout]);}finally{timers.clear(timer);}
  }
  async function result(state,error=null) {return {...U.view(state,await currentVersion()),error};}

  async function check({force=false}={}) {
    try{
      const state=await readState();
      if(!U.isDue(state.checkedAt,now(),force))return await result(state);
      if(!inflight)inflight=(async()=>{
        const outcome=await request();
        const next=U.afterCheck(await readState(),outcome.found||null,now());
        await writeState(next);
        return await result(next,outcome.error||null);
      })().finally(()=>{inflight=null;});
      return await inflight;
    }catch(e){
      try{return await result(null,reasonOf(e));}catch(_){return {...U.view(null,null),error:reasonOf(e)};}
    }
  }
  async function markBannerShown() {
    try{const next=U.markBannerShown(await readState());await writeState(next);return await result(next);}
    catch(e){return {...U.view(null,null),error:reasonOf(e)};}
  }
  async function agentPrompt() {
    let platform=null;try{platform=os?.platform?.()||null;}catch(_){}
    try{return U.agentPrompt({current:await currentVersion(),installPath:await installPath(),platform});}
    catch(_){return U.agentPrompt({});}
  }
  async function copy(text) {
    const clip=nav?.clipboard,value=String(text??"");
    if(!clip)return {ok:false,reason:"Clipboard is unavailable."};
    let reason="Clipboard is unavailable.";
    if(typeof clip.setContent==="function"){try{await clip.setContent({"text/plain":value});return {ok:true,reason:""};}catch(e){reason=reasonOf(e);}}
    if(typeof clip.writeText==="function"){try{await clip.writeText(value);return {ok:true,reason:""};}catch(e){reason=reasonOf(e);}}
    return {ok:false,reason};
  }
  async function launch(method,target,text) {
    try{
      const shell=uxp?.shell;
      if(!shell||typeof shell[method]!=="function")return {ok:false,reason:"Opening is unavailable."};
      const outcome=await shell[method](target,text);
      // Docs: empty string on success, otherwise an error text (including a declined consent dialog).
      return outcome===undefined||outcome===null||outcome===""||outcome===true?{ok:true,reason:""}:{ok:false,reason:String(outcome)};
    }catch(e){return {ok:false,reason:reasonOf(e)};}
  }
  async function openUrl(url) {
    if(url===undefined)url=(await readState()).releaseUrl||U.RELEASES_PAGE;
    if(!/^https:\/\/[^\s"'<>]+$/i.test(String(url)))return {ok:false,reason:"Only https links can be opened."};
    return launch("openExternal",String(url),"Footage Sync opens this page in your web browser.");
  }
  async function openFolder(path) {
    const target=path===undefined?await installPath():path;
    if(!target||typeof target!=="string")return {ok:false,reason:"Folder is unknown."};
    return launch("openPath",target,"Footage Sync opens this folder in your file manager.");
  }
  return {check,markBannerShown,agentPrompt,installPath,copy,openUrl,openFolder};
}

let instance=null;
function defaults() {
  if(instance)return instance;
  let uxp=null,os=null;try{uxp=require("uxp");}catch(_){} // Node test/preview environment.
  try{os=require("os");}catch(_){}
  instance=create({
    uxp,os,io:require("./io"),
    fetch:typeof fetch==="function"?(...args)=>fetch(...args):undefined,
    navigator:typeof navigator!=="undefined"?navigator:undefined
  });
  return instance;
}
const api={};
for(const name of ["check","markBannerShown","agentPrompt","installPath","copy","openUrl","openFolder"])api[name]=(...args)=>defaults()[name](...args);
module.exports={...api,create,STATE,TIMEOUT_MS};
