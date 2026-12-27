import {preparePaired,rankFiles,suggestPairs} from './paired-search.mjs';

// Static SQL symbol mentions are hints, not proof that a test exercises a migration.
function definitions(sql) {
  return [...new Set([...sql.matchAll(/\bcreate\s+(?:or\s+replace\s+)?(?:function|table|view)\s+(?:(?:public|private)\.)?([a-z_][a-z0-9_]{7,})\s*(?:\(|\bas\b)/gi)].map(m=>m[1].toLowerCase()))];
}
function symbolsIn(sql) {return new Set((sql.toLowerCase().match(/[a-z_][a-z0-9_]*/g)||[]));}
export function prepareSqlPairs(files) {
  const index=preparePaired(files,{extended:true}), defs=new Map(), frequency=new Map(), tests=new Map();
  for(const [path,body] of files) {
    if(/^supabase\/migrations\/[^/]+\.sql$/.test(path)) {
      const names=definitions(body); defs.set(path,names);
      for(const name of names)frequency.set(name,(frequency.get(name)||0)+1);
    }
    if(/^tests\/sql\/[^/]+\.sql$/.test(path)) tests.set(path,symbolsIn(body));
  }
  return {...index,defs,frequency,sqlTests:tests};
}
export function suggestSqlPairs(index,query) {
  const fallback=suggestPairs(index,query), files=rankFiles(index,query).slice(0,2);
  if(!files.some(f=>index.defs.has(f.path))) return fallback;
  const candidates=[], maxFile=files[0]?.score||1;
  for(const f of files) {
    const names=index.defs.get(f.path)||[];
    const weight=name=>Math.log(1+(index.defs.size+1)/(index.frequency.get(name)||1));
    const total=names.reduce((n,name)=>n+weight(name),0);
    for(const [test,tokens] of index.sqlTests) {
      const matched=names.filter(name=>tokens.has(name));
      if(!matched.length)continue;
      const weightSum=matched.reduce((n,name)=>n+weight(name),0);
      candidates.push({file:f.path,test,kind:'sql_symbol_heuristic',via:matched,
        score:f.score/maxFile+2*weightSum/(total||1)});
    }
  }
  if(!candidates.length)return fallback;
  candidates.sort((a,b)=>b.score-a.score||a.file.localeCompare(b.file)||a.test.localeCompare(b.test));
  return {...fallback,pairs:candidates.slice(0,2),advisory:true};
}
