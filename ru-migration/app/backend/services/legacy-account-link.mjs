import { resolveLegacyAuthStatus } from './legacy-profile-migration.mjs';

// Dormant, isolated orchestration primitive. No provider calls are configured by this module.
export function createLegacyAccountLinkService({ repository, verifyLegacyProof, verifyYandexProof, now=Date.now }={}) {
  // Trusted server adapters must verify independently issued proofs, bound to the same challenge.
  // This module is intentionally not wired to HTTP or a live database.
  const unavailable=()=>({ok:false,code:'LINK_UNAVAILABLE'});
  const configured=typeof repository?.linkVerifiedAccount==='function'&&typeof verifyLegacyProof==='function'&&typeof verifyYandexProof==='function'&&typeof now==='function'&&verifyLegacyProof!==verifyYandexProof;
  const hex64=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
  const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
  const validToken=x=>typeof x==='string'&&x.length>=20&&x.length<=8192;
  const fresh=(x,seconds)=>Number.isSafeInteger(x)&&x>=0&&x<=seconds&&seconds-x<=300;
  const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
    &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
  const timestamp=value=>{
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return null;
    const time=Date.parse(value);if(!Number.isFinite(time))return null;
    const date=new Date(value.slice(0,10)+'T00:00:00.000Z');
    return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value.slice(0,10)?time:null;
  };
  const eligibleAuthUser=(value,seconds)=>{
    if(!exact(value,['deletedAt','bannedUntil','isAnonymous','checkedAt'])
        ||value.isAnonymous!==false||!fresh(value.checkedAt,seconds))return false;
    if(value.deletedAt!==null)return false;
    if(value.bannedUntil!==null){const bannedUntil=timestamp(value.bannedUntil);if(bannedUntil===null||bannedUntil>seconds*1000)return false;}
    return true;
  };
  return Object.freeze({
    available:configured,
    async link(input,request) {
      if(!configured||!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==2||
         !['challengeId','legacyProof'].every(k=>Object.hasOwn(input,k))||
         !hex64(input.challengeId)||!validToken(input.legacyProof))return unavailable();
      const {challengeId,legacyProof}=input;
      try {
        const [source,target]=await Promise.all([
          verifyLegacyProof(legacyProof,challengeId),
          verifyYandexProof(request,challengeId)
        ]);
        const seconds=Math.floor(now()/1000);
        const authStatus=resolveLegacyAuthStatus(source?.authUser,{nowSeconds:seconds});
        if(!Number.isSafeInteger(seconds)||seconds<0||
           !authStatus.ok||!authStatus.linkEligible||
           !exact(source,['challengeId','userId','profileVersion','verifiedAt','authUser'])||
           source.challengeId!==challengeId||!uuid(source.userId)||!hex64(source.profileVersion)||
           !fresh(source.verifiedAt,seconds)||!eligibleAuthUser(source.authUser,seconds)||
           !exact(target,['challengeId','issuer','subject','verifiedAt'])||target.challengeId!==challengeId||target.issuer!=='https://login.yandex.ru'||
           typeof target.subject!=='string'||!/^\d{1,40}$/.test(target.subject)||!fresh(target.verifiedAt,seconds))return unavailable();
        // Repository contract: in ONE serializable transaction recheck staging approval,
        // snapshot version, bound challenge/expiry, uniqueness in both directions,
        // and consume the challenge together with the insert. Never upsert an identity.
        const result=await repository.linkVerifiedAccount({
          challengeId,legacyUserId:source.userId,profileVersion:source.profileVersion,
          issuer:target.issuer,subject:target.subject
        });
        return result?.ok===true&&result.code==='LINKED'?{ok:true,code:'LINKED'}:unavailable();
      }catch{return unavailable();}
    }
  });
}
