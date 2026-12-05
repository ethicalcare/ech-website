import {capabilities} from './permissions.js';
import {managerFamily} from './family-service.js';
import {workHours} from './operations-work-hours.js';
import {payrollHours} from './payroll-hours-service.js';
import {incidentService} from './incident-service.js';
import {staffProfilePhoto} from './staff-profile-photo.js';
import {readStaffProfile,readStaffProfilePending,changeStaffProfile} from './staff-profile-service.js';
import {readStaffFutureAvailability,readStaffFutureAvailabilityPage,saveStaffFutureAvailability} from './staff-future-availability.js';
import { accountDecisionHistory } from './account-decision-history.js';
import { sessionOperationsFeatures } from './session-operations-features.js';
import { operationsCommandLimit, writeOperations } from './operations-write-dispatch.js';
import { hostedOperationsReadsEnabled, hostedOperationsWritesEnabled } from './production-capabilities.js';
import { readOperations } from './operations-read-dispatch.js';
import { AdminError, exact, text, UUID } from './shared-commands.js';
import { settings, session, provider, jsonBody, sameOrigin, emailInput, cookieHeaders, clearCookies, cookies, verifyChallenge } from './session.js';
import { rpc, list, commit, history, assignees } from './shared-repository.js';
import { importPartner } from './partner-import.js';
import { membershipList, membershipCommit, backup } from './application-admin.js';
import { handleGoogle, googleEnabled } from './google-identity.js';
import { accessRequests, reviewAccess, canReviewAccess, isMainAccessReviewer } from './access-requests.js';
const generic={ok:true,message:'If this address is authorized, a sign-in code will be sent.'};
// Keep in sync with site.config.json; checked by fictional-badge-origin tests.
const BADGE_PUBLIC_ORIGIN='https://ethicalcarehome.ca';
async function badgeMac(env,value) {
  const secret=env.ECH_FICTIONAL_BADGE_BINDING_SECRET;
  if(typeof secret!=='string'||new TextEncoder().encode(secret).length<32)throw new AdminError(503,'unavailable','Badge operation binding is not configured.');
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,'0')).join('');
}
function badgeEqual(a,b) { if(typeof a!=='string'||!/^[0-9a-f]{64}$/.test(a))return false;let diff=0;for(let i=0;i<64;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0; }
function reply(status,body,cookieValues=[]) {const headers=new Headers({'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});for(const value of cookieValues)headers.append('Set-Cookie',value);return new Response(JSON.stringify(body),{status,headers});}
export async function handleAdmin(action,request,env,fetcher=fetch,privatePorts={}) {
  let operationId,logout=false;
  try {
    if(action==='operations') {
      const family=new URL(request.url).searchParams.has('family');
      if(!family&&!hostedOperationsReadsEnabled(env))return reply(404,{error:{code:'unavailable',message:'Operations reads are not enabled.'}});
      if(request.method!=='GET' && (request.method!=='POST' || !family&&!hostedOperationsWritesEnabled(env)))return reply(405,{error:{code:'disabled',message:'Operations commands are not enabled.'}});
    }
    const config=settings(env),method=request.method;
    if(!['GET','POST'].includes(method))return reply(405,{error:{code:'invalid_request',message:'Method not allowed.'}});
    if(method==='POST')sameOrigin(request,config);
    if(['google','google-callback'].includes(action))return await handleGoogle(action,request,env,fetcher);
    if(action==='login'&&method==='POST') {
      const body=await jsonBody(request,4096),email=emailInput(body);
      await verifyChallenge(body,config,env,fetcher);
      const allowed=(env.ECH_LOGIN_EMAILS||'').split(',').map(s=>s.trim().toLowerCase());
      if(!allowed.includes(email))return reply(200,generic);
      await provider(config,'/auth/v1/otp',null,fetcher,{method:'POST',body:JSON.stringify({email,create_user:false})});
      return reply(200,generic);
    }
    if(action==='password'&&method==='POST') {
      const body=exact(await jsonBody(request,8192),['email','password','challengeToken']);
      const email=emailInput({email:body.email,challengeToken:body.challengeToken});
      if(typeof body.password!=='string'||!body.password.length||body.password.length>4096)throw new AdminError(400,'invalid_request','Enter your password.');
      await verifyChallenge(body,config,env,fetcher);
      if(!(env.ECH_LOGIN_EMAILS||'').split(',').map(s=>s.trim().toLowerCase()).includes(email))throw new AdminError(401,'unauthenticated','Sign-in could not be verified.');
      const tokens=await provider(config,'/auth/v1/token?grant_type=password',null,fetcher,{method:'POST',body:JSON.stringify({email,password:body.password})});
      const headers=cookieHeaders(tokens);
      await session(new Request(config.origin,{headers:{cookie:'__Host-ech-access='+tokens.access_token}}),env,fetcher,{register:true,expectedEmail:email,requireVerifiedEmail:true});
      return reply(200,{ok:true},headers);
    }
    if(action==='verify'&&method==='POST') {
      const body=exact(await jsonBody(request,4096),['email','token']);text(body.email,254,true);if(!/^\d{8}$/.test(body.token))throw new AdminError(400,'invalid_request','Enter the emailed sign-in code.');
      if(!(env.ECH_LOGIN_EMAILS||'').split(',').map(s=>s.trim().toLowerCase()).includes(body.email.trim().toLowerCase()))throw new AdminError(403,'forbidden','Sign-in could not be verified.');
      const tokens=await provider(config,'/auth/v1/verify',null,fetcher,{method:'POST',body:JSON.stringify({email:body.email.trim().toLowerCase(),token:body.token,type:'email'})});
      const headers=cookieHeaders(tokens);
      const current=await session(new Request(config.origin,{headers:{cookie:'__Host-ech-access='+tokens.access_token}}),env,fetcher,{register:true,expectedEmail:body.email.trim().toLowerCase()});
      if(!current.member.active)throw new AdminError(403,'forbidden','Account unavailable.');
      return reply(200,{ok:true},headers);
    }
    if(action==='logout'&&method==='POST') {
      logout=true;let token=cookies(request)['__Host-ech-access'];
      if(!token&&cookies(request)['__Host-ech-refresh']){const tokens=await provider(config,'/auth/v1/token?grant_type=refresh_token',null,fetcher,{method:'POST',body:JSON.stringify({refresh_token:cookies(request)['__Host-ech-refresh']})});token=tokens.access_token;}
      if(token){await rpc({config,token},'ech_logout_session',{},fetcher);const response=await fetcher(config.base+'/auth/v1/logout?scope=local',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(10000),headers:{apikey:config.key,Authorization:'Bearer '+token}});if(response.status>=300&&response.status<400||!response.ok)throw new AdminError(502,'write_unconfirmed','Server sign-out could not be fully confirmed. Browser cookies were cleared.');}
      return reply(200,{ok:true},clearCookies());
    }
    if(action==='refresh'&&method==='POST') {
      const token=cookies(request)['__Host-ech-refresh'];if(!token)throw new AdminError(401,'unauthenticated','Sign in again.');
      const tokens=await provider(config,'/auth/v1/token?grant_type=refresh_token',null,fetcher,{method:'POST',body:JSON.stringify({refresh_token:token})});
      await session(new Request(config.origin,{headers:{cookie:'__Host-ech-access='+tokens.access_token}}),env,fetcher,{refresh:true});
      return reply(200,{ok:true},cookieHeaders(tokens));
    }
    let current;
    try{current=await session(request,env,fetcher);}catch(error){if(action==='session'&&method==='GET'&&error.status===401)return reply(200,{authenticated:false,principal:null,capabilities:[],login:{method:'email_password',siteKey:env.TURNSTILE_SITE_KEY||null,...(googleEnabled(env)?{googleEnabled:true}:{})}});throw error;}
    if(action==='session'&&method==='GET')return reply(200,{authenticated:true,principal:current.principal,capabilities:[...current.capabilities,...(googleEnabled(env)&&canReviewAccess(current)?['access.review']:[]),...(request.headers.get('x-ech-account-features')==='1' && Object.hasOwn(env,'ECH_ACCOUNT_DECISION_HISTORY') && env.ECH_ACCOUNT_DECISION_HISTORY==='true' && isMainAccessReviewer(current)?['account.history']:[])],...(['1','2'].includes(request.headers.get('x-ech-operations-features'))?{operationsFeatures:sessionOperationsFeatures(current.member,env,{taskResults:request.headers.get('x-ech-operations-features')==='2',taskPlans:request.headers.get('x-ech-operations-features')==='2'&&request.headers.get('x-ech-task-plan-features')==='1'})}:{})});
    if(action==='fictional-badge') {
      if(env.ECH_FICTIONAL_BADGE_ENABLED!=='true')return reply(404,{error:{code:'unavailable',message:'Fictional badges are disabled.'}});
      if(!capabilities(current.member).includes('users.manage'))throw new AdminError(403,'forbidden','Management required.');
      if(method==='GET'||method==='POST') {
        const value=env.ECH_FICTIONAL_BADGE_PUBLIC_ORIGIN;
        let publicOrigin;
        try { publicOrigin=new URL(value); } catch { throw new AdminError(503,'unavailable','Fictional badge public origin is not configured.'); }
        if(typeof value!=='string'||value!==BADGE_PUBLIC_ORIGIN||publicOrigin.origin!==value||publicOrigin.origin===config.origin)throw new AdminError(503,'unavailable','Fictional badge public origin is not configured.');
        if(method==='GET')return reply(200,{enabled:true,publicOrigin:publicOrigin.origin,actorBinding:await badgeMac(env,['actor',current.principal.id])});
      }
      if(method!=='POST')return reply(405,{error:{code:'invalid_request',message:'Method not allowed.'}});
      const body=exact(await jsonBody(request,1024),['subject','action','version','operationId','binding']);
      if(typeof body.subject!=='string'||!UUID.test(body.subject)||!['read','prepare-issue','prepare-revoke','issue','revoke'].includes(body.action))throw new AdminError(400,'invalid_request','Invalid badge action.');
      const actor=current.principal.id;
      if(body.action==='read'||body.action.startsWith('prepare-')) {
        if(!badgeEqual(body.binding,await badgeMac(env,['actor',actor])))throw new AdminError(409,'conflict','Account changed.');
        if(body.action==='read') {
          if(body.version!==null||body.operationId!==null)throw new AdminError(400,'invalid_request','Invalid badge action.');
        } else {
          if(!Number.isSafeInteger(body.version)||body.version<0||body.operationId!==null)throw new AdminError(400,'invalid_request','Invalid badge action.');
          const prepared=await rpc(current,'ech_badge_demo_write',{p_subject:body.subject,p_action:body.action,p_version:body.version,p_operation:null},fetcher);
          if(!prepared||typeof prepared.operationId!=='string'||!UUID.test(prepared.operationId))throw new AdminError(502,'write_unconfirmed','Badge preparation could not be confirmed.');
          const op={subject:body.subject,action:body.action.slice(8),version:body.version,operationId:prepared.operationId};
          return reply(200,{...op,binding:await badgeMac(env,['operation',actor,op.subject,op.action,op.version,op.operationId])});
        }
      } else {
        if(!Number.isSafeInteger(body.version)||body.version<0||typeof body.operationId!=='string'||!UUID.test(body.operationId))throw new AdminError(400,'invalid_request','Invalid badge action.');
        if(!badgeEqual(body.binding,await badgeMac(env,['operation',actor,body.subject,body.action,body.version,body.operationId])))throw new AdminError(409,'conflict','Account or operation changed.');
      }
      const result=await rpc(current,'ech_badge_demo_write',{p_subject:body.subject,p_action:body.action,p_version:body.version,p_operation:body.operationId},fetcher);
      if(!result||!Number.isSafeInteger(result.version)||result.version<0||(body.action==='read'?typeof result.active!=='boolean':!['applied','conflict','superseded'].includes(result.outcome)|| (result.outcome==='applied'&&body.action==='issue'&&!/^[0-9a-f]{64}$/.test(result.token||''))))throw new AdminError(502,'write_unconfirmed','Badge action could not be confirmed.');
      return reply(200,result);
    }
    if(action==='operations' && new URL(request.url).searchParams.has('family')) {
      const body=method==='POST'?await jsonBody(request,8192):null;
      operationId=UUID.test(body?.operationId||'')?body.operationId:undefined;
      return reply(200,await managerFamily(current,request,body,env,fetcher));
    }
    if(action==='operations') {
      if(new URL(request.url).searchParams.has('incidents')) {
        const body=method==='POST'?await jsonBody(request,8192):null;
        operationId=UUID.test(body?.operationId||'')?body.operationId:undefined;
        return reply(200,await incidentService(current,request,body,env,fetcher));
      }
      if(new URL(request.url).searchParams.has('payrollHours')) {
        const body=method==='POST'?await jsonBody(request,4096):null;
        operationId=UUID.test(body?.operationId||'')?body.operationId:undefined;
        return reply(200,await payrollHours(current,request,body,env,fetcher));
      }
      if(new URL(request.url).searchParams.has('workHours')) {
        const port=privatePorts.workHours;
        if(method==='GET'||!port)return reply(200,await workHours(current,request,null,port));
        const body=await jsonBody(request,4096);
        operationId=UUID.test(body?.operationId||'')?body.operationId:undefined;
        return reply(200,await workHours(current,request,body,port));
      }
      if(method==='GET')return reply(200,await readOperations(current,request,fetcher,env));
      const body=await jsonBody(request,operationsCommandLimit(request));
      operationId=UUID.test(body?.operationId||'')?body.operationId:undefined;
      return reply(200,await writeOperations(current,request,body,env,fetcher));
    }
    if(action==='imports'&&method==='POST') {
      const body=await jsonBody(request,65536);operationId=UUID.test(body?.operationId||'')?body.operationId:undefined;
      return reply(200,await importPartner(current,body,fetcher));
    }
    if(action==='access-requests') {
      if(!googleEnabled(env))throw new AdminError(404,'unavailable','Account requests are not enabled.');
      if(method==='GET')return reply(200,await accessRequests(current,new URL(request.url).searchParams,fetcher));
      const body=await jsonBody(request,8192);operationId=UUID.test(body?.operationId||'')?body.operationId:undefined;
      return reply(200,await reviewAccess(current,body,fetcher));
    }
    if(action==='account-decision-history' && method==='GET') return reply(200,await accountDecisionHistory(current,new URL(request.url).searchParams,env,fetcher));
    if(action==='staff-profile-photo')return await staffProfilePhoto(current,request,env,fetcher);
    if(action==='staff-profile') {
      if(method==='GET'){
        const params=new URL(request.url).searchParams;
        const id=params.get('id');
        if(params.get('view')==='pending')return reply(200,await readStaffProfilePending(current,id,fetcher));
        if(params.get('view')==='futureAvailabilityHistory'){
          if([...params.keys()].some(key=>!['id','view','cutoff','after','version'].includes(key))||[...new Set(params.keys())].some(key=>params.getAll(key).length!==1)||params.getAll('id').length!==1||params.getAll('view').length!==1)
            throw new AdminError(400,'invalid_request','Review the future availability request.');
          return reply(200,await readStaffFutureAvailabilityPage(current,id,params,fetcher));
        }
        if(params.get('view')==='futureAvailability'){
          if([...params.keys()].some(key=>!['id','view'].includes(key))||params.getAll('id').length!==1||params.getAll('view').length!==1)
            throw new AdminError(400,'invalid_request','Review the future availability request.');
          return reply(200,await readStaffFutureAvailability(current,id,fetcher));
        }
        return reply(200,await readStaffProfile(current,id,fetcher));
      }
      const body=await jsonBody(request,75000);
      if(body?.action==='futureAvailability')return reply(200,await saveStaffFutureAvailability(current,body,fetcher));
      return reply(200,await changeStaffProfile(current,body,fetcher));
    }
    if(action==='memberships') {
      if(method==='GET')return reply(200,await membershipList(current,new URL(request.url).searchParams,fetcher));
      const body=await jsonBody(request,8192);operationId=UUID.test(body?.operationId||'')?body.operationId:undefined;
      return reply(200,await membershipCommit(current,body,fetcher));
    }
    if(action==='backup'&&method==='GET')return reply(200,await backup(current,new URL(request.url).searchParams,fetcher));
    if(action==='assignees'&&method==='GET')return reply(200,await assignees(current,fetcher));
    if(action==='history'&&method==='GET')return reply(200,await history(current,new URL(request.url).searchParams,fetcher));
    const kind=action==='inquiries'?'inquiry':action==='partners'?'partner':null;
    if(!kind)throw new AdminError(400,'invalid_request','Invalid endpoint.');
    if(method==='GET')return reply(200,await list(current,kind,new URL(request.url).searchParams,fetcher));
    const body=await jsonBody(request);operationId=UUID.test(body?.operationId||'')?body.operationId:undefined;
    return reply(200,await commit(current,kind,body,fetcher));
  }catch(error){const status=error instanceof AdminError?error.status:503,code=error instanceof AdminError?error.code:'unavailable';return reply(status,{error:{code,message:error instanceof AdminError?error.message:'Staff service is unavailable.'},...(operationId?{operationId}:{})},logout?clearCookies():[]);}
}
