const ISSUER='https://login.yandex.ru';
const fail=()=>null;

// Projects a server-verified Yandex OAuth session into the target-side proof
// receipt expected by legacy-account-link. The legacy/source proof remains a
// separate requirement and this module cannot link or write an account.
export function createYandexLinkProofVerifier({authenticate,now=Date.now}={}){
  if(typeof authenticate!=='function'||typeof now!=='function')throw new TypeError('Yandex session verifier required');
  return async function verifyYandexLinkProof(request,challengeId){
    if(typeof challengeId!=='string'||!/^[a-f0-9]{64}$/.test(challengeId))return fail();
    let identity,nowMs;
    try{[identity,nowMs]=await Promise.all([authenticate(request),now()]);}catch{return fail();}
    if(!identity||typeof identity!=='object'||Array.isArray(identity)||Object.keys(identity).some(key=>
        !['issuer','subject','link_challenge','authenticated_at','session_issued_at','step_up_confirmed_at','email'].includes(key))
        ||identity.issuer!==ISSUER||typeof identity.subject!=='string'||!/^[0-9]{1,40}$/.test(identity.subject)
        ||identity.link_challenge!==challengeId||!Number.isSafeInteger(nowMs)||nowMs<0)return fail();
    // OAuth consent and a newly issued session do not establish fresh authentication.
    // Only the trusted authenticator may attach an independently verified step-up.
    const nowSeconds=Math.floor(nowMs/1000),verifiedAt=identity.step_up_confirmed_at??identity.authenticated_at;
    if(!Number.isSafeInteger(verifiedAt)||verifiedAt<0||verifiedAt>nowSeconds||nowSeconds-verifiedAt>300)return fail();
    return Object.freeze({challengeId,issuer:ISSUER,subject:identity.subject,verifiedAt});
  };
}
