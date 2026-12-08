import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const script=readFileSync(new URL('../site/fictional-badge/scan.js',import.meta.url),'utf8');
test('page renders verified name as text and clears it for invalid badge',async()=>{
 const status={textContent:''}; const handlers={}; let result={status:'active',name:'<img src=x> Person'};
 const document={querySelector:s=>s==='#status'?status:{addEventListener(){}},addEventListener(){},visibilityState:'visible'};
 const context={document,location:{hash:'#'+'a'.repeat(64)},addEventListener:(n,f)=>handlers[n]=f,fetch:async()=>({ok:true,json:async()=>result}),AbortSignal};
 vm.runInNewContext(script,context);
 await handlers.pageshow(); assert.equal(status.textContent,'Verified — <img src=x> Person');
 result={status:'invalid'}; await handlers.pageshow(); assert.equal(status.textContent,'Invalid badge link.');
});
