import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {posix} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url));
const root=resolve(here,'../..');
const web=resolve(here,'../app/web');
const blob=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
const json=name=>JSON.parse(readFileSync(resolve(here,name),'utf8'));

export function interfaceSourceEntries(){
  const entries=[];
  for(const [source,item] of Object.entries(json('volna-interface-source-contract.json').files))
    entries.push({source,...item});
  const banners=json('volna-banner-source-manifest.json').git_blobs;
  for(const [name,git_blob] of Object.entries(banners))
    entries.push({source:name,git_blob,target:'assets/'+name,mode:'copy'});
  for(const [manifest,prefix] of [
    ['volna-winter-source-manifest.json','assets/'],
    ['volna-winter-campaign-manifest.json','assets/winter/'],
    ['volna-pwa-source-manifest.json','assets/'],
  ]){
    for(const [name,item] of Object.entries(json(manifest).files))
      entries.push({source:item.source,git_blob:item.git_blob,target:prefix+name,mode:'copy'});
  }
  return entries;
}

// Adapted modules require a separate behavioural review when their source
// changes. Copy entries also verify the exact bytes served by the RU site.
export function compareInterfaceInventory(entries,sourceBlobs,readTarget){
  const findings=[];
  for(const item of entries){
    const actual=sourceBlobs.get(item.source);
    if(actual!==item.git_blob) findings.push({source:item.source,reason:actual?'source_changed':'source_missing'});
    if(item.mode==='excluded'){
      if(!item.reason) findings.push({source:item.source,reason:'exclusion_unjustified'});
      continue;
    }
    let bytes;
    try { bytes=readTarget(item.target); } catch { /* reported below */ }
    if(!Buffer.isBuffer(bytes)) findings.push({source:item.source,target:item.target,reason:'target_missing'});
    else if(item.mode==='copy' && blob(bytes)!==item.git_blob)
      findings.push({source:item.source,target:item.target,reason:'copy_changed'});
  }
  return {checked:entries.length,findings};
}

// Inspect local resources declared by the source page. Inline scripts may
// contain HTML examples, so remove their bodies before scanning tags.
export function interfacePageResources(html){
  const markup=html.replace(/(<script\b(?:[^>"']|"[^"]*"|'[^']*')*>)[\s\S]*?<\/script\s*>/gi,'$1');
  const paths=new Set();
  for(const match of markup.matchAll(/<(script|link)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)){
    const attrs=new Map();
    for(const attr of match[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
      attrs.set(attr[1].toLowerCase(),attr[2]??attr[3]??attr[4]);
    const tag=match[1].toLowerCase();
    if(tag==='link'&&!/(^|\s)(stylesheet|manifest|icon|apple-touch-icon)(\s|$)/i.test(attrs.get('rel')??''))continue;
    const value=attrs.get(tag==='script'?'src':'href');
    if(!value||/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value))continue;
    const path=value.split(/[?#]/,1)[0];
    if(path)paths.add(posix.normalize(path.replace(/^\/+/,'')));
  }
  return [...paths].sort();
}

export function comparePageResources(html,entries){
  const known=new Set(entries.map(item=>item.source));
  return interfacePageResources(html).filter(source=>!known.has(source))
    .map(source=>({source,reason:'page_resource_unclassified'}));
}

export function auditInterfaceSource(ref){
  if(typeof ref!=='string'||!ref||ref.startsWith('-'))throw Error('Explicit local Git revision required');
  const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024,stdio:['ignore','pipe','pipe']});
  const revision=git(['rev-parse','--verify','--end-of-options',ref+'^{commit}']).trim();
  const entries=interfaceSourceEntries();
  const tree=git(['ls-tree','-rz','--full-tree',revision,'--',...entries.map(x=>x.source)]);
  const sources=new Map();
  for(const record of tree.split('\0').filter(Boolean)){
    const tab=record.indexOf('\t');
    const match=/^100644 blob ([a-f0-9]{40})$/.exec(record.slice(0,tab));
    if(match)sources.set(record.slice(tab+1),match[1]);
  }
  const result=compareInterfaceInventory(entries,sources,path=>readFileSync(resolve(web,path)));
  const html=git(['show',revision+':index.html']);
  result.findings.push(...comparePageResources(html,entries));
  return {revision,...result};
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const result=auditInterfaceSource(process.argv[2]);
    console.log(JSON.stringify(result,null,2));
    if(result.findings.length)process.exitCode=1;
  }catch{console.error('INTERFACE_SOURCE_AUDIT_UNAVAILABLE');process.exitCode=1;}
}
