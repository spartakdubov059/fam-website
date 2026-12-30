import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';

const MAX_FILE = 2 * 1024 * 1024;
const SOURCE = /\.(?:[cm]?[jt]sx?|sql|ya?ml|html|css|json|md)$/i;
export const isTest = path => /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path) ||
  /(?:^|\/)tests\/sql\/[^/]+\.sql$/i.test(path);
const git = (args, input) => execFileSync('git', args, { input, maxBuffer: 128 * 1024 * 1024, stdio: ['pipe','pipe','pipe'] });
export function loadSnapshot(revision) {
  const sha = git(['rev-parse','--verify','--end-of-options',revision+'^{commit}']).toString().trim();
  const entries = git(['ls-tree','-r','-z','-l',sha]).toString().split('\0').flatMap(row => {
    const m = row.match(/^\d+ blob ([0-9a-f]{40})\s+(\d+)\t(.+)$/s);
    if (!m || !SOURCE.test(m[3]) || Number(m[2]) > MAX_FILE || /(?:^|\/)(?:node_modules|dist|coverage|vendor)\//.test(m[3])) return [];
    return [{ oid:m[1], size:Number(m[2]), path:m[3] }];
  });
  const raw = git(['cat-file','--batch'],entries.map(e=>e.oid).join('\n')+'\n');
  const files = new Map(); let offset = 0;
  for (const e of entries) {
    const end = raw.indexOf(10,offset);
    if (end < 0 || !raw.subarray(offset,end).toString().startsWith(e.oid+' blob ')) throw Error('invalid_git_batch');
    const start = end+1;
    files.set(e.path,raw.subarray(start,start+e.size).toString('utf8'));
    offset = start+e.size+1;
  }
  return { sha, files };
}
function resolveReference(from, value, files) {
  if (!value || /[\0$\x60?#]/.test(value) || /^(?:[a-z]+:|\/\/)/i.test(value)) return null;
  let base;
  if (value.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(from),value));
  else if (value.startsWith('/')) base = value.slice(1);
  else base = value;
  if (base === '..' || base.startsWith('../')) return null;
  const choices = [base, ...['.mjs','.js','.ts','.cjs','/index.mjs','/index.js','/index.ts'].map(ext=>base+ext)];
  const found = choices.filter(p=>files.has(p));
  return found.length === 1 ? found[0] : null;
}
function skipTemplate(source, start, depth = 0) {
  if (depth > 32) return source.length;
  let i = start + 1, braces = 0;
  while (i < source.length) {
    const c = source[i], next = source[i + 1];
    if (c === '\\') { i += 2; continue; }
    if (!braces && c === '`') return i + 1;
    if (!braces && c === '$' && next === '{') { braces = 1; i += 2; continue; }
    if (braces) {
      if (c === '`') { i = skipTemplate(source, i, depth + 1); continue; }
      if (c === '"' || c === "'") {
        i++;
        while (i < source.length) {
          if (source[i] === '\\') { i += 2; continue; }
          if (source[i++] === c) break;
        }
        continue;
      }
      if (c === '/' && next === '/') { while (i < source.length && source[i] !== '\n') i++; continue; }
      if (c === '/' && next === '*') {
        i += 2; while (i < source.length && !(source[i] === '*' && source[i+1] === '/')) i++;
        i = Math.min(source.length, i + 2); continue;
      }
      if (c === '{') braces++;
      if (c === '}') braces--;
    }
    i++;
  }
  return source.length;
}
// Mark code positions conservatively. Comments, quoted strings, templates and
// common regex literals cannot provide a confirmed module dependency.
function codePositions(source) {
  const code = new Uint8Array(source.length);
  let i = 0, previous = '';
  while (i < source.length) {
    const c = source[i], next = source[i + 1];
    if (c === '/' && next === '/') {
      i += 2; while (i < source.length && source[i] !== '\n') i++;
    } else if (c === '/' && next === '*') {
      i += 2; while (i < source.length && !(source[i] === '*' && source[i+1] === '/')) i++;
      i = Math.min(source.length, i + 2);
    } else if (c === '`') {
      code[i] = 1; i = skipTemplate(source, i); previous = 'value';
    } else if (c === '"' || c === "'") {
      code[i++] = 1;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i++] === c) break;
      }
      previous = 'value';
    } else if (c === '/' && (!previous || /^[=(:,\[!&|?{};]$/.test(previous) || previous === 'return')) {
      i++; let inClass = false;
      while (i < source.length && source[i] !== '\n') {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === '[') inClass = true;
        else if (source[i] === ']') inClass = false;
        else if (source[i] === '/' && !inClass) { i++; break; }
        i++;
      }
      while (i < source.length && /[a-z]/i.test(source[i])) i++;
      previous = 'value';
    } else {
      code[i] = 1;
      if (!/\s/.test(c)) {
        if (/[\w$]/.test(c)) {
          const word = source.slice(i).match(/^[\w$]+/)[0];
          for (let j = 0; j < word.length; j++) code[i+j] = 1;
          previous = word; i += word.length; continue;
        }
        previous = c;
      }
      i++;
    }
  }
  return code;
}
// Resolve only a small, non-executing subset of constant URL expressions.
function constantUrls(source, code) {
  const values=new Map(), duplicate=new Set();
  for (const m of source.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(["'])([^"'\n\\]*)\2\s*;/g)) {
    if (!code?.[m.index]) continue;
    if (values.has(m[1])) duplicate.add(m[1]);
    values.set(m[1],m[3]);
  }
  for (const name of duplicate) values.delete(name);
  const results=[];
  for (const m of source.matchAll(/\bnew\s+URL\s*\(\s*([^,\n]{1,240})\s*,\s*import\.meta\.url\s*\)/g)) {
    if (!code?.[m.index]) continue;
    const parts=m[1].split(/\s*\+\s*/);
    if (parts.length<2 || parts.length>5) continue;
    const resolved=parts.map(part=>{
      const literal=part.match(/^(["'])([^"'\\]*)\1$/);
      return literal ? literal[2] : values.get(part);
    });
    if (resolved.every(v=>v!==undefined)) results.push(resolved.join(''));
  }
  return results;
}
export function references(path, source, files, { constantReferences=true }={}) {
  const edges = new Map(), unresolved = [];
  const moduleSource = /\.[cm]?[jt]sx?$/i.test(path);
  const code = moduleSource ? codePositions(source) : null;
  const add = (value,kind) => {
    const target = resolveReference(path,value,files);
    if (!target) {
      if (value.startsWith('.') && kind !== 'literal') unresolved.push(value);
      return;
    }
    if (target === path) return;
    const strength = {import:4,url:4,declared_constant_url:5,constant_url:2,literal:1};
    if ((strength[edges.get(target)] || 0) < strength[kind]) edges.set(target,kind);
  };
  // Explicit module imports and import.meta.url references are stronger than string literals.
  const patterns = [
    ['import',/\b(?:import|export)\s+(?:[^;'"]{0,500}?\s+from\s*)?["']([^"'\n]+)["']/g],
    ['import',/\b(?:require|import)\s*\(\s*["']([^"'\n]+)["']\s*\)/g],
    ['url',/\bnew\s+URL\s*\(\s*["']([^"'\n]+)["']\s*,\s*import\.meta\.url\s*\)/g],
    ['literal',/["']([^"'\n]{2,240})["']/g]
  ];
  for (const [kind,re] of patterns) for (const m of source.matchAll(re)) {
    if (kind === 'literal') {
      if (!/[/.]/.test(m[1])) continue;
    } else {
      const quoteAt = m.index + m[0].lastIndexOf(m[1]) - 1;
      if (!moduleSource || !code[m.index] || !code[quoteAt] || source[m.index - 1] === '.') continue;
    }
    add(m[1],kind);
  }
  if (constantReferences) {
    const declared=source.match(/^\s*\/\/\s*FAM_TARGET:\s*([^\s]+)\s*$/m)?.[1];
    for (const value of constantUrls(source, code)) {
      const target=resolveReference(path,value,files);
      if (target) add(value, declared===target ? 'declared_constant_url' : 'constant_url');
    }
  }
  // Non-literal import/require arguments cannot be resolved statically either.
  const dynamicCall = [...source.matchAll(/\b(?:import|require)\s*\(\s*([^\n)]+)/g)]
    .some(match => code?.[match.index] && !/^(?:"[^"]*"|'[^']*')\s*$/.test(match[1].trim()));
  return { edges, unresolved:[...new Set(unresolved)],
    dynamic:dynamicCall || /\b(?:new\s+URL|import|require)\s*\([^\n)]*\+/.test(source) };
}
export function buildIndex(files, options={}) {
  const graph = new Map();
  for (const [path,source] of files) graph.set(path,references(path,source,files,options));
  return { files, graph, tests:[...files.keys()].filter(isTest).sort() };
}
const stop = new Set('a an the and or to of in on for is it its with when can this that be as at by from'.split(' '));
function words(s) {
  return (s.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().match(/[a-z0-9]+/g)||[])
    .filter(x=>x.length>1&&!stop.has(x)).map(x=>x.replace(/(?:ing|ed|s)$/,''));
}
function testDocuments(index) {
  const docs = [];
  for (const path of index.tests) {
    const source = index.files.get(path);
    const matches = [...source.matchAll(/^\s*test\(["']([^"'\n]+)["']/gm)];
    if (!matches.length) docs.push({key:path,text:path+' '+source.slice(0,500)});
    else for (let i=0;i<matches.length;i++) {
      const body=source.slice(matches[i].index,matches[i+1]?.index??source.length).slice(0,500);
      docs.push({key:path,text:path+' '+matches[i][1]+' '+body});
    }
  }
  return docs;
}
export function legacyRank(index,query) {
  const docs=index.documents || testDocuments(index);
  const q=[...new Set(words(query))], bags=docs.map(d=>words(d.text));
  const avg=bags.reduce((n,b)=>n+b.length,0)/(bags.length||1);
  const df=new Map(q.map(w=>[w,bags.filter(b=>b.includes(w)).length]));
  const scores=new Map();
  for (let i=0;i<docs.length;i++) {
    const b=bags[i], counts=new Map();
    for (const w of b) counts.set(w,(counts.get(w)||0)+1);
    let score=0;
    for (const w of q) {
      const n=counts.get(w)||0, f=df.get(w)||0;
      if (n) score+=Math.log(1+(docs.length-f+0.5)/(f+0.5))*n*2.2/(n+1.2*(0.25+0.75*b.length/(avg||1)));
    }
    scores.set(docs[i].key,Math.max(scores.get(docs[i].key)??-Infinity,score));
  }
  return [...scores].map(([path,score])=>({path,score})).sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path));
}
export function prepareLexical(files) {
  const index={files,tests:[...files.keys()].filter(isTest).sort()};
  index.documents=testDocuments(index);
  return index;
}
export function prepareSearch(files, options={}) {
  const index=buildIndex(files,options);
  index.documents=testDocuments(index);
  return index;
}
function relationship(index,test,target) {
  const entry=index.graph.get(test), direct=entry?.edges.get(target);
  if (direct==='declared_constant_url') return {kind:'declared_constant_url',via:[]};
  if (direct==='import' || direct==='url') return {kind:'direct_static',via:[]};
  const via=[];
  for (const [next,kind] of entry?.edges || []) {
    if (kind!=='import' && kind!=='url') continue;
    const second=index.graph.get(next)?.edges.get(target);
    if (second==='import' || second==='url') via.push(next);
  }
  if (via.length) return {kind:'indirect_static',via:via.sort()};
  if (direct==='constant_url') return {kind:'possible_constant_url',via:[]};
  if (direct==='literal') return {kind:'possible_literal',via:[]};
  return {kind:'unmatched',via:[]};
}
export function searchRelated(index,target,query='',limit=3) {
  if (!index.files.has(target)) throw Error('target_not_in_snapshot');
  if (!Number.isSafeInteger(limit)||limit<1||limit>20) throw Error('invalid_limit');
  const lexical=legacyRank(index,query+' '+target);
  const strength={declared_constant_url:5,direct_static:3,indirect_static:2,possible_constant_url:1,possible_literal:1,unmatched:0};
  const all=lexical.map(r=>({...r,...relationship(index,r.path,target)}));
  const ranked=[...all].sort((a,b)=>strength[b.kind]-strength[a.kind]||b.score-a.score||a.path.localeCompare(b.path));
  return { suggestions:ranked.slice(0,limit),
    static_links:ranked.filter(x=>x.kind==='direct_static'||x.kind==='indirect_static'),
    unmatched_tests:all.filter(x=>x.kind==='unmatched'||x.kind==='possible_literal'||x.kind==='possible_constant_url'||x.kind==='declared_constant_url').map(x=>({path:x.path,reason:
      x.kind==='declared_constant_url'?'declared_and_constant_url_heuristic':x.kind==='possible_constant_url'?'constant_url_heuristic':x.kind==='possible_literal'?'literal_only':index.graph.get(x.path)?.dynamic?'dynamic_reference':'no_static_path'})),
    unresolved_references:[...index.graph].filter(([,v])=>v.unresolved.length||v.dynamic)
      .map(([path,v])=>({path,unresolved_count:v.unresolved.length,dynamic:v.dynamic})) };
}
