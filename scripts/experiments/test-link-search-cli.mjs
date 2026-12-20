import { loadSnapshot, prepareSearch, searchRelated } from './test-link-search.mjs';

const args=process.argv.slice(2);
function value(name,fallback) {
  const i=args.indexOf(name);
  if(i<0) return fallback;
  if(!args[i+1]||args[i+1].startsWith('--')) throw Error('missing_'+name.slice(2));
  return args[i+1];
}
try {
  const file=value('--file',null);
  if(!file) throw Error('file_required');
  const snapshot=loadSnapshot(value('--revision','HEAD'));
  const index=prepareSearch(snapshot.files);
  const result=searchRelated(index,file,value('--query',''),Number(value('--limit','3')));
  console.log(JSON.stringify({revision:snapshot.sha,target:file,
    warning:'Статические связи требуют проверки. Полный набор CI остаётся обязательным.',...result},null,2));
} catch(e) {
  console.error('Поиск не выполнен. Проверьте ревизию, путь файла и параметры.');
  process.exitCode=1;
}
