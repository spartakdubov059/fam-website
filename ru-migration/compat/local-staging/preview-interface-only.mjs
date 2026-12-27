// Read-only interface preview when the disposable database is unavailable.
import {createServer} from 'node:http';
import {readFile,realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=await realpath(fileURLToPath(new URL('../../app/web/',import.meta.url)));
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.webp':'image/webp',
  '.jpg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon','.woff2':'font/woff2'};
const banner='<div role="status" style="position:fixed;bottom:8px;left:8px;z-index:2147483647;background:#252536;color:white;padding:8px 12px;border-radius:10px;font:13px system-ui;pointer-events:none">Предпросмотр интерфейса · без базы данных</div>';
const server=createServer(async(req,res)=>{
  const port=server.address().port;
  if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)){res.writeHead(403);res.end();return;}
  res.setHeader('X-Content-Type-Options','nosniff');
  // This preview has no offline backend. Do not register persistent workers.
  res.setHeader('Content-Security-Policy', "worker-src 'none'");
  res.setHeader('Cache-Control','no-store');
  try{
    const pathname=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
    if(pathname==='/sw.js'){res.writeHead(404);res.end();return;}
    if(pathname.split('/').some(part=>part.startsWith('.')||part==='package.json'||part==='package-lock.json')){res.writeHead(404);res.end();return;}
    if(!['GET','HEAD'].includes(req.method)||pathname.startsWith('/api/')||pathname.startsWith('/auth/')){
      res.writeHead(503,{'content-type':'application/json'});res.end('{"ok":false,"error":"interface_preview_only"}');return;
    }
    const candidate=await realpath(path.join(root,pathname==='/'?'index.html':pathname));
    if(!candidate.startsWith(root+path.sep)||!types[path.extname(candidate)])throw Error('not a public file');
    let body=await readFile(candidate);
    if(path.extname(candidate)==='.html')body=Buffer.from(body.toString('utf8').replace('</body>',banner+'</body>'));
    res.writeHead(200,{'content-type':types[path.extname(candidate)]});res.end(req.method==='HEAD'?undefined:body);
  }catch{res.writeHead(404);res.end();}
});
server.listen(Number(process.env.FAM_RU_INTERFACE_PORT||4251),'127.0.0.1');
