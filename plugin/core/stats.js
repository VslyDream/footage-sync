"use strict";
// Usage statistics: pure counters, payload snapshot and summary (SPEC §20.7).
// The payload shape is fixed by docs/STATS_PAYLOAD.md (schema 1); do not add fields here.
// Nothing in this module accepts free text into the state: every input is reduced
// to a non-negative integer, a boolean or an identifier from a fixed list.

const SCHEMA=1;
const DAY_MS=24*60*60*1000;
const MAX_KINDS=32;
const MAX_BODY=4096;
const KIND_RE=/^[a-z0-9-]{1,32}$/;
const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION_RE=/^[0-9A-Za-z.+-]{1,32}$/;
const DAY_RE=/^\d{4}-\d{2}-\d{2}$/;

// The plugin's own list of problem kinds. Anything else is counted as `other`.
const PROBLEM_KINDS=Object.freeze([
  "fragmented","media-error","conflict","unavailable","marker-txt","sequence","bin-missing",
  "scan","scan-timeout","scan-error","import","timeline","relink","project","permission","sync","other"
]);
const COUNTER_KEYS=Object.freeze([
  "syncManual","syncAuto","filesVideo","filesAudio","filesOther","timelineClips","markersAdded",
  "fragmentedSeen","fragmentedImportOriginal","fragmentedSkipped","scanTimeouts"
]);
const TIMING_KEYS=Object.freeze(["scanCount","scanMsTotal","syncCount","syncMsTotal"]);

const int=value=>{
  const n=typeof value==="number"?value:typeof value==="string"&&/^\d+$/.test(value)?Number(value):0;
  if(!Number.isFinite(n)||n<=0)return 0;
  return Math.min(Math.floor(n),Number.MAX_SAFE_INTEGER);
};
const add=(a,b)=>Math.min(int(a)+int(b),Number.MAX_SAFE_INTEGER);
const own=(object,key)=>object!==null&&typeof object==="object"&&Object.prototype.hasOwnProperty.call(object,key);
const kindOf=kind=>typeof kind==="string"&&PROBLEM_KINDS.includes(kind)?kind:"other";

function emptyState() {
  const counters={};for(const key of COUNTER_KEYS)counters[key]=0;
  counters.errors={};counters.warnings={};
  const timing={};for(const key of TIMING_KEYS)timing[key]=0;
  return {version:1,installId:null,enabled:true,lastAttemptDay:null,lastSentDay:null,settings:{links:0,timeline:false,auto:false},counters,timing};
}
function cleanKinds(value) {
  const result={};
  if(value===null||typeof value!=="object")return result;
  for(const key of Object.keys(value)) {
    const kind=kindOf(key),n=int(value[key]);
    if(n)result[kind]=add(result[kind],n);
  }
  return result;
}
// Turns anything read from disk into a valid state. Never throws.
function normalizeState(raw) {
  const state=emptyState();
  if(raw===null||typeof raw!=="object"||raw.version!==1)return state;
  if(typeof raw.installId==="string"&&UUID_RE.test(raw.installId))state.installId=raw.installId;
  if(typeof raw.enabled==="boolean")state.enabled=raw.enabled;
  if(typeof raw.lastAttemptDay==="string"&&DAY_RE.test(raw.lastAttemptDay))state.lastAttemptDay=raw.lastAttemptDay;
  if(typeof raw.lastSentDay==="string"&&DAY_RE.test(raw.lastSentDay))state.lastSentDay=raw.lastSentDay;
  state.settings=cleanSettings(raw.settings);
  const c=raw.counters||{},t=raw.timing||{};
  for(const key of COUNTER_KEYS)state.counters[key]=int(c[key]);
  state.counters.errors=cleanKinds(c.errors);state.counters.warnings=cleanKinds(c.warnings);
  for(const key of TIMING_KEYS)state.timing[key]=int(t[key]);
  return state;
}
function cleanSettings(value) {
  const v=value&&typeof value==="object"?value:{};
  return {links:int(v.links),timeline:v.timeline===true,auto:v.auto===true};
}

// --- Event recording. Each function mutates `state` and never throws. ---
function recordSync(state,{mode,files,timelineClips,markers,ms}={}) {
  const c=state.counters,f=files&&typeof files==="object"?files:{};
  if(mode==="auto"||mode==="AUTO"||mode==="automatic")c.syncAuto=add(c.syncAuto,1);else c.syncManual=add(c.syncManual,1);
  c.filesVideo=add(c.filesVideo,f.video);c.filesAudio=add(c.filesAudio,f.audio);c.filesOther=add(c.filesOther,f.other);
  c.timelineClips=add(c.timelineClips,timelineClips);c.markersAdded=add(c.markersAdded,markers);
  if(ms!==undefined){state.timing.syncCount=add(state.timing.syncCount,1);state.timing.syncMsTotal=add(state.timing.syncMsTotal,ms);}
  return state;
}
function recordScan(state,{ms,timeouts}={}) {
  if(ms!==undefined){state.timing.scanCount=add(state.timing.scanCount,1);state.timing.scanMsTotal=add(state.timing.scanMsTotal,ms);}
  state.counters.scanTimeouts=add(state.counters.scanTimeouts,timeouts);
  return state;
}
// decision: "seen" (a fragmented MP4 was found), "original" (imported as is), "skip".
function recordFragmented(state,decision,count=1) {
  const key={seen:"fragmentedSeen",original:"fragmentedImportOriginal",skip:"fragmentedSkipped",skipped:"fragmentedSkipped"}[decision];
  if(key)state.counters[key]=add(state.counters[key],count);
  return state;
}
function recordProblem(state,kind,level,count=1) {
  const bucket=level==="error"?state.counters.errors:state.counters.warnings,k=kindOf(kind);
  if(!own(bucket,k)&&Object.keys(bucket).length>=MAX_KINDS)return state;
  const n=int(count);if(n)bucket[k]=add(bucket[k],n);
  return state;
}
function recordSettings(state,settings) { state.settings=cleanSettings(settings);return state; }

// --- Snapshot ---
const utcDay=now=>new Date(now).toISOString().slice(0,10);
const cleanVersion=v=>typeof v==="string"&&VERSION_RE.test(v)?v:"unknown";
const cleanOS=v=>v==="mac"||v==="darwin"?"mac":"win";
function buildPayload(state,{installId,now,plugin,premiere,os}) {
  const s=normalizeState(state),counters={};
  for(const key of COUNTER_KEYS)counters[key]=s.counters[key];
  counters.errors=s.counters.errors;counters.warnings=s.counters.warnings;
  const timing={};for(const key of TIMING_KEYS)timing[key]=s.timing[key];
  return {schema:SCHEMA,installId:typeof installId==="string"&&UUID_RE.test(installId)?installId:"00000000-0000-4000-8000-000000000000",day:utcDay(now),plugin:cleanVersion(plugin),premiere:cleanVersion(premiere),os:cleanOS(os),settings:s.settings,counters,timing};
}
const sameKeys=(object,keys)=>object!==null&&typeof object==="object"&&!Array.isArray(object)&&Object.keys(object).length===keys.length&&keys.every(k=>own(object,k));
const isInt=v=>Number.isSafeInteger(v)&&v>=0;
function validKinds(value) {
  if(value===null||typeof value!=="object"||Array.isArray(value))return false;
  const keys=Object.keys(value);
  return keys.length<=MAX_KINDS&&keys.every(k=>KIND_RE.test(k)&&PROBLEM_KINDS.includes(k)&&isInt(value[k]));
}
// True only for a body that contains exactly the schema fields with the right types.
function validatePayload(p) {
  try {
    if(!sameKeys(p,["schema","installId","day","plugin","premiere","os","settings","counters","timing"]))return false;
    if(p.schema!==SCHEMA||!UUID_RE.test(p.installId)||!DAY_RE.test(p.day)||!VERSION_RE.test(p.plugin)||!VERSION_RE.test(p.premiere)||!["win","mac"].includes(p.os))return false;
    if(!sameKeys(p.settings,["links","timeline","auto"])||!isInt(p.settings.links)||typeof p.settings.timeline!=="boolean"||typeof p.settings.auto!=="boolean")return false;
    if(!sameKeys(p.counters,[...COUNTER_KEYS,"errors","warnings"])||!COUNTER_KEYS.every(k=>isInt(p.counters[k]))||!validKinds(p.counters.errors)||!validKinds(p.counters.warnings))return false;
    if(!sameKeys(p.timing,TIMING_KEYS)||!TIMING_KEYS.every(k=>isInt(p.timing[k])))return false;
    return JSON.stringify(p).length<=MAX_BODY;
  } catch(_) { return false; }
}

// Send at most once per UTC day, only when enabled and a receiver address is set.
function shouldSend(state,{enabled=state?.enabled,endpoint,now}) {
  if(enabled!==true||typeof endpoint!=="string"||!endpoint.trim())return false;
  return state?.lastAttemptDay!==utcDay(now);
}

// --- Settings view ---
const avg=(total,count)=>count?((total/count)/1000).toFixed(1)+" s":"—";
const kindsText=kinds=>{
  const entries=Object.entries(kinds).filter(([,n])=>n).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
  const total=entries.reduce((sum,[,n])=>sum+n,0);
  return total?String(total)+" ("+entries.map(([k,n])=>k+" "+n).join(", ")+")":"0";
};
function summary(state) {
  const s=normalizeState(state),c=s.counters,t=s.timing;
  return [
    {label:"Syncs (manual)",value:String(c.syncManual)},
    {label:"Syncs (automatic)",value:String(c.syncAuto)},
    {label:"Video files imported",value:String(c.filesVideo)},
    {label:"Audio files imported",value:String(c.filesAudio)},
    {label:"Other files imported",value:String(c.filesOther)},
    {label:"Clips added to timeline",value:String(c.timelineClips)},
    {label:"Markers added from TXT",value:String(c.markersAdded)},
    {label:"Fragmented MP4 found",value:String(c.fragmentedSeen)},
    {label:"Fragmented MP4 imported as is",value:String(c.fragmentedImportOriginal)},
    {label:"Fragmented MP4 skipped",value:String(c.fragmentedSkipped)},
    {label:"Scan timeouts",value:String(c.scanTimeouts)},
    {label:"Average scan time",value:avg(t.scanMsTotal,t.scanCount)},
    {label:"Average sync time",value:avg(t.syncMsTotal,t.syncCount)},
    {label:"Errors",value:kindsText(c.errors)},
    {label:"Warnings",value:kindsText(c.warnings)},
    {label:"Sending",value:s.enabled?"On":"Off"}
  ];
}
const payloadText=payload=>JSON.stringify(payload,null,2);

module.exports={SCHEMA,DAY_MS,PROBLEM_KINDS,COUNTER_KEYS,TIMING_KEYS,UUID_RE,emptyState,normalizeState,recordSync,recordScan,recordFragmented,recordProblem,recordSettings,buildPayload,validatePayload,shouldSend,summary,payloadText,utcDay};
