"use strict";
const fs=require("./io"), P=require("../core/paths");
const projectWrites=new Map();
const defaults=()=>({version:1,links:[],settings:{mode:"ASK",mp4:"ASK",warnings:true,success:false,autoMarkers:true},records:{},ignored:[],markerSources:{},markerObserved:{},fileDecisions:{},history:[]});
async function load(projectPath) {
  const path=P.clean(projectPath)+".footage-sync.json";
  try { await fs.lstat(path); } catch(e) { if(e.code==="ENOENT" || /no such|not found/i.test(e.message)) return defaults(); throw e; }
  const value=JSON.parse(await fs.readFile(path,{encoding:"utf-8"}));
  if(value.version!==1 || !Array.isArray(value.links) || !value.settings || !value.records) throw new Error("Footage Sync settings are invalid. The existing file was preserved.");
  if(value.ignored!==undefined&&(!Array.isArray(value.ignored)||value.ignored.some(r=>{try{require("../core/ignore").rule(r);return false;}catch(_){return true;}})))throw new Error("Footage Sync ignore list is invalid. The existing file was preserved.");
  // Remembered per-file decisions (SPEC §20.1) only hide questions: a damaged list is dropped, never fatal.
  const fileDecisions=value.fileDecisions&&typeof value.fileDecisions==="object"&&!Array.isArray(value.fileDecisions)?Object.fromEntries(Object.entries(value.fileDecisions).filter(([,v])=>v&&typeof v==="object"&&typeof v.path==="string"&&typeof v.kind==="string")):{};
  return {...defaults(),...value,fileDecisions,settings:{...defaults().settings,...value.settings,mode:value.settings.mode==="MANUAL"?"ASK":value.settings.mode??"ASK",warnings:true}};
}
async function save(projectPath,value) {
  const path=P.clean(projectPath)+".footage-sync.json", temp=path+".tmp", key=P.key(path);
  const content=JSON.stringify(value,null,2);
  const previous=projectWrites.get(key)||Promise.resolve();
  const write=previous.catch(()=>{}).then(async()=>{
    await fs.writeFile(temp,content,{encoding:"utf-8"});
    await fs.rename(temp,path);
  });
  projectWrites.set(key,write);
  try{await write;}
  finally{if(projectWrites.get(key)===write)projectWrites.delete(key);}
}
async function diagnostic(value) { try { await fs.writeFile("plugin-data:/diagnostics.json",JSON.stringify(value,null,2),{encoding:"utf-8"}); } catch(e) { console.error(e); } }
async function loadWorkspace() {
  try {
    const value=JSON.parse(await fs.readFile("plugin-data:/workspace.json",{encoding:"utf-8"}));
    if(value.version!==1||!value.importProject?.path)throw new Error("Saved import project selection is invalid. Choose it again in Links.");
    return value;
  }catch(e){if(e.code==="ENOENT"||/no such|not found/i.test(e.message))return {version:1,importProject:null};throw e;}
}
async function saveWorkspace(value) {
  await fs.writeFile("plugin-data:/workspace.json.tmp",JSON.stringify(value,null,2),{encoding:"utf-8"});
  await fs.rename("plugin-data:/workspace.json.tmp","plugin-data:/workspace.json");
}
module.exports={defaults,load,save,diagnostic,loadWorkspace,saveWorkspace};
