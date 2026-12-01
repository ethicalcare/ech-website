import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import React from 'react';
import {create,act} from 'react-test-renderer';
const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL('../admin-src/app/shared/SharedVisitReport.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'external-react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},args=>({path:pathToFileURL(require.resolve(args.path)).href,external:true}));}}]});
const {SharedVisitReport}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const version={revision:1,version:0,sourceRevision:null,actorId:'10000000-0000-4000-8000-000000000001',actorRole:'staff',recordedAt:'2026-11-01T20:00:01.000Z',outcome:'completed',summary:'Fictional summary',issue:'Fictional issue',actualStart:'2026-11-01T17:00:00.000Z',actualEnd:'2026-11-01T20:00:00.000Z',completedTasks:['Fictional task'],observations:'',reason:null};
const report={schema:1,visitId:'20000000-0000-4000-8000-000000000001',visitRevision:3,reportRevision:2,versions:[version,{...version,revision:2,version:1,sourceRevision:1,issue:''}],reviews:[]};
test('report issue warns it does not send an incident alert for the selected version',async()=>{
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 const old={window:globalThis.window,document:globalThis.document};
 globalThis.window=Object.assign(new EventTarget(),{setInterval:()=>1,clearInterval(){}});
 globalThis.document=Object.assign(new EventTarget(),{visibilityState:'visible',hasFocus:()=>true});
 let root,reads=0;
 const load=async()=>{reads++;return report;};
 function Harness(){const [selected,setSelected]=React.useState(0);return React.createElement(SharedVisitReport,{visitId:report.visitId,visitRevision:3,load,onVerificationFailure:()=>assert.fail('unexpected verification failure'),selectedVersion:selected,onSelectedVersionChange:setSelected});}
 try {
  await act(async()=>{root=create(React.createElement(Harness));});
  const issue=root.root.findAll(n=>n.type==='dt'&&n.children.includes('Issue text'))[0];
  const entries=issue.parent.children;const details=entries[entries.indexOf(issue)+1];
  assert.equal(details.findByType('span').children.join(''),'Fictional issue');
  assert.equal(details.findByType('p').children.join(''),'This report does not send an incident alert.');
  await act(async()=>root.root.findAllByType('input')[1].props.onChange());
  const emptyIssue=root.root.findAll(n=>n.type==='dt'&&n.children.includes('Issue text'))[0];
  const fields=emptyIssue.parent.children;const empty=fields[fields.indexOf(emptyIssue)+1];
  assert.match(JSON.stringify(empty.children),/No issue text was entered/);
  assert.equal(empty.findAllByType('p').length,0,'empty issue has no incident alert notice');
  assert.equal(reads,1,'switching selected version does not issue a new read');
 } finally {if(root)await act(async()=>root.unmount());globalThis.window=old.window;globalThis.document=old.document;}
});
