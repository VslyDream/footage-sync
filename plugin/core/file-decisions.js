"use strict";
// SPEC §20.1: a decision about a problem file is remembered for that file version
// (path + size + mtime + identity) in the project settings file. A changed file asks
// again; entries for files that are gone or no longer show the problem are pruned.
const P=require("./paths");
// Problems of one path that must never hold back the rest of a batch (SPEC §20.2).
const PATH_PROBLEMS=["scan-timeout","scan-error","scan-slow","media-error"];
const TIMELINE=["append-footage","sequence-review","sequence-error"];
const SKIPPED=["skip","acknowledged"];
const key=(kind,path)=>kind+"|"+P.key(path||"");
const fileVersion=file=>file?[Number(file.size)||0,Number(file.mtime)||0,file.identity||""].join(":"):"";
const needs=c=>Boolean(c.blocking)&&c.kind!=="unavailable";
// A self-resolving wait (`still being written`) is a footnote, never a question.
const attention=c=>needs(c)&&!c.transient;
const pathProblem=c=>PATH_PROBLEMS.includes(c.kind);
// Holds manual Sync in Changes (decision items, path problems, an unavailable link).
const holds=c=>Boolean(c.blocking)&&!c.transient;
// A lost link bin is a state of one link: the other links go on (SPEC §20.2).
const linkProblem=c=>c.kind==="bin-missing";
// An open fragmented MP4 question waits alone in Automatically (SPEC §6, 2026-12-09).
const openFragment=c=>c.kind==="fragmented"&&Boolean(c.blocking);
// A decision item or an unavailable link: Automatically keeps the whole batch waiting
// for it (SPEC §6). A problem of one path or of one link's bin and an open fragmented
// MP4 do not (SPEC §6 2026-12-09, §20.2).
const waits=c=>holds(c)&&!pathProblem(c)&&!linkProblem(c)&&!openFragment(c);
// The rememberable identity of a change or warning, or null when it cannot be remembered.
function ref(item) {
  if(!item||item.transient)return null;
  if(item.decision&&typeof item.decision==="object")return item.decision;
  if(item.kind==="fragmented")return {kind:"fragmented",path:item.path,version:fileVersion(item.file)};
  if(pathProblem(item)&&item.path)return {kind:item.kind,path:item.path,version:fileVersion(item.file)};
  return null;
}
function entry(store,r) {
  const value=r&&store?.[key(r.kind,r.path)];
  return value&&value.decision&&value.version===r.version?value:null;
}
function remembered(store,item) { return entry(store,ref(item)); }
function remember(store={},r,decision,extra={}) {
  if(!r||!r.kind||!r.path)throw new Error("This problem cannot be remembered.");
  const k=key(r.kind,r.path),previous=store[k];
  const same=previous&&previous.version===r.version;
  return {...store,[k]:{...(same?previous:{}),kind:r.kind,path:P.clean(r.path),version:r.version,decision,at:new Date().toISOString(),...extra}};
}
// Ask again: drops the decision (all skipped ones without keys); statistics marks stay.
function forget(store={},keys) {
  const all=keys===undefined;let next=store;
  for(const [k,value] of Object.entries(store)){
    if(!value.decision||!(all?SKIPPED.includes(value.decision):keys.includes(k)))continue;
    if(next===store)next={...store};
    if(value.counted?.length){const {decision,at,message,...rest}=value;next[k]=rest;}else delete next[k];
  }
  return next;
}
// Versions of every rememberable problem in a freshly analyzed batch.
function observe(batch) {
  const seen=new Map(),add=r=>{if(r)seen.set(key(r.kind,r.path),r.version);};
  for(const c of batch.changes||[])add(ref(c));
  for(const w of [...(batch.warnings||[]),...(batch.sequenceWarnings||[])]){add(ref(w));add(w.failure);}
  return seen;
}
// Removes an entry only when the plugin knows its file is gone or changed: the problem was
// seen again with another version, or its path lies in a fully read and planned scope
// (scope.roots minus scope.unobserved and scope.hidden) and the same file version is not
// on disk (scope.files: path key -> fileVersion). An unchanged file keeps its decision even
// when its problem is not planned this time (e.g. its link's bin is missing).
// Paths outside such a scope (paused, unavailable, bin missing, unread or ignored) are kept.
function prune(store={},observed,scope) {
  const inScope=path=>scope.roots.some(root=>P.within(path,root))&&!scope.unobserved.some(p=>P.within(path,p))&&!scope.hidden?.(path);
  let next=store;
  const set=(k,value)=>{if(next===store)next={...store};if(value)next[k]=value;else delete next[k];};
  for(const [k,value] of Object.entries(store)){
    if(observed.has(k)&&observed.get(k)===value.version)continue;
    const owned=Boolean(scope.known)&&scope.known.some(root=>P.within(value.path,root));
    // An entry of a removed link is never scanned again. An entry that never belonged to a
    // saved link (a cancelled new-link preview) is kept. Marker entries may belong to clips
    // outside links and are kept.
    const orphan=Boolean(scope.known)&&value.linked&&!owned&&!value.kind.startsWith("marker-");
    const unchanged=!observed.has(k)&&scope.files?.get(P.key(value.path))===value.version;
    if(observed.has(k)||orphan||inScope(value.path)&&!unchanged)set(k,null);
    else if(owned&&!value.linked)set(k,{...value,linked:true});
  }
  return next;
}
// Applies remembered decisions to an analyzed batch in place. Change ids are kept,
// so a selection made on this batch still matches a fresh analysis.
function applyToBatch(batch,store={}) {
  const skipped=new Set(),changes=[];
  for(const c of batch.changes||[]){
    const value=remembered(store,c);
    if(value&&SKIPPED.includes(value.decision)){if(c.path)skipped.add(P.key(c.path));continue;}
    if(value?.decision==="original"&&c.kind==="fragmented"){c.blocking=false;c.remembered="original";}
    changes.push(c);
  }
  // A skipped file is not imported, so its timeline append and markers do not run.
  batch.changes=changes.filter(c=>!(skipped.has(P.key(c.path||""))&&(TIMELINE.includes(c.kind)&&!c.checkpoint||["clip-markers","marker-choice"].includes(c.kind))));
  const keep=w=>!remembered(store,w)&&!skipped.has(P.key(w.path||""));
  if(batch.warnings)batch.warnings=batch.warnings.filter(keep);
  if(batch.sequenceWarnings)batch.sequenceWarnings=batch.sequenceWarnings.filter(keep);
  batch.hasBlocking=batch.changes.some(holds);
  batch.autoWaits=batch.changes.some(waits);
  batch.skipped=list(store);
  return batch;
}
// The changes Sync may apply without a choice: everything except the problems of single
// paths and self-resolving waits. Decision items stay in and are rejected by apply().
function unattended(changes) { return changes.filter(c=>!(c.blocking&&(pathProblem(c)||linkProblem(c)||c.transient))); }
// What Automatically applies (SPEC §6, 2026-12-09): the unattended changes except an open
// fragmented MP4 and what depends on that file (its timeline append and clip markers).
function automatic(changes) {
  const open=new Set(changes.filter(openFragment).map(c=>P.key(c.path)));
  const dependent=c=>c.kind==="fragmented"||TIMELINE.includes(c.kind)&&!c.checkpoint||["clip-markers","marker-choice"].includes(c.kind);
  return unattended(changes).filter(c=>!(open.has(P.key(c.path||""))&&dependent(c)));
}
function list(store={}) {
  return Object.entries(store).filter(([,v])=>SKIPPED.includes(v.decision))
    .map(([k,v])=>({key:k,path:v.path,kind:v.kind,decision:v.decision,at:v.at,message:v.message||""}))
    .sort((a,b)=>a.path.localeCompare(b.path,undefined,{numeric:true,sensitivity:"base"})||a.kind.localeCompare(b.kind));
}
// Statistics: count each label once per file version.
function countOnce(store={},r,label) {
  const k=key(r.kind,r.path),previous=store[k];
  const same=previous&&previous.version===r.version,counted=same?previous.counted||[]:[];
  if(counted.includes(label))return {store,counted:false};
  const base=same?previous:{kind:r.kind,path:P.clean(r.path),version:r.version};
  return {store:{...store,[k]:{...base,counted:[...counted,label]}},counted:true};
}
module.exports={SKIPPED,holds,PATH_PROBLEMS,key,fileVersion,ref,entry,remembered,remember,forget,observe,prune,applyToBatch,unattended,automatic,list,countOnce,needs,attention,pathProblem,linkProblem,waits};
