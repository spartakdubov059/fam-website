import {readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root = fileURLToPath(new URL('../',import.meta.url));
const files = [];
for (const group of ['registration','moderation','security']) {
 const dir = join(root,'tests',group);
 for (const name of readdirSync(dir).sort()) {
  // The local Supabase test requires a separately started disposable stack.
  if (name.endsWith('.test.mjs') && !(group === 'registration' && name === 'local-auth.test.mjs')) {
   files.push(join(dir,name));
  }
 }
}
const result = spawnSync(process.execPath,['--experimental-strip-types','--test',...files],{
 cwd:root,stdio:'inherit',env:process.env
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
