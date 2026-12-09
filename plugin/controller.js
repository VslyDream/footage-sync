"use strict";
const H=require("./host/premiere"), Store=require("./host/store"), P=require("./core/paths"), Scan=require("./host/filesystem"), {Scanner}=Scan, {planSync,groupBy}=require("./core/planner"), Markers=require("./host/marker-service");
const {Progress}=require("./core/progress");
const {willAppend}=require("./core/process-view");
const Dates=require("./core/footage-dates");
const Ignore=require("./core/ignore");
const {countChanges}=require("./core/changes-view");
const Decisions=require("./core/file-decisions");
const LinkBins=require("./core/link-bins");
// Usage statistics only observe: every call goes through track(), never throws, is never awaited.
let StatsHost=null;try{StatsHost=require("./host/stats");}catch(_){/* Statistics are optional. */}
const AUDIO=/\.(wav|mp3|aac|m4a|aif|aiff|flac|ogg)$/i;
const sequenceChange=c=>["append-footage","sequence-review","sequence-error"].includes(c.kind);
function emptyMarkerReceipts(previous,warnings,inventory){
  const empty=(warnings||[]).filter(w=>w.emptyVersion);
  if(!empty.length)return previous;
  const clips=new Map();
  for(const clip of inventory.clips){
    const key=P.key(clip.mediaPath);
    clips.set(key,clips.has(key)?null:clip.id);
  }
  let receipts=previous;
  for(const warning of empty){
    const itemId=clips.get(P.key(warning.path));
    if(!itemId||(warning.itemId&&warning.itemId!==itemId)||receipts?.[itemId]===warning.emptyVersion)continue;
    if(receipts===previous)receipts={...previous};
    receipts[itemId]=warning.emptyVersion;
  }
  return receipts;
}
// What the window shows of a batch: a quiet refresh that finds the same redraws nothing.
function batchSignature(b){
  if(!b)return "";
  try{return JSON.stringify([(b.changes||[]).map(c=>[c.kind,c.path,c.from,c.target,c.itemId,c.linkId,c.blocking,c.transient,c.message,c.canCreate,c.checkpoint,c.file?.size,c.file?.mtime,c.file?.identity,c.source?.path,c.source?.signature,c.source?.revision,c.entry?.key,c.entry?.attempt,c.entry?.failure]),b.warnings,b.sequenceWarnings,b.skipped,(b.reused||[]).length,b.timeline,
    Object.entries(b.scans||{}).map(([id,s])=>[id,s.error,s.ignored,(s.files||[]).map(f=>[f.path,f.size,f.mtime]),(s.dirs||[]).map(d=>d.rel),(s.txts||[]).length,s.problems])]);}
  catch(_){return null;}
}
class Controller {
  constructor(options={}) { this.stats=options.stats!==undefined?options.stats:StatsHost; this.problemKinds=[]; this.data=Store.defaults(); this.scanner=new Scanner(); this.project=null; this.path=""; this.busy=false; this.batch=null; this.error=null; this.listeners=[]; this.ticks=0; this.visible=false; this.dialogOpen=false; this.refreshing=null; this.explicit=0; }
  onChange(fn) { this.listeners.push(fn); }
  track(name,...args) {
    try{const result=this.stats?.[name]?.(...args);if(result&&typeof result.then==="function")Promise.resolve(result).catch(()=>{});}catch(_){/* Statistics never affect Sync. */}
  }
  recordSyncStats(fresh,completedChanges,options,ms) {
    try{
      const files={video:0,audio:0,other:0};let timelineClips=0,markers=0;const imported=new Set();
      for(const c of completedChanges){
        if(["new-file","fragmented"].includes(c.kind)){files[Dates.VIDEO.test(c.path)?"video":AUDIO.test(c.path)?"audio":"other"]++;imported.add(P.key(c.path));}
        if(c.timeline)timelineClips++;
        if(c.kind==="clip-markers")markers+=Number(c.markers)||0;
      }
      for(const label of fresh.fragmentedEvents||[])this.track("recordFragmented",label);
      this.track("recordSync",{mode:options.trigger==="Automatic sync"?"auto":"manual",files,timelineClips,markers,ms});
      this.track("recordSettings",{links:this.data.links.length,timeline:Boolean(Dates.enabled(this.data.settings)),auto:this.data.settings.mode==="AUTO"});
      this.track("flush");
    }catch(_){/* Statistics never affect Sync. */}
  }
  begin(label) { this.problemKinds=[];this.busy=true;this.operation=new Progress(label);this.lastProgressEmit=0;this.emit(); }
  progress(phase,detail) {
    if(!this.busy||!this.operation)return;
    const changed=this.operation.phase!==phase || (detail?.unit==="videos" && this.operation.completed!==detail.completed);this.operation.update(phase,detail);
    if(changed||Date.now()-this.lastProgressEmit>100){this.lastProgressEmit=Date.now();this.emit();}
  }
  warn(message,path,kind="other") {
    if(Ignore.matches(path,this.data.ignored))return;
    if(!this.busy||!this.operation)return;
    const count=this.operation.warnings.length;this.operation.warn(message,path);
    if(this.operation.warnings.length!==count){this.problemKinds.push(kind);this.emit();}
  }
  async finish(error,background=false) {
    // Background polling repeats the same warnings every few seconds; count only user-visible operations.
    if(!background){for(const kind of this.problemKinds)this.track("recordProblem",kind,"warning");if(error)this.track("recordProblem",this.operation?.label==="Sync"?"sync":"scan","error");}
    this.problemKinds=[];
    this.operation?.finish(error);this.busy=false;
    if(background&&!error&&this.lastOperation?.status==="failed"&&this.lastOperation.label==="Scan"&&this.lastOperation.phase==="Opening project")this.lastOperation=null;
    if(background&&!error&&!this.operation?.warnings.length)this.operation=this.lastOperation||this.operation;
    else this.lastOperation=this.operation;
    this.emit();await this.diagnostics();
  }
  emit() { this.listeners.forEach(f=>f()); }
  async context() {
    this.workspace??=await Store.loadWorkspace();
    const project=await H.resolveProject(this.workspace.importProject);
    if(!project || !project.path) { this.project=null;this.projectId="";this.path="";this.data=Store.defaults();this.batch=null;this.lastOperation=null;return null; }
    // Read identity only from the freshly resolved object; the previous native
    // wrapper may already be invalid and throw even when reading its guid.
    const id=String(project.guid),path=P.clean(project.path);
    if(P.key(path)!==P.key(this.path)||id!==this.projectId) { this.data=await Store.load(path);this.path=path;this.batch=null;this.error=null;this.lastOperation=null; }
    this.project=project;this.projectId=id;return project;
  }
  async selectProject(binding) {
    if(this.busy)throw new Error("Wait for the current sync to finish before choosing an import project.");
    const project=await H.resolveProject(binding),data=await Store.load(project.path);
    const workspace={version:1,importProject:{path:P.clean(project.path),name:project.name}};
    await Store.saveWorkspace(workspace);this.workspace=workspace;this.project=project;this.projectId=String(project.guid);this.path=P.clean(project.path);this.data=data;
    this.batch=null;this.error=null;this.lastOperation=null;this.operation=null;this.emit();
  }
  async selectSequence(target){
    if(this.busy)throw new Error("Wait for the current sync to finish.");
    if(!await this.context())throw new Error("Choose an import project first.");
    if((this.data.sequenceQueue||[]).some(e=>!Ignore.matches(e.path,this.data.ignored)))throw new Error("Finish pending sequence appends before changing the destination.");
    if(target)await require("./host/sequence").context(target);
    const previous=this.data.settings.sequenceTarget,enabled=this.data.settings.sequenceEnabled;this.data.settings.sequenceTarget=target;
    if(enabled===undefined)this.data.settings.sequenceEnabled=Boolean(target);
    try{await this.persist();}catch(e){this.data.settings.sequenceTarget=previous;this.data.settings.sequenceEnabled=enabled;throw e;}
    this.batch=null;this.emit();
  }
  async setSequenceEnabled(enabled){
    if(this.busy)throw new Error("Wait for the current sync to finish.");
    if(!await this.context())throw new Error("Choose an import project first.");
    // SPEC §20.4: Off keeps the target and pauses saved appends. On without a chosen timeline goes
    // back to the default (nothing to append, no Needs-you row until a timeline is chosen).
    const previous=this.data.settings.sequenceEnabled;
    if(enabled&&!this.data.settings.sequenceTarget)delete this.data.settings.sequenceEnabled;else this.data.settings.sequenceEnabled=Boolean(enabled);
    try{await this.persist();}catch(e){if(previous===undefined)delete this.data.settings.sequenceEnabled;else this.data.settings.sequenceEnabled=previous;throw e;}
    this.batch=null;this.emit();
  }
  async setIgnored(value,remove=false){
    if(this.busy)throw new Error("Wait for the current sync to finish.");
    if(!await this.context())throw new Error("Choose an import project first.");
    const rule={...Ignore.rule(value),...(value.linkId?{linkId:value.linkId,origin:"excluded"}:{})},previous=this.data.ignored||[],same=r=>r.kind===rule.kind&&P.key(r.path)===P.key(rule.path);
    this.data.ignored=remove?previous.filter(r=>!same(r)):previous.some(same)?previous:[...previous,rule];
    try{await this.persist();}catch(e){this.data.ignored=previous;throw e;}
    if(!remove)for(const op of new Set([this.operation,this.lastOperation]))if(op){
      op.warnings=op.warnings.filter(w=>!Ignore.matches(w.path,this.data.ignored));
      op.errors=op.errors.filter(e=>!Ignore.matches(e.current,this.data.ignored));
      if(op.status==="warnings"&&!op.warnings.length)op.status="completed";
      if(op.status==="failed"&&!op.errors.length){op.status=op.warnings.length?"warnings":"completed";this.error=null;}
    }
    this.batch=null;this.emit();
  }
  // Folder rules inside the link are replaced by `paths`. With `files` (SPEC §20.3), file rules
  // inside the link are replaced too; a file rule that stays keeps its origin.
  async setExcluded(link,paths,files=null){
    if(this.busy)throw new Error("Wait for the current sync to finish.");
    if(!await this.context())throw new Error("Choose an import project first.");
    const root=P.resolve(P.dirname(this.path),link.folderPath),previous=this.data.ignored||[];
    const inside=r=>P.key(r.path)!==P.key(root)&&P.within(r.path,root),edited=r=>inside(r)&&(r.kind==="folder"||(files&&r.kind==="file"));
    const rules=paths.map(path=>({...Ignore.rule({kind:"folder",path}),linkId:link.id,origin:"excluded"}));
    const fileRules=(files||[]).map(path=>{const rule=Ignore.rule({kind:"file",path});return previous.find(r=>r.kind==="file"&&P.key(r.path)===P.key(rule.path))||{...rule,linkId:link.id,origin:"excluded"};});
    if([...rules,...fileRules].some(r=>!inside(r)))throw new Error("Only subfolders and files of this link can be excluded.");
    this.data.ignored=[...previous.filter(r=>!edited(r)),...rules,...fileRules.filter((r,i)=>fileRules.findIndex(o=>P.key(o.path)===P.key(r.path))===i)];
    try{await this.persist();}catch(e){this.data.ignored=previous;throw e;}
    this.batch=null;this.emit();
  }
  async sequencePlan(plan,scans,path){
    const target=this.data.settings.sequenceTarget,enabled=Dates.enabled(this.data.settings);
    plan.sequenceWarnings=[];
    if(!enabled)return {enabled:false,target};
    const skipped=new Set(this.data.sequenceSkipped||[]),queued=new Map((this.data.sequenceQueue||[]).filter(e=>!skipped.has(e.key)&&!Ignore.matches(e.path,this.data.ignored)).map(e=>[e.key,e]));
    for(const change of plan.changes.filter(c=>["new-file","fragmented"].includes(c.kind)&&Dates.VIDEO.test(c.path))){
      const key=P.key(path)+"|"+P.key(change.path)+"|"+(change.file.identity||change.file.size+":"+change.file.mtime);
      if(skipped.has(key))continue;
      try{
        const label=Dates.folderLabel(change.path);
        queued.set(key,queued.get(key)||{key,path:change.path,date:label.text,labelKind:label.kind,target});
        // Warned once the batch is final, unless acknowledged for this file version (SPEC §20.1).
        if(label.warning)plan.sequenceWarnings.push({path:change.path,message:label.warning,decision:{kind:"folder-date",path:change.path,version:Decisions.fileVersion(change.file)}});
      }catch(e){plan.changes.push({id:String(plan.changes.length),kind:"sequence-error",blocking:true,path:change.path,entry:{key,path:change.path,target},message:e.message});}
    }
    const observed=(this.data.sequenceObserved||[]).filter(entry=>!Ignore.matches(entry.path,this.data.ignored)&&!skipped.has(entry.key)&&JSON.stringify(entry.target)===JSON.stringify(target));
    let state,error;
    this.progress("Checking Footage sequence");
    try{
      if(!target)throw new Error("Choose the Footage sequence in Links, or import files only.");
      const Sequence=require("./host/sequence");
      // Idle polling only needs to detect Undo/lost receipts. Take the full
      // reviewed timeline fingerprint whenever an append decision is possible.
      if(!queued.size){
        const saved=new Set((await Sequence.readReceipts(target)).imports.map(r=>r.key));
        if(observed.every(entry=>saved.has(entry.key)))return {enabled:true,target};
      }
      state=await Sequence.snapshot(target);
    }catch(e){error=e.message;}
    const sourcesByPath=new Map();
    if(queued.size && !error){
      for(const [linkId,scan] of Object.entries(scans)){
        for(const file of scan.files||[]){
          const key=P.key(file.path);
          if(!sourcesByPath.has(key))sourcesByPath.set(key,{linkId,file});
        }
      }
    }
    for(const entry of [...queued.values()].sort(Dates.compare)){
      const fail=message=>{plan.changes.push({id:String(plan.changes.length),kind:"sequence-error",blocking:true,path:entry.path,entry,message});};
      if(error){fail(error);continue;}
      if(JSON.stringify(entry.target)!==JSON.stringify(target)){fail("This pending append belongs to another sequence target. Keep or skip it before changing destinations.");continue;}
      if(state.ledger.imports.some(r=>r.key===entry.key)){
        if((this.data.sequenceQueue||[]).some(e=>e.key===entry.key))plan.changes.push({id:String(plan.changes.length),kind:"append-footage",checkpoint:true,path:entry.path,date:entry.date,entry,message:"Confirm the completed sequence append. Existing edits are preserved."});
        continue;
      }
      const source=sourcesByPath.get(P.key(entry.path));
      if(!source){fail("The pending sequence source is unavailable. Import files only to skip its append: "+entry.path);continue;}
      const review=Boolean(entry.attempt||entry.failure);
      plan.changes.push({id:String(plan.changes.length),kind:review?"sequence-review":"append-footage",blocking:review,path:entry.path,date:entry.date,entry,...source,message:review?(entry.failure||"An interrupted append needs review. Existing edits will not be duplicated automatically."):"Append to "+target.sequenceName+" · "+entry.date+" on V2"});
    }
    if(state)for(const entry of observed)if(!state.ledger.imports.some(r=>r.key===entry.key)&&!queued.has(entry.key)){
      plan.changes.push({id:String(plan.changes.length),kind:"sequence-review",blocking:true,path:entry.path,date:entry.date,entry,message:"A previous sequence receipt was undone or not saved. Keep the current sequence, append again, or import files only."});
    }
    return {enabled:true,target,fingerprint:state?.fingerprint,error};
  }

  async assertContext(path,id=this.projectId) {
    const p=await H.resolveProject(this.workspace?.importProject);
    if(!p||P.key(p.path)!==P.key(path)||String(p.guid)!==id)throw new Error("The selected import project changed or was reopened. Scan again.");
    this.project=p;
  }
  // SPEC §20.2: a link whose bin was found again by its saved path keeps working without
  // any action. The corrected id is stored by the scan itself, not only by a Sync.
  // Only the saved links are written (a new-link preview scans drafts with temporary rules).
  async storeBinFixes(fixes,links) {
    const own=links===this.data.links;let changed=false;
    for(const [id,fix] of Object.entries(fixes||{})){
      const link=links.find(l=>l.id===id);
      if(!link||link.binId===fix.binId&&link.binPath===fix.binPath)continue;
      link.binId=fix.binId;link.binPath=fix.binPath;changed=true;
    }
    if(changed&&own)try{await this.persist();}catch(_){/* Kept in memory; retried by the next checkpoint. */}
  }
  // Bin missing → `Choose bin…`: only the bin of the link changes, at once.
  async chooseLinkBin(linkId,bin) {
    if(this.busy)throw new Error("Wait for the current sync to finish.");
    if(!await this.context())throw new Error("Choose an import project first.");
    const link=this.data.links.find(l=>l.id===linkId);if(!link)throw new Error("This link no longer exists.");
    const id=bin?.id??null,binPath=P.clean(bin?.path||"").replace(/^\/+/,"");
    if(this.data.links.some(o=>o.id!==linkId&&(id&&o.binId===id||LinkBins.pathKey(o.binPath)===LinkBins.pathKey(binPath))))throw new Error("This bin is already linked to another folder. Choose another bin.");
    const previous={binId:link.binId,binPath:link.binPath};link.binId=id;link.binPath=binPath;
    try{await this.persist();}catch(e){Object.assign(link,previous);throw e;}
    this.batch=null;this.emit();
    await this.scan(undefined,true);
  }
  // Bin missing → `Create bin again`: the bin is created at the saved path by the next
  // apply (Sync or Automatically), like the bin of a new link. Offered only when no bin is
  // at that path, so nothing is duplicated; clips of the link still in the project are reused.
  async recreateLinkBin(linkId) {
    if(this.busy)throw new Error("Wait for the current sync to finish.");
    if(!await this.context())throw new Error("Choose an import project first.");
    const link=this.data.links.find(l=>l.id===linkId),missing=LinkBins.missingOf(this.batch,linkId);
    if(!link)throw new Error("This link no longer exists.");
    if(!missing?.canCreate)throw new Error("A bin already exists at the saved path. Choose a bin instead.");
    const previous=link.binId;link.binId=null;
    try{await this.persist();}catch(e){link.binId=previous;throw e;}
    this.batch=null;this.emit();
    await this.scan(undefined,true);
  }
  async analyze(links) {
    let started=Date.now(),timeouts=0,ok=false;
    try{timeouts=Scan.scanTimeouts?.()||0;}catch(_){}
    try{const result=await this.inspect(links);ok=true;return result;}
    finally{
      let added=0;try{added=Math.max(0,(Scan.scanTimeouts?.()||0)-timeouts);}catch(_){}
      if(ok)this.track("recordScan",{ms:Date.now()-started,timeouts:added});else if(added)this.track("recordScan",{timeouts:added});
    }
  }
  async inspect(links) {
    this.progress("Opening project");
    const project=await this.context(); if(!project) throw new Error("Choose the import project in Links before syncing.");
    links??=this.data.links;
    this.progress("Reading Premiere project");
    const path=this.path,projectId=String(project.guid), inv=await H.inventory(project,detail=>this.progress("Reading Premiere project",detail)), scans={};
    for(const link of links) if(!link.paused) {
      this.progress("Scanning folders",{current:link.folderPath});
      const root=P.resolve(P.dirname(path),link.folderPath);
      scans[link.id]=Ignore.matches(root,this.data.ignored)?{root,files:[],dirs:[],txts:[],ignored:true}:Ignore.scan(await this.scanner.scan(link,path,detail=>this.progress("Scanning folders",detail),this.data.ignored),this.data.ignored);
      // Remember a successful observation without writing the sidecar every poll.
      // It is persisted with the next explicit settings/link/sync checkpoint.
      if(!scans[link.id].error&&!scans[link.id].ignored)link.lastAvailable=new Date().toISOString();
      if(scans[link.id].error)this.warn(scans[link.id].error,link.folderPath,scans[link.id].errorKind||"scan-error");
    }
    await this.assertContext(path,projectId);
    this.progress("Comparing disk and Premiere");
    const plan=planSync({links,scans,inventory:inv,records:Ignore.records(this.data.records,links,path,this.data.ignored)});
    await this.storeBinFixes(plan.binFixes,links);
    for(const change of plan.changes) if(change.kind==="fragmented" && this.data.settings.mp4==="NONE") change.blocking=false;
    this.progress("Checking marker TXT files");
    const markers=await Markers.analyze({inventory:inv,scans,plan,data:this.data,scanner:this.scanner,onProgress:detail=>this.progress("Checking marker TXT files",detail)});
    const store=this.data.fileDecisions||{};
    for(const change of markers.changes) {
      // A marker import that failed for this TXT version is not retried until the TXT
      // changes or is chosen again; the failure survives a restart (SPEC §20.1).
      const signature=JSON.stringify([change.source.signature,change.source.revision]),failure=store[Decisions.key("marker-failure",change.path)];
      if(failure?.version===signature)markers.warnings.push({path:change.path,txtPath:change.source.path,message:failure.message,failure:{kind:"marker-failure",path:change.path,version:signature},decision:{kind:"marker-txt",path:change.path,version:"applied:"+signature}});
      else plan.changes.push({...change,id:String(plan.changes.length)});
    }
    await this.assertContext(path,projectId);
    const timeline=await this.sequencePlan(plan,scans,path);
    const batch={...plan,links,scans,inventory:inv,projectPath:path,projectId,timeline,media:markers.media.map(m=>({...m,projectPath:path,projectId})),warnings:markers.warnings};
    // Versions seen before remembered decisions hide anything: used to prune stale entries.
    Object.defineProperty(batch,"observed",{value:Decisions.observe(batch),enumerable:false});
    Decisions.applyToBatch(batch,store);
    for(const change of batch.changes)if(["conflict","unavailable","bin-missing","media-error","scan-timeout","scan-error","scan-slow","sequence-error"].includes(change.kind)&&!change.transient)this.warn(change.message||change.kind,change.path,change.kind==="sequence-error"?"sequence":change.kind);
    for(const warning of batch.warnings)if(!warning.transient)this.warn(warning.message,warning.txtPath||warning.path,"marker-txt");
    for(const warning of batch.sequenceWarnings||[])this.warn(warning.message,warning.path,"sequence");
    return batch;
  }
  // Drops remembered decisions whose file is gone or changed. Links that were not read and
  // planned completely (paused, unavailable, bin missing, unread paths, ignored) keep theirs.
  async pruneDecisions(batch) {
    const store=this.data.fileDecisions;
    if(!store||!batch?.observed||batch.projectId!==this.projectId)return;
    const ignored=this.data.ignored,shallow=[];
    const scope={roots:[],unobserved:[],files:new Map(),known:this.data.links.map(link=>P.resolve(P.dirname(batch.projectPath),link.folderPath)),
      hidden:path=>Ignore.matches(path,ignored)||shallow.some(root=>P.within(path,root)&&P.key(path)!==P.key(root)&&P.key(P.dirname(path))!==P.key(root))};
    for(const link of this.data.links){
      const scan=batch.scans?.[link.id];
      if(!scan||scan.error)continue;
      for(const file of scan.files||[])scope.files.set(P.key(file.path),Decisions.fileVersion(file));
      // Only a link that was read and planned completely can tell that a file is gone.
      if(link.paused||scan.ignored||(batch.changes||[]).some(c=>c.kind==="bin-missing"&&c.linkId===link.id))continue;
      const root=P.resolve(P.dirname(batch.projectPath),link.folderPath);
      scope.roots.push(root);if(!link.subfolders)shallow.push(root);
      for(const problem of scan.problems||[])if(problem.unobserved)scope.unobserved.push(problem.path);
    }
    const next=Decisions.prune(store,batch.observed,scope);
    if(next===store)return;
    this.data.fileDecisions=next;batch.skipped=Decisions.list(next);
    try{await this.persist();}catch(_){/* Retried after the next full scan. */}
  }
  // SPEC §20.1 API. Remembers a decision for the given changes/warnings of `batch`:
  // "skip" (UI "defer" = Skip this time), "original" (fragmented MP4) or "acknowledged"
  // (a warning). The batch and the current batch are updated in place. Never rejects:
  // a failure is shown as the controller error and returns false.
  async rememberDecisions(batch,items,value) {
    const decision=value==="defer"?"skip":value;
    try{
      if(!["skip","original","acknowledged"].includes(decision))return false;
      if(!await this.context())throw new Error("Choose an import project first.");
      if(batch?.projectPath&&(P.key(batch.projectPath)!==P.key(this.path)||batch.projectId!==this.projectId))throw new Error("The selected import project changed or was reopened. Scan again.");
      const previous=this.data.fileDecisions||{},events=[];let store=previous;
      // A file of a saved link is marked: removing that link later drops the entry (prune).
      const roots=this.data.links.map(link=>P.resolve(P.dirname(this.path),link.folderPath));
      for(const item of [].concat(items||[])){
        const r=Decisions.ref(item);
        if(!r||decision==="original"&&r.kind!=="fragmented")continue;
        store=Decisions.remember(store,r,decision,{message:item.message||"",...(roots.some(root=>P.within(r.path,root))?{linked:true}:{})});
        if(r.kind==="fragmented"&&decision==="skip")for(const label of ["seen","skip"]){const counted=Decisions.countOnce(store,r,label);store=counted.store;if(counted.counted)events.push(label);}
      }
      if(store===previous)return false;
      this.data.fileDecisions=store;
      try{await this.persist();}catch(e){this.data.fileDecisions=previous;throw e;}
      for(const b of new Set([batch,this.batch]))if(b?.changes&&b.projectId===this.projectId)Decisions.applyToBatch(b,store);
      for(const label of events)this.track("recordFragmented",label);
      this.emit();return true;
    }catch(e){this.error=e.message;this.emit();return false;}
  }
  // Skipped (N): [{key,path,kind,decision:"skip"|"acknowledged",at,message}], sorted by path.
  skippedFiles() { return Decisions.list(this.data.fileDecisions); }
  // Ask again for one key, a list of keys, or every skipped entry (no argument). The
  // question returns on the scan that follows immediately (or the next poll when busy).
  async askAgain(keys) {
    if(!await this.context())throw new Error("Choose an import project first.");
    const previous=this.data.fileDecisions||{},next=Decisions.forget(previous,keys===undefined?undefined:[].concat(keys));
    if(next===previous)return false;
    this.data.fileDecisions=next;
    try{await this.persist();}catch(e){this.data.fileDecisions=previous;throw e;}
    if(this.batch)this.batch.skipped=Decisions.list(next);
    this.emit();
    if(!this.busy)await this.scan(undefined,true).catch(e=>{this.error=e.message;this.emit();});
    return true;
  }
  // SPEC §19, §20.3: the 5-second poll while only the main window is open. It reads disk and
  // Premiere like a scan but never shows a running operation, never applies and never takes
  // the busy state, so the window stays usable. The result is dropped when anything else
  // replaced the batch or started meanwhile; it is redrawn only when it differs.
  async refresh() {
    if(this.busy||this.refreshing)return false;
    const before=this.batch,explicit=this.explicit;let batch=null;
    this.refreshing=this.analyze().catch(()=>null);
    try{batch=await this.refreshing;}finally{this.refreshing=null;}
    if(!batch||this.busy||this.batch!==before||this.explicit!==explicit||(this.canRefresh&&!this.canRefresh()))return false;
    // A decision remembered during the read applies to the new batch too.
    Decisions.applyToBatch(batch,this.data.fileDecisions||{});
    this.batch=batch;await this.pruneDecisions(batch);
    const changed=batchSignature(batch)!==batchSignature(before);
    if(changed)this.emit();
    return changed;
  }
  async scan(links,background=false) {
    // An explicit scan waits for a quiet refresh, whose result is then dropped.
    this.explicit++;if(this.refreshing)await this.refreshing;
    if(this.busy) {if(links)throw new Error("Wait for the current sync to finish before analyzing links.");return this.batch;}
    this.begin(links?"Analyze links":"Scan");let failure;
    try { const batch=await this.analyze(links);if(!links){this.batch=batch;await this.pruneDecisions(batch);}this.error=null;return batch; }
    catch(e) { failure=e.message;this.error=e.message; throw e; }
    finally { await this.finish(failure,background); }
  }
  async persist(data=this.data) {
    const path=this.path;
    if(!path)throw new Error("No saved project is open.");
    await this.assertContext(path);
    await Store.save(path,data);
  }
  async acknowledgeMarkerWarnings(batch){
    if(this.busy||!batch||batch!==this.batch||batch.projectId!==this.projectId||P.key(batch.projectPath)!==P.key(this.path))return;
    const previous=this.data.emptyMarkerReceipts;
    const receipts=emptyMarkerReceipts(previous,batch.warnings,batch.inventory);
    if(receipts===previous)return;
    this.busy=true;
    try{
      await this.persist({...this.data,emptyMarkerReceipts:receipts});
      this.data.emptyMarkerReceipts=receipts;
      batch.warnings=batch.warnings.filter(w=>!w.emptyVersion||receipts[w.itemId]!==w.emptyVersion);
    }finally{this.busy=false;this.emit();}
  }
  async apply(batch,selected,decisions={},options={}) {
    this.explicit++;if(this.refreshing)await this.refreshing;
    if(this.busy) throw new Error("A sync is already running.");
    this.begin("Sync");let failure,run,historySaved=false,mutationStarted=false;const completedChanges=[];
    try {
      await this.assertContext(batch.projectPath,batch.projectId);
      // Reanalyze immediately before mutation. A review decision applies only to the reviewed plan.
      const fresh=await this.analyze(batch.links);
      run={time:new Date().toISOString(),trigger:options.trigger||"Sync",project:this.project.name,sequence:this.data.settings.sequenceTarget?.sequenceName,reused:(fresh.reused||[]).filter(r=>r.kind==="file").length};
      const filesOnly=options.filesOnly===true;
      const signature=b=>JSON.stringify([filesOnly?null:b.timeline,b.changes.filter(c=>!filesOnly||!sequenceChange(c)).map(c=>[c.kind,c.path,c.from,c.target,c.itemId,c.file?.size,c.file?.mtime,c.file?.identity,c.source?.path,c.source?.signature,c.source?.revision,c.source?.size,c.source?.mtime,c.source?.identity,c.expected,c.pendingMode,c.entry?.key,c.entry?.attempt,c.entry?.failure,c.checkpoint])]);
      if(signature(fresh)!==signature(batch)) throw new Error("Sources or project changed after analysis. Review the updated batch.");
      // Without a selection Sync applies everything except problems of single paths and
      // self-resolving waits (SPEC §20.2); a decision item still stops it below.
      const chosen=(selected ? fresh.changes.filter(c=>selected.includes(c.id)) : Decisions.unattended(fresh.changes)).filter(c=>!filesOnly||!sequenceChange(c));
      for(const c of chosen) {
        const target=c.kind==="new-folder"?P.dirname(c.path):c.target;
        if(target&&fresh.changes.some(parent=>parent.kind==="new-folder"&&parent!==c&&P.within(target,parent.path)&&!chosen.some(v=>v.id===parent.id)))throw new Error("Select the required parent bin before applying this change: "+c.path);
        if(["append-footage","sequence-review"].includes(c.kind)&&decisions[c.id]!=="keep"&&!c.checkpoint){
          const source=fresh.changes.find(m=>["new-file","fragmented"].includes(m.kind)&&P.key(m.path)===P.key(c.path));
          if(source&&!chosen.some(m=>m.id===source.id))throw new Error("Select and resolve the source import before appending its footage and title: "+c.path);
        }
        if(c.blocking && !(c.kind==="fragmented" && decisions[c.id]==="original") && !(c.kind==="marker-choice"&&["append","replace","skip"].includes(decisions[c.id]))&&!(c.kind==="sequence-review"&&["retry","keep"].includes(decisions[c.id]))) throw new Error("Resolve blocking items before syncing.");
        if(c.file) { const scan=fresh.scans[c.linkId]; if(!scan.files.some(f=>P.key(f.path)===P.key(c.path)&&f.size===c.file.size&&f.mtime===c.file.mtime)) throw new Error("Source changed after analysis."); }
      }
      const skipKeys=new Set(options.skipSequenceKeys||[]);
      for(const key of skipKeys)if(!fresh.changes.some(c=>sequenceChange(c)&&c.entry?.key===key&&!chosen.some(v=>v.id===c.id)))throw new Error("The sequence selection changed. Review the updated batch.");
      // Store links before mutation: if a later import fails, reconciliation can safely recover.
      const previousLinks=this.data.links;
      mutationStarted=true;
      this.data.links=batch.links;
      try { await this.persist(); } catch(e) { this.data.links=previousLinks; throw e; }
      let applied=0;const markerWarnings=[],sequenceWarnings=[];
      // Persist append intent before importing media; a failed/restarted run can
      // still append an item which now exists in the Footage project.
      const intents=filesOnly?[]:fresh.changes.filter(c=>sequenceChange(c)&&!skipKeys.has(c.entry?.key)&&typeof c.entry?.date==="string"&&chosen.some(v=>v.id===c.id||["new-file","fragmented"].includes(v.kind)&&P.key(v.path)===P.key(c.path)));
      const queue=new Map((this.data.sequenceQueue||[]).map(e=>[e.key,e]));
      if(filesOnly||skipKeys.size){
        const skipped=new Set(this.data.sequenceSkipped||[]);
        for(const c of fresh.changes.filter(c=>sequenceChange(c)&&c.entry&&(filesOnly||skipKeys.has(c.entry.key))&&(!fresh.changes.some(m=>["new-file","fragmented"].includes(m.kind)&&P.key(m.path)===P.key(c.path))||chosen.some(m=>["new-file","fragmented"].includes(m.kind)&&P.key(m.path)===P.key(c.path))))){skipped.add(c.entry.key);queue.delete(c.entry.key);}
        this.data.sequenceSkipped=[...skipped];
      }
      for(const c of intents)queue.set(c.entry.key,c.entry);
      this.data.sequenceQueue=[...queue.values()];if(intents.length)await this.persist();
      let completed=0, videosProcessed=0;
      const videoTotal=chosen.filter(change=>willAppend(change,decisions)).length;
      for(const change of chosen) {
        const detail={current:change.path,completed,total:chosen.length};
        const appending=willAppend(change,decisions);
        const timelineProgress=()=>this.progress("Appending to Footage sequence",{current:change.path,completed:videosProcessed,total:videoTotal,unit:"videos"});
        if(appending){
          timelineProgress();
          // An already-resolved host Promise may only enqueue a microtask.
          // Give Premiere/UXP a turn to paint and accept input between clips.
          await new Promise(resolve=>setTimeout(resolve,0));
        }else this.progress("Validating source",detail);
        await this.assertContext(batch.projectPath,batch.projectId);
        if(change.file) await this.scanner.validate(change.file);
        if(change.kind==="append-footage"||change.kind==="sequence-review"){
          if(!appending)this.progress("Checking Footage sequence",detail);
          const Sequence=require("./host/sequence"),entry=queue.get(change.entry.key)||change.entry;
          try{if(change.checkpoint){
            if(!(await Sequence.readReceipts(entry.target)).imports.some(r=>r.key===entry.key))throw new Error("The completed sequence receipt changed. Scan again.");
          }
          else if(decisions[change.id]==="keep")await Sequence.keep(entry);
          else{
            if(decisions[change.id]==="retry"){delete entry.attempt;delete entry.failure;}
            const inv=await H.inventory(this.project),matches=inv.clips.filter(c=>P.key(c.mediaPath)===P.key(entry.path));
            if(matches.length!==1)throw new Error("The sequence source was not found uniquely after import. Scan again: "+entry.path);
            await Sequence.apply(entry,inv.handles.get(matches[0].id),async()=>{this.data.sequenceQueue=[...queue.values()];await this.persist();});
          }
          queue.delete(entry.key);this.data.sequenceQueue=[...queue.values()];
          this.data.sequenceObserved=[...(this.data.sequenceObserved||[]).filter(e=>e.key!==entry.key),{key:entry.key,path:entry.path,date:entry.date,target:entry.target}];
          await this.persist();applied++;
          if(!change.checkpoint&&decisions[change.id]!=="keep"){const source=completedChanges.find(c=>P.key(c.path)===P.key(change.path)&&["new-file","fragmented"].includes(c.kind));if(source)source.timeline=true;else completedChanges.push({kind:"sequence-review",path:change.path,timeline:true});}
          }catch(e){
            await this.assertContext(batch.projectPath,batch.projectId);
            entry.failure=e.message;queue.set(entry.key,entry);this.data.sequenceQueue=[...queue.values()];await this.persist();
            sequenceWarnings.push({path:entry.path,message:e.message});this.warn("Media imported; sequence append needs review: "+e.message,entry.path,"timeline");
          }
          if(appending){videosProcessed++;timelineProgress();}
          completed++;continue;
        }
        if(change.kind==="clip-markers"||change.kind==="marker-choice") {
          this.progress("Applying source clip markers",detail);
          try {
            const inv=await H.inventory(this.project),matches=inv.clips.filter(c=>P.key(c.mediaPath)===P.key(change.path));
            if(matches.length!==1){completed++;continue;} // Media may have been left unselected in Review.
            const itemId=matches[0].id,item=inv.handles.get(itemId),source=await this.scanner.txt(change.source.path);
            if(source.error)throw new Error(source.error);
            if(source.signature!==change.source.signature||source.identity!==change.source.identity||source.size!==change.source.size||source.mtime!==change.source.mtime)throw new Error("Marker TXT changed after review. Scan again.");
            await this.scanner.validate(source);
            // Durable observation precedes every marker attempt. If the project
            // was not saved or its receipt was undone, future Sync must ask.
            this.data.markerObserved??={};this.data.markerObserved[itemId]={attempt:{path:source.path,signature:source.signature,revision:change.source.revision||0}};
            await this.persist();
            const result=await Markers.apply(this.project,item,{...source,revision:change.source.revision},decisions[change.id]||"append",change.expected);
            this.data.markerObserved??={};this.data.markerObserved[itemId]=result.ledger;
            if(this.data.markerSources?.[P.key(change.path)]) {this.data.markerSources[itemId]=this.data.markerSources[P.key(change.path)];delete this.data.markerSources[P.key(change.path)];}
            applied+=result.added;await this.persist();if(result.added)completedChanges.push({kind:"clip-markers",path:change.path,txtPath:change.source.path,markers:result.added});
          }catch(e){
            await this.assertContext(batch.projectPath,batch.projectId);
            this.data.fileDecisions={...(this.data.fileDecisions||{}),[Decisions.key("marker-failure",change.path)]:{kind:"marker-failure",path:P.clean(change.path),version:JSON.stringify([change.source.signature,change.source.revision]),decision:"failed",at:new Date().toISOString(),message:e.message}};
            markerWarnings.push({path:change.path,txtPath:change.source.path,message:e.message});
            this.warn(e.message,change.source.path,"marker-txt");
          }
          completed++;
          continue;
        }
        this.progress("Checking project before change",detail);
        const before=["new-file","fragmented"].includes(change.kind)?null:await H.inventory(this.project);
        this.progress(change.kind==="new-folder"?"Creating bins":"Updating Premiere",detail);
        const verified=await H.applyChange(this.project,change,before,(phase,current)=>this.progress(phase,{...detail,current})); applied++;
        completedChanges.push({kind:change.kind,path:change.path,from:change.from});
        // Checkpoint verified mappings after each action so a later failure remains recoverable.
        this.progress("Saving verified progress",detail);
        this.checkpoint(fresh,verified||await H.inventory(this.project)); await this.persist();
        this.progress("Changes applied",{...detail,completed:++completed});
      }
      this.progress("Final project verification",{completed:chosen.length,total:chosen.length});
      const after=await H.inventory(this.project);
      this.checkpoint(fresh,after);
      // A deferred or failed import has no verified clip for its empty TXT.
      const receipts=emptyMarkerReceipts(this.data.emptyMarkerReceipts,fresh.warnings,after);
      fresh.fragmentedEvents=this.countFragmented(fresh,completedChanges);
      this.data.history.unshift({...run,count:countChanges(completedChanges),changes:completedChanges,duration:Date.now()-this.operation.startedAt,status:"completed",message:applied?"Sync completed":fresh.changes.length?"No changes applied":"Everything is up to date"});historySaved=true;
      this.data.history=this.data.history.slice(0,30);
      await this.persist(receipts===this.data.emptyMarkerReceipts?this.data:{...this.data,emptyMarkerReceipts:receipts});
      if(receipts)this.data.emptyMarkerReceipts=receipts;
      this.error=null; this.batch=await this.analyze();
      this.progress("Sync finished",{completed:chosen.length,total:chosen.length});
      this.recordSyncStats(fresh,completedChanges,options,Date.now()-this.operation.startedAt);
    } catch(e) { failure=e.message;this.error=e.message;if(!historySaved&&this.path){this.data.history.unshift({...run,time:run?.time||new Date().toISOString(),count:countChanges(completedChanges),changes:completedChanges,duration:Date.now()-this.operation.startedAt,status:"failed",error:e.message,errorPath:this.operation.current,stage:this.operation.phase,message:"Sync failed"});this.data.history=this.data.history.slice(0,30);if(mutationStarted)try{await this.persist();}catch(_){/* Preserve the original failure. */}}throw e; }
    finally { await this.finish(failure); }
  }
  async chooseMarkers(entry,path) {
    if(this.busy)throw new Error("Wait for the current sync to finish.");
    if(entry.projectPath)await this.assertContext(entry.projectPath,entry.projectId);
    await this.context();this.data.markerSources??={};
    this.data.markerSources[entry.itemId||P.key(entry.path)]={path:P.clean(path),revision:Date.now()};
    const store=this.data.fileDecisions;
    if(store)this.data.fileDecisions=Decisions.forget(store,[Decisions.key("marker-failure",entry.path),Decisions.key("marker-txt",entry.path)]);
    await this.persist();
  }
  // Statistics: a fragmented MP4 is counted as seen, imported or skipped once per file
  // version, not on every Sync that finds it still waiting (SPEC §20.7).
  countFragmented(fresh,completedChanges) {
    const events=[];
    try{
      const imported=new Set(completedChanges.filter(c=>["new-file","fragmented"].includes(c.kind)).map(c=>P.key(c.path)));
      let store=this.data.fileDecisions||{};
      for(const c of fresh.changes)if(c.kind==="fragmented"){
        const r=Decisions.ref(c);
        for(const label of ["seen",imported.has(P.key(c.path))?"original":"skip"]){const counted=Decisions.countOnce(store,r,label);store=counted.store;if(counted.counted)events.push(label);}
      }
      if(events.length)this.data.fileDecisions=store;
    }catch(_){return [];/* Statistics never affect Sync. */}
    return events;
  }
  checkpoint(plan,after) {
    const owners=new Map();
    const clipsByPath = groupBy(after.clips, clip => P.key(clip.mediaPath));
    const binsByPath = groupBy(after.bins, bin => bin.path);
    for(const link of this.data.links) {
      // The same lookup as the planner: a bin found by path only when the plan used it.
      const found=LinkBins.resolve(link,after.bins,{links:this.data.links}),fix=plan.binFixes?.[link.id];
      const root=found.by==="id"||found.by==="saved"?found.bin:found.by==="path"&&fix?.binId===found.bin.id?found.bin:null;
      if(root) { link.binId=root.id; link.binPath=root.path; }
      const proposed=plan.next[link.id]; if(!proposed) continue;
      const old=this.data.records[link.id]||{files:[],dirs:[]};
      const files=new Map(old.files.filter(f=>f.itemId).map(f=>[f.itemId,f]));
      const dirs=new Map(old.dirs.filter(d=>d.binId).map(d=>[d.binId,d]));
      for(const f of proposed.files) {
        const matches=clipsByPath.get(P.key(f.path));
        if(matches?.length===1) { files.set(matches[0].id,{...f,itemId:matches[0].id}); owners.set(matches[0].id,link.id); }
      }
      for(const d of proposed.dirs) {
        const matches=binsByPath.get(d.binPath);
        if(matches?.length===1) dirs.set(matches[0].id,{...d,binId:matches[0].id});
      }
      this.data.records[link.id]={files:[...files.values()],dirs:[...dirs.values()]};
    }
    for(const [linkId,record] of Object.entries(this.data.records)) record.files=record.files.filter(f=>!owners.has(f.itemId)||owners.get(f.itemId)===linkId);
  }
  async diagnostics() {
    await Store.diagnostic({time:new Date().toISOString(),ticks:this.ticks,visible:this.visible,projectPath:this.path,busy:this.busy,operation:this.operation,error:this.error,links:this.data.links,batch:this.batch && {changes:this.batch.changes,reused:this.batch.reused,warnings:this.batch.warnings,media:this.batch.media},inventory:this.batch && {bins:this.batch.inventory.bins,clips:this.batch.inventory.clips},scans:this.batch?.scans});
  }
  start() {
    if(this.timer) return;
    this.track("maybeSend");
    this.timer=setInterval(async()=>{
      this.ticks++;
      if(this.busy) return;
      // Only the main window open: refresh its data quietly, never apply (SPEC §19, §20.3).
      if(this.dialogOpen) { if(this.canRefresh?.()) await this.refresh().catch(()=>{}); return; }
      // A problem of one path does not hold back the rest; a decision item does (SPEC §6, §20.2).
      // An open fragmented MP4 and a missing link bin wait alone (SPEC §6 2026-12-09, §20.2).
      try { await this.scan(undefined,true); const ready=this.data.settings.mode==="AUTO" && this.batch && !this.batch.autoWaits ? Decisions.automatic(this.batch.changes) : []; if(ready.length) await this.apply(this.batch,ready.map(c=>c.id),{}, {trigger:"Automatic sync"}); }
      catch(e) { this.error=e.message; this.emit(); }
    },5000);
  }
  stop() { if(this.timer) clearInterval(this.timer); this.timer=null; }
}
module.exports={Controller};
