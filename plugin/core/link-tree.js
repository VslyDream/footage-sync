"use strict";
// SPEC §20.3: a Links row expands into the subfolders and files of its link. The tree is
// built only from what is already known — the last scan of the link, the current batch,
// remembered decisions and ignore rules. No disk access, no file sizes.
const P=require("./paths"),Sort=require("./sort"),V=require("./changes-view"),Decisions=require("./file-decisions");
const LABELS={"conflict":"Conflict","marker-choice":"Marker TXT changed","sequence-review":"Timeline append","sequence-error":"Timeline problem"};
const problemLabel=kind=>LABELS[kind]||V.problemLabel(kind);
// Problems whose answer is remembered from any row (Skip, Import original, Got it).
const ROW_DECISIONS=["fragmented",...Decisions.PATH_PROBLEMS];
const LINK_STATES=["unavailable","bin-missing"];
function emptyCounts(){return {pending:0,problems:0,skipped:0,ignored:0,files:0};}
// {root, scan, changes, warnings, sequenceWarnings, skipped, ignored, linkId} → tree.
// Folder: {key,path,name,folder:true,children,files,problems,skips,ignored,counts,state}.
// File: {key,path,name,folder:false,state,problems,pending,skip,ignored}.
// A problem entry: {kind,label,message,change|warning}.
function buildLinkTree({root,scan,changes=[],warnings=[],sequenceWarnings=[],skipped=[],ignored=[],linkId=null}={}) {
  root=P.clean(root||scan?.root||"");const rootKey=P.key(root);
  const make=(path,parent)=>({key:P.key(path),path:P.clean(path),name:P.basename(path)||P.clean(path),folder:true,parent,children:[],files:[],problems:[],skips:[],ignored:null,counts:emptyCounts(),state:"quiet"});
  const top=make(root,null),folders=new Map([[rootKey,top]]),files=new Map();
  const inside=path=>Boolean(path)&&P.isAbsolute(path)&&P.within(path,root);
  const folder=path=>{
    const key=P.key(path);let node=folders.get(key);if(node)return node;
    if(key===rootKey||!inside(path))return top;
    const parent=folder(P.dirname(path));
    node=make(path,parent);folders.set(key,node);parent.children.push(node);return node;
  };
  const file=path=>{
    const key=P.key(path);let node=files.get(key);if(node)return node;
    const parent=folder(P.dirname(path));
    node={key,path:P.clean(path),name:P.basename(path),folder:false,parent,state:"synced",problems:[],pending:[],skip:null,ignored:null};
    files.set(key,node);parent.files.push(node);return node;
  };
  // A path problem may be about a folder the scanner could not read: attach it to that folder.
  const target=path=>folders.has(P.key(path))&&!files.has(P.key(path))?folders.get(P.key(path)):file(path);
  for(const dir of scan?.dirs||[]){const path=dir.path||P.join(root,dir.rel);if(inside(path))folder(path);}
  for(const f of scan?.files||[])if(inside(f.path))file(f.path);
  // Ignore rules of this link. A rule under an ignored folder is covered by that folder.
  const rules=(ignored||[]).filter(r=>inside(r.path)&&P.key(r.path)!==rootKey);
  for(const rule of rules){
    if(rules.some(o=>o!==rule&&o.kind==="folder"&&P.key(o.path)!==P.key(rule.path)&&P.within(rule.path,o.path)))continue;
    if(rule.kind==="folder")folder(rule.path).ignored=rule;else file(rule.path).ignored=rule;
  }
  for(const c of changes||[]){
    if(linkId&&c.linkId&&c.linkId!==linkId)continue;
    if(LINK_STATES.includes(c.kind))continue;
    const problem=V.needs(c)&&!c.transient;
    if(!inside(c.path)){
      // A bin conflict of this link has no file on disk: shown at the top of the tree.
      if(problem&&c.linkId===linkId&&linkId)top.problems.push({kind:c.kind,label:problemLabel(c.kind),message:c.message||c.path,change:c});
      continue;
    }
    if(problem){const node=c.kind==="scan-slow"?folder(c.path):target(c.path);node.problems.push({kind:c.kind,label:problemLabel(c.kind),message:c.message||"",change:c});continue;}
    // Bins and the timeline follow their files; they are not separate rows of the tree.
    if(V.timeline(c)||["new-folder","folder-move"].includes(c.kind))continue;
    const node=files.get(P.key(c.path))||(folders.has(P.key(c.path))?null:file(c.path));
    if(node)node.pending.push(c);
  }
  const warn=(list,kind)=>{for(const w of list||[]){
    if(w.transient)continue;
    const path=inside(w.path)?w.path:inside(w.txtPath)?w.txtPath:null;
    if(path)file(path).problems.push({kind,label:problemLabel(kind),message:w.message||"",warning:w});
  }};
  warn(warnings,"marker-txt");warn(sequenceWarnings,"folder-date");
  for(const s of skipped||[]){
    if(!inside(s.path))continue;
    const node=target(s.path);
    if(node.folder)node.skips.push(s);else if(!node.skip||s.decision==="skip")node.skip=s;
  }
  // Counts of every subtree, children before parents; then one alphabetical order (§20.3).
  const order=[];const stack=[top];
  while(stack.length){const node=stack.pop();order.push(node);for(const child of node.children)stack.push(child);}
  for(let i=order.length-1;i>=0;i--){
    const node=order[i],counts=node.counts;
    node.children.sort((a,b)=>Sort.compareText(a.name,b.name)||Sort.comparePaths(a.path,b.path));
    node.files.sort((a,b)=>Sort.compareText(a.name,b.name)||Sort.comparePaths(a.path,b.path));
    for(const f of node.files){
      f.state=f.ignored?"ignored":f.problems.length?"problem":f.pending.length?"pending":f.skip?"skipped":"synced";
      counts.files++;
      if(f.state==="ignored")counts.ignored++;else if(f.state==="problem")counts.problems++;else if(f.state==="pending")counts.pending++;else if(f.state==="skipped")counts.skipped++;
    }
    counts.problems+=node.problems.length;counts.skipped+=node.skips.length;if(node.ignored)counts.ignored++;
    for(const child of node.children)for(const k of Object.keys(counts))counts[k]+=child.counts[k];
    node.state=node.ignored?"ignored":counts.problems?"problem":counts.pending?"pending":"quiet";
  }
  return {root:top,counts:top.counts,folders:folders.size,files:files.size};
}
// Expansion of one link tree. A branch that leads to a problem is open until the user
// closes it; every other branch is closed until the user opens it.
function isOpen(node,state={}) {
  if(state.collapsed?.has(node.key))return false;
  if(state.expanded?.has(node.key))return true;
  return node.counts.problems>0;
}
function toggle(node,state) {
  const open=isOpen(node,state);
  state.expanded.delete(node.key);state.collapsed.delete(node.key);
  if(open!==(node.counts.problems>0))return;
  (open?state.collapsed:state.expanded).add(node.key);
}
// Rows to draw for the open part of the tree only: closed branches cost nothing.
// {type:"folder"|"file"|"problem"|"more", node, depth, entry?, hidden?}
function visibleRows(tree,state={},{problemsOnly=false,limit=200}={}) {
  const rows=[],only=problemsOnly&&tree.counts.problems>0;
  const walk=(node,depth)=>{
    for(const entry of node.problems)rows.push({type:"problem",node,entry,depth});
    for(const child of node.children){
      if(only&&!child.counts.problems)continue;
      rows.push({type:"folder",node:child,depth});
      if(!child.ignored&&isOpen(child,state))walk(child,depth+1);
    }
    const list=only?node.files.filter(f=>f.state==="problem"):node.files;
    const all=state.more?.has(node.key),shown=all?list:list.slice(0,limit);
    for(const f of shown)rows.push({type:"file",node:f,depth});
    if(shown.length<list.length)rows.push({type:"more",node,depth,hidden:list.length-shown.length,total:list.length});
  };
  walk(tree.root,0);
  return rows;
}
function treeState(){return {expanded:new Set(),collapsed:new Set(),more:new Set(),problemsOnly:false};}
module.exports={buildLinkTree,visibleRows,isOpen,toggle,treeState,problemLabel,ROW_DECISIONS};
