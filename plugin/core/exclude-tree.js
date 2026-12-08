"use strict";
// SPEC §8 «Exclude subfolders», §20.3: the Exclude window shows folders and files in one
// alphabetical tree. The tree is the Links tree (link-tree.js) built from the folder summary,
// which already listed every folder: no extra disk reads. Rows exist only for open branches.
const P=require("./paths"),LinkTree=require("./link-tree"),Ignore=require("./ignore");
const inside=(path,root)=>P.key(path)!==P.key(root)&&P.within(path,root);
const plural=(n,word)=>n+" "+word+(n===1?"":"s");
// What the window edits: folder and file rules strictly inside the link folder.
// folders: Set of paths (as before); files: Map key → path.
function selection(rules,root) {
  const own=(rules||[]).filter(r=>inside(r.path,root));
  return {folders:new Set(own.filter(r=>r.kind==="folder").map(r=>r.path)),files:new Map(own.filter(r=>r.kind==="file").map(r=>[P.key(r.path),P.clean(r.path)]))};
}
// Checking a folder syncs its whole branch of folders; unchecking it covers its subfolders.
// File choices are separate: a file excluded inside an excluded folder keeps its own rule.
function setFolder(sel,path,checked) {
  for(const p of [...sel.folders])if(checked?P.within(path,p)||P.within(p,path):P.within(p,path))sel.folders.delete(p);
  if(!checked)sel.folders.add(path);
}
function setFile(sel,path,checked) {
  if(checked)sel.files.delete(P.key(path));else sel.files.set(P.key(path),P.clean(path));
}
// Rules this window does not edit still hide a path (an ignored link root, its ancestors).
function others(rules,root) {return (rules||[]).filter(r=>!inside(r.path,root));}
// "covered": an excluded folder above (or an outside rule) hides the path, so its own
// checkbox cannot bring it back.
function state(sel,path,folder,outside=[]) {
  const covered=[...sel.folders].some(p=>folder?P.within(path,p)&&P.key(p)!==P.key(path):P.within(path,p))||Ignore.matches(path,outside);
  const own=folder?sel.folders.has(path)||[...sel.folders].some(p=>P.key(p)===P.key(path)):sel.files.has(P.key(path));
  return {excluded:own||covered,covered,own};
}
// Folder summary nodes → {tree, info}. info: key → summary node (folder) or entry (file).
function summaryTree(root,nodes=[]) {
  const dirs=[],files=[],info=new Map();
  for(const n of nodes){
    info.set(P.key(n.path),n);
    if(n.depth>0)dirs.push({path:n.path});
    for(const f of n.entries||[]){files.push({path:f.path});info.set(P.key(f.path),f);}
  }
  return {tree:LinkTree.buildLinkTree({root,scan:{root,dirs,files}}),info};
}
// Rows to draw. Without a filter: the open part of the tree (Links tree rules, sorted, at
// most `limit` files per folder, then a "more" row); a folder opened before the summary
// listed it gets a "loading" row. With a filter: folders whose path below the link folder
// matches and files whose name matches, among what the summary has listed so far.
function rows({tree,info},view,query="",{limit=200,matches=300}={}) {
  const q=String(query||"").trim().toLowerCase();
  if(!q){
    const out=[];
    for(const row of LinkTree.visibleRows(tree,view,{limit})){
      out.push(row);
      const node=row.node;
      if(row.type==="folder"&&LinkTree.isOpen(node,view)&&!node.children.length&&!node.files.length&&info.get(node.key)?.listed===false)out.push({type:"loading",node,depth:row.depth+1});
    }
    return {rows:out,total:out.length,filtered:false};
  }
  const out=[],root=tree.root.path;let total=0;
  const walk=(node,depth)=>{
    for(const child of node.children){
      if(P.relative(root,child.path).toLowerCase().includes(q)){total++;if(out.length<matches)out.push({type:"folder",node:child,depth});}
      walk(child,depth+1);
    }
    for(const f of node.files)if(f.name.toLowerCase().includes(q)){total++;if(out.length<matches)out.push({type:"file",node:f,depth});}
  };
  walk(tree.root,0);
  return {rows:out,total,filtered:true};
}
// A folder row has an arrow when it has something inside or is not listed yet.
function canOpen(node,info) {return Boolean(node.children.length||node.files.length||info.get(node.key)?.listed===false);}
// What Save would leave unsynced: excluded folders (the top ones) plus excluded files outside
// them. Sizes are the ones the summary read; a folder still being counted makes it incomplete.
function totals(sel,info) {
  const folders=[...sel.folders],top=folders.filter(p=>!folders.some(o=>P.key(o)!==P.key(p)&&P.within(p,o)));
  let media=0,size=0,complete=true;
  for(const p of top){const n=info.get(P.key(p));if(!n)continue;if(!n.complete){complete=false;continue;}media+=n.files;size+=n.size;}
  for(const [key,path] of sel.files){if(top.some(f=>P.within(path,f)))continue;const f=info.get(key);if(f){media++;size+=Number(f.size)||0;}}
  return {folders:sel.folders.size,files:sel.files.size,media,size,complete};
}
// "2 folders, 3 files excluded"; "" when nothing is excluded.
function label(folders,files) {
  const parts=[];if(folders)parts.push(plural(folders,"folder"));if(files)parts.push(plural(files,"file"));
  return parts.length?parts.join(", ")+" excluded":"";
}
// Label of a Links row: the rules made in this window for that link.
function linkLabel(rules,linkId) {
  const own=(rules||[]).filter(r=>r.linkId===linkId&&r.origin==="excluded");
  return label(own.filter(r=>r.kind==="folder").length,own.filter(r=>r.kind==="file").length);
}
module.exports={selection,setFolder,setFile,others,state,summaryTree,rows,canOpen,totals,label,linkLabel};
