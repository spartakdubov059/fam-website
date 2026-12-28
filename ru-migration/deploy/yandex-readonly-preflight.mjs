// Read-only account inspection. No resources, billing changes or deployments.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
const execute = promisify(execFile);
const billingUrl = 'https://billing.api.cloud.yandex.net/billing/v1/billingAccounts';
const statuses = new Set(['NEW','PENDING','PAYMENT_NOT_CONFIRMED','PAY_OR_BIND','TRIAL_ACTIVE',
  'TRIAL_SUSPENDED','TRIAL_EXPIRED','ACTIVE','PAYMENT_REQUIRED','SUSPENDED','CANCELED']);
const unavailable = (code='READ_ONLY_CHECK_UNAVAILABLE') => ({ ok:false, code,
  cloud_deployment_authorized:false, resources_created:false });

export async function inspectYandexAccount({ run = execute, fetchImpl = globalThis.fetch, cli = 'yc' } = {}) {
  try {
    const options = { timeout:45000, maxBuffer:4*1024*1024, encoding:'utf8' };
    const readCommand = async args => {
      for (let attempt=0; ; attempt++) {
        try { return await run(cli,args,options); }
        catch (error) {
          if (attempt===2) throw error;
          await new Promise(resolve=>setTimeout(resolve,1000*(attempt+1)));
        }
      }
    };
    let token;
    try { token = (await readCommand(['iam','create-token','--no-cli-auto-prompt'])).stdout.trim(); }
    catch { return unavailable('READ_ONLY_IAM_UNAVAILABLE'); }
    if (!/^[A-Za-z0-9._-]{20,8192}$/.test(token)) return unavailable();
    const accounts = []; const seen = new Set(); let page = '';
    for (let i=0; i<20; i++) {
      const url = new URL(billingUrl);
      url.searchParams.set('pageSize','1000');
      if (page) url.searchParams.set('pageToken',page);
      const response = await fetchImpl(url,{headers:{authorization:'Bearer '+token},
        redirect:'error',signal:AbortSignal.timeout(30000)});
      if (!response.ok) return unavailable();
      const data = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) return unavailable();
      // Protobuf JSON may omit an empty repeated field.
      const items = data.billingAccounts === undefined ? [] : data.billingAccounts;
      if (!Array.isArray(items) || items.some(a=>!a || typeof a !== 'object')) return unavailable();
      for (const a of items) accounts.push({status:statuses.has(a.status)?a.status:'UNKNOWN',
        active:typeof a.active==='boolean'?a.active:null});
      page = data.nextPageToken || '';
      if (!page) break;
      if (typeof page !== 'string' || seen.has(page) || i===19) return unavailable();
      seen.add(page);
    }
    let clouds;
    try { clouds = JSON.parse((await readCommand(['resource-manager','cloud','list','--no-cli-auto-prompt','--format','json'])).stdout); }
    catch { return unavailable('READ_ONLY_CLOUD_LIST_UNAVAILABLE'); }
    if (!Array.isArray(clouds)) return unavailable();
    return {ok:true,code:'READ_ONLY_ACCOUNT_INSPECTION',accessible_clouds:clouds.length,
      accessible_billing_accounts:accounts.length,billing_accounts:accounts,
      cloud_deployment_authorized:false,resources_created:false,
      blockers:['zero_ruble_hard_stop_not_verified','publication_requires_separate_approval']};
  } catch { return unavailable(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await inspectYandexAccount({cli:process.env.YC_CLI_PATH || 'yc'});
  console.log(JSON.stringify(result,null,2));
  if (!result.ok) process.exitCode=2;
}
