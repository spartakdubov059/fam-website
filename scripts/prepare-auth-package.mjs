// Build a reviewable package; never invokes Netlify or changes production.
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_FILES } from './fam-release-bundle.mjs';
const [snapshot, output, deployId] = process.argv.slice(2);
if (!snapshot || !output || !/^[a-f0-9]{24}$/.test(deployId || '')) throw new Error('Usage: node scripts/prepare-auth-package.mjs <current-deploy-snapshot> <new-output-dir> <current-deploy-id>');
const src=resolve(snapshot), dest=resolve(output), own=resolve(fileURLToPath(new URL('..',import.meta.url)));
if (src===dest || src.startsWith(dest+sep) || dest.startsWith(src+sep) || dest===own || own.startsWith(dest+sep)) throw new Error('Unsafe or overlapping directories');
if (existsSync(dest)) throw new Error('Output directory must not already exist');
function inspect(dir) {
 for (const e of readdirSync(dir,{withFileTypes:true})) {
  const path=join(dir,e.name); const st=lstatSync(path);
  if (st.isSymbolicLink() || !(st.isDirectory() || st.isFile())) throw new Error('Unsupported file in snapshot');
  if (st.isDirectory()) inspect(path);
 }
}
inspect(src);
for (const name of ['index.html','fam-domain-health.json']) if (!existsSync(join(src,name))) throw new Error('Snapshot missing '+name);
if (existsSync(join(src,'_redirects'))) throw new Error('Existing redirects require manual review; refusing to replace them');
mkdirSync(dest,{recursive:true});
try {
 const publicFiles = new Set([...CORE_FILES, '.well-known/fam-domain-health.json', '_headers']);
 const excluded = [];
 function isPublic(path) {
  if (publicFiles.has(path)) return true;
  if (/^(banner-[a-z0-9-]+|volna-banner-\d{2})\.(jpe?g|png|webp|avif)$/i.test(path)) return true;
  if (/^assets\/[^/]+\.(svg|png|jpe?g|webp|avif|gif|ico|woff2?)$/i.test(path)) return true;
  return /^holiday-preview\/assets\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(svg|png|jpe?g|webp|avif|gif|ico|woff2?)$/i.test(path) ||
   ['holiday-preview/assets/letterpress/literata.ttf','holiday-preview/assets/letterpress/ofl.txt'].includes(path.toLowerCase());
 }
 function copyPublic(dir) {
  for (const entry of readdirSync(dir,{withFileTypes:true})) {
   const source = join(dir,entry.name), path = relative(src,source).split(sep).join('/');
   if (entry.isDirectory()) copyPublic(source);
   else if (isPublic(path)) {
    const target = join(dest,'site',path);
    mkdirSync(resolve(target,'..'),{recursive:true});
    cpSync(source,target,{errorOnExist:true,force:false});
   } else excluded.push(path);
  }
 }
 copyPublic(src);
 mkdirSync(join(dest,'functions'));
 cpSync(join(own,'prototypes/auth/wave-auth.mjs'),join(dest,'auth-proxy.mjs'));
 writeFileSync(join(dest,'functions/wave-auth.mjs'), `import proxy, {config} from '../auth-proxy.mjs';
export {config};
export default request => {
 if (process.env.CONTEXT !== 'production' || process.env.FAM_AUTH_PROXY_ENABLED !== 'true')
  return new Response('Unavailable', {status:404,headers:{'cache-control':'no-store'}});
 return proxy(request);
};
`);
 const files=[];
 function list(dir){for(const e of readdirSync(dir,{withFileTypes:true})){const p=join(dir,e.name);if(e.isDirectory())list(p);else files.push({path:relative(dest,p).split(sep).join('/'),sha256:createHash('sha256').update(readFileSync(p)).digest('hex')});}}
 list(dest); files.sort((a,b)=>a.path.localeCompare(b.path));
 writeFileSync(join(dest,'manifest.json'),JSON.stringify({baselineDeployId:deployId,excluded:excluded.sort(),warning:'PREPARED FOR REVIEW ONLY. Confirm snapshot identity, provider settings, function security and deployment behavior before any publication.',files},null,2)+'\n');
} catch(error){rmSync(dest,{recursive:true,force:true});throw error;}
console.log('Prepared review package; no deployment performed.');
