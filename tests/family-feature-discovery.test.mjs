import {sessionOperationsFeatures} from '../lib/admin/session-operations-features.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const bundled=await build({entryPoints:[fileURLToPath(new URL('../admin-src/app/shared/live-model.ts',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm'});
const {parseSession}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));

test('family manager discovery is independent of hosted operations switches',()=>{
 const family={ECH_FAMILY_ENABLED:'true'},manager={active:true,operational_role:'manager'};
 assert.equal(sessionOperationsFeatures(manager,family).familyRequests,true);
 const session={authenticated:true,principal:{id:'10000000-0000-4000-8000-000000000003',email:'fictional.manager@example.invalid',technicalAdmin:false,applicationAdmin:false,operationalRole:'manager'},capabilities:[],operationsFeatures:sessionOperationsFeatures(manager,family)};
 assert.equal(parseSession(session).operationsFeatures.familyRequests,true);
 assert.equal(parseSession(session).operationsFeatures.reads,false);
 assert.equal(sessionOperationsFeatures(manager,{...family,ECH_HOSTED_OPERATIONS_READS:'true',ECH_HOSTED_OPERATIONS_WRITES:'false'}).familyRequests,true);
 assert.equal(sessionOperationsFeatures({...manager,active:false},family).familyRequests,false);
 assert.equal(sessionOperationsFeatures({...manager,operational_role:'staff'},family).familyRequests,undefined);
 assert.equal(sessionOperationsFeatures(manager,{ECH_FAMILY_ENABLED:'false'}).familyRequests,undefined);
});
