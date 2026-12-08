"use strict";
// SPEC §20.2: which Premiere bin a link points to. The saved bin id wins. When no bin has
// that id any more, the saved bin path is tried with the leniency of file paths (case,
// Unicode NFC, spaces around names), but only when exactly one bin matches, no other link
// uses it and using it moves no clip of this link out of another bin. Anything else is
// `Bin missing`: the user chooses a bin or has it created again.
const P=require("./paths");
const part=s=>String(s??"").normalize("NFC").trim().toLowerCase();
const pathKey=path=>P.clean(path).split("/").map(part).filter(Boolean).join("/");
// True when bin path `child` is `parent` or inside it ("" is the project root).
function inside(child,parent) { const c=pathKey(child),p=pathKey(parent);return !p||c===p||c.startsWith(p+"/"); }
const MESSAGES={
  missing:"The linked bin is no longer in the project. Choose a bin or create it again.",
  ambiguous:"More than one bin matches the saved path. Choose the right bin.",
  taken:"The bin at the saved path is used by another link. Choose a bin.",
  moves:"A bin with the saved path exists, but using it would move clips of this link out of other bins. Choose a bin."
};
// Returns {bin, path, by, reason}:
//   by "id"    — the saved id was found;
//   by "path"  — found by the saved path: the caller stores bin.id in the link;
//   by "saved" — the link has no id yet: its path is used as is (bin = the exact match, if one);
//   by null    — Bin missing, `reason` is missing | ambiguous | taken | moves.
// `safe(bin)` (optional) vetoes a bin found by path.
function resolve(link,bins=[],{links=[],safe}={}) {
  if(!link?.binId){const exact=bins.filter(b=>b.path===(link?.binPath||""));return {bin:exact.length===1?exact[0]:null,path:link?.binPath||"",by:"saved"};}
  const byId=bins.find(b=>b.id===link.binId);
  if(byId)return {bin:byId,path:byId.path,by:"id"};
  const key=pathKey(link.binPath),missing=reason=>({bin:null,path:link.binPath||"",by:null,reason});
  const found=key?bins.filter(b=>pathKey(b.path)===key):[];
  if(!found.length)return missing("missing");
  if(found.length>1)return missing("ambiguous");
  const bin=found[0],ids=new Set(bins.map(b=>b.id));
  // Another link (paused ones too) owns this bin by id, or also lost its bin at the same path.
  const taken=links.some(o=>o.id!==link.id&&(o.binId===bin.id||(!o.binId||!ids.has(o.binId))&&pathKey(o.binPath)===key));
  if(taken)return missing("taken");
  if(safe&&!safe(bin))return missing("moves");
  return {bin,path:bin.path,by:"path"};
}
const message=reason=>MESSAGES[reason]||MESSAGES.missing;
// A new bin can be created at the saved path only when no bin is there.
const canCreate=reason=>reason==="missing";
// The Bin missing change of a link in an analyzed batch, or undefined.
function missingOf(batch,linkId) { return (batch?.changes||[]).find(c=>c.kind==="bin-missing"&&c.linkId===linkId); }
module.exports={resolve,pathKey,inside,message,canCreate,missingOf,MESSAGES};
