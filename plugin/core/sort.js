"use strict";
// SPEC §20.3: one alphabetical order for every list and tree — natural (2 before 10),
// case-insensitive, folders before files. Self-contained on purpose: the UXP runtime's
// Intl/ICU collation options are not relied on, so Premiere and Node sort the same way.
const P=require("./paths");
const digit=ch=>ch>="0"&&ch<="9";
// Natural, case-insensitive text order: runs of digits compare as numbers, everything else
// character by character. Ties (only case or leading zeros differ) fall back to a plain
// comparison, so the order never depends on input order.
function compareText(a,b) {
  const x=String(a??""),y=String(b??""),xl=x.toLowerCase(),yl=y.toLowerCase();
  let i=0,j=0;
  while(i<xl.length&&j<yl.length){
    if(digit(xl[i])&&digit(yl[j])){
      let ie=i,je=j;while(ie<xl.length&&digit(xl[ie]))ie++;while(je<yl.length&&digit(yl[je]))je++;
      const p=xl.slice(i,ie).replace(/^0+(?=\d)/,""),q=yl.slice(j,je).replace(/^0+(?=\d)/,"");
      if(p.length!==q.length)return p.length<q.length?-1:1;
      if(p!==q)return p<q?-1:1;
      i=ie;j=je;continue;
    }
    if(xl[i]!==yl[j])return xl[i]<yl[j]?-1:1;
    i++;j++;
  }
  if(i<xl.length||j<yl.length)return i<xl.length?1:-1;
  return x<y?-1:x>y?1:0;
}
// Entries of one folder level: {name, folder:true|false}. Folders first, then by name.
function compareEntries(a,b) {
  return Number(Boolean(b?.folder))-Number(Boolean(a?.folder))||compareText(a?.name,b?.name);
}
const parts=path=>P.clean(path||"").split("/").filter(Boolean);
// Full paths as a tree reads them: at the first level where they differ, a folder (a path
// that continues below that level) comes before a file; a folder comes before its contents.
function comparePaths(a,b) {return compareTree({path:a},{path:b});}
// Same order for {path, folder}: `folder:true` marks a path that is itself a folder (an
// ignore rule of a folder), so it sorts with the folders of its level.
function compareTree(a,b) {
  const x=parts(a?.path),y=parts(b?.path),n=Math.min(x.length,y.length);
  for(let i=0;i<n;i++){
    const order=compareText(x[i],y[i]);
    if(order===0)continue;
    const xf=i<x.length-1||Boolean(a.folder),yf=i<y.length-1||Boolean(b.folder);
    if(xf!==yf)return xf?-1:1;
    return order;
  }
  return x.length===y.length?0:x.length<y.length?-1:1;
}
// Paths where every level is a container (Premiere bin paths): level by level, a parent
// before its contents. "" (Project root) comes first.
function compareLevels(a,b) {
  const x=parts(a),y=parts(b),n=Math.min(x.length,y.length);
  for(let i=0;i<n;i++){const order=compareText(x[i],y[i]);if(order)return order;}
  return x.length-y.length;
}
// Sorted copy of `list` by `key(item)` with `compare` (compareText by default).
function sortBy(list,key=v=>v,compare=compareText) {
  return [...(list||[])].sort((a,b)=>compare(key(a),key(b)));
}
module.exports={compareText,compareEntries,comparePaths,compareTree,compareLevels,sortBy};
