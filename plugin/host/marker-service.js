"use strict";
const P=require("../core/paths"),Core=require("../core/markers"),State=require("./marker-state"),Markers=require("./markers"),Import=require("./marker-import"),Ignore=require("../core/ignore");
const {groupBy}=require("../core/planner");
// SPEC §20.1: a TXT problem is remembered per version of the TXT and of its video, so
// "acknowledged" stays until either changes. A TXT still being written is never asked.
const fileStamp=f=>f?[Number(f.size)||0,Number(f.mtime)||0,f.identity||""].join(":"):"";
const txtVersion=(source,entry)=>JSON.stringify([P.key(source?.path||""),fileStamp(source),fileStamp(entry.file)]);
const problem=(entry,source,message,version=txtVersion(source,entry))=>({path:entry.path,txtPath:source?.path,message,...(source?.transient?{transient:true}:{decision:{kind:"marker-txt",path:entry.path,version}})});
async function analyze({inventory,scans,plan,data,scanner,onProgress}) {
  const media=new Map(),warnings=[],changes=[];
  const clipsByPath=groupBy(inventory.clips,clip=>P.key(clip.mediaPath));
  for(const [linkId,scan] of Object.entries(scans))for(const file of scan.files) {
    const key=P.key(file.path), matches=clipsByPath.get(key);
    const clip=matches?.length===1?matches[0]:null;
    media.set(key,{path:file.path,name:clip?.name??null,itemId:clip?.id??null,file,linkId,txts:scan.txts||[]});
  }
  for(const clip of inventory.clips)if(!media.has(P.key(clip.mediaPath)))media.set(P.key(clip.mediaPath),{path:clip.mediaPath,name:clip.name,itemId:clip.id,txts:[]});
  for(const [key,entry] of media)if(Ignore.matches(entry.path,data.ignored))media.delete(key);
  let completed=0;
  for(const entry of media.values()) {
    onProgress?.({current:entry.path,completed:completed++,total:media.size});
    const manual=data.markerSources?.[entry.itemId]||data.markerSources?.[P.key(entry.path)];
    if(manual&&Ignore.matches(manual.path,data.ignored))continue;
    let source;
    if(manual)source={...await scanner.txt(manual.path),revision:manual.revision};
    else if(data.settings.autoMarkers!==false) {
      const matches=Core.candidates(entry.path,entry.txts);
      if(matches.length>1){entry.markerIssue="Multiple matching TXT files. Choose a marker TXT manually.";warnings.push({...entry,message:entry.markerIssue,decision:{kind:"marker-txt",path:entry.path,version:JSON.stringify([matches.map(t=>[P.key(t.path),fileStamp(t)]).sort(),fileStamp(entry.file)])}});continue;}
      source=matches[0];
    }
    if(!source)continue;
    entry.markerSource=source;
    if(source.error){
      const warning=source.empty?{path:entry.path,txtPath:source.path,message:source.error}:problem(entry,source,source.error);
      if(source.empty){
        warning.emptyVersion=JSON.stringify([P.key(source.path),source.stamp,source.revision||0]);
        warning.itemId=entry.itemId;
        if(entry.itemId&&data.emptyMarkerReceipts?.[entry.itemId]===warning.emptyVersion)continue;
      }
      entry.markerIssue=source.error;
      warnings.push(warning);
      continue;
    }
    // A source blocked by media/folder reconciliation cannot receive clip markers yet.
    if(plan.changes.some(c=>c.blocking&&P.key(c.path)===P.key(entry.path)))continue;
    let ledger={version:1,imports:[]},expected=null;
    if(entry.itemId)try{
      const item=inventory.handles.get(entry.itemId);ledger=(await State.read(item)).ledger;
      const timing=await State.timing(item),bad=source.markers.find(m=>m.seconds>=timing.duration);
      if(bad)throw new Error("Line "+bad.line+": time "+bad.seconds+"s is outside the source duration ("+timing.duration+"s).");
    }catch(e){entry.markerIssue=e.message;warnings.push(problem(entry,source,e.message));continue;}
    const key=P.key(source.path),revision=source.revision||0;
    const last=ledger.imports[ledger.imports.length-1],done=last&&last.sourceKey===key&&last.signature===source.signature&&last.revision===revision;
    if(done&&!ledger.pending){entry.markerState="applied";continue;}
    // An unchanged completed TXT has no pending mutation. Avoid enumerating
    // every native marker on every poll; fresh receipts still detect Undo/reopen.
    if(entry.itemId)try{expected=Import.stamp(await Markers.read(inventory.handles.get(entry.itemId)));}
    catch(e){entry.markerIssue=e.message;warnings.push(problem(entry,source,e.message));continue;}
    const observed=data.markerObserved?.[entry.itemId];
    const choice=Boolean(ledger.pending||ledger.imports.length||observed);
    entry.markerState=choice?"review":"pending";
    changes.push({kind:choice?"marker-choice":"clip-markers",path:entry.path,itemId:entry.itemId,linkId:entry.linkId,source,file:entry.file,expected,blocking:choice,pendingMode:ledger.pending?.mode,message:ledger.pending?"An interrupted or undone marker import needs review.":choice?"Choose Replace, Add to existing, or Skip TXT. Replace removes all markers on this source clip.":source.markers.length+" markers from "+P.basename(source.path)});
  }
  onProgress?.({completed:media.size,total:media.size});
  return {media:[...media.values()],warnings,changes};
}
module.exports={analyze,apply:Import.apply};
