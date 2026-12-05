import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import jsQR from 'jsqr';

// Entire origin and provider are fictional; no server or real badge is involved.
test('phone-sized rendered badge QR decodes to the issued synthetic link',async()=>{
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'jsx',contents:`
 import React from 'react'; import {createRoot} from 'react-dom/client';
 import {StaffBadge} from './admin-src/app/shared/StaffBadge.tsx';
 const subject='11111111-1111-4111-8111-111111111111', actor='1'.repeat(64), binding='2'.repeat(64), token='a'.repeat(64); let version=0;
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid',actorBinding:actor});const p=JSON.parse(opts.body);if(p.action==='read')return Response.json({version,active:version>0});if(p.action==='prepare-issue')return Response.json({subject,action:'issue',version:p.version,operationId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',binding});if(p.action==='issue'){version=1;return Response.json({outcome:'applied',version,token});}throw Error('unexpected fictional action');};
 window.confirm=()=>true;createRoot(document.getElementById('app')).render(<StaffBadge id={subject} fetcher={fetcher}/>);
 `},bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic'});
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:320,height:700},deviceScaleFactor:1});const requests=[];
  await page.route('**/*',async route=>{requests.push(route.request().url());if(route.request().url()==='https://admin.example.invalid/')return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="app"></div>'});return route.abort();});
  await page.goto('https://admin.example.invalid/');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'Issue or replace badge'}).click();
  const link=await page.getByLabel('Badge link').inputValue();const svg=page.getByRole('img',{name:'Badge QR code'});
  const box=await svg.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=320);
  const image=PNG.sync.read(await svg.screenshot());assert.equal(jsQR(new Uint8ClampedArray(image.data),image.width,image.height)?.data,link);
  assert.equal(link,'https://public.example.invalid/fictional-badge/#'+'a'.repeat(64));
  await page.getByRole('button',{name:'I saved the link'}).click();assert.equal(await svg.count(),0);assert.equal(await page.getByLabel('Badge link').count(),0);
  assert.deepEqual(requests,['https://admin.example.invalid/']);
 }finally{await browser.close();}
});
