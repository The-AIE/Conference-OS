/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import{expect,test as base,type Page}from'@playwright/test';import{spawn}from'node:child_process';import{randomUUID}from'node:crypto';export{expect};
// Isolate signing and tracker configuration from CI's shared HTTP server.
// A caller-provided local HTTPS server owns that isolation and the edge self-fetch origin.
export const test=base.extend({baseURL:[async({},provide)=>{
const supplied = process.env.BASE_URL ? new URL(process.env.BASE_URL) : null;
if (supplied?.protocol === 'https:' && ['localhost', '127.0.0.1'].includes(supplied.hostname)) {
  await provide(supplied.origin);
  return;
}
const server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--port','0'],{env:{...process.env,EVENT_ACCESS_SECRET:randomUUID(),TRACKER_VENDORS:'ga'},stdio:['ignore','pipe','ignore']});try{const url=await new Promise<string>((resolve,reject)=>{
const timeout=setTimeout(()=>reject(new Error('Private-event test server startup timed out')),10_000);server.once('exit',()=>clearTimeout(timeout));
let output='';server.stdout.on('data',(chunk)=>{output+=chunk.toString();const match=/Local:\s+(http:\/\/localhost:\d+)/.exec(output);if(match){clearTimeout(timeout);resolve(match[1]);}});
server.once('error',reject);server.once('exit',()=>reject(new Error('Private-event test server exited before startup')));});
    // Retry health checks without rendering the unrelated homepage.
await expect.poll(async()=>{try{return(await fetch(`${url}/api/health`,{signal:AbortSignal.timeout(5_000)})).status;}catch{return 0;}},{timeout:30_000}).toBe(200);await provide(url);}finally{if(server.exitCode===null){
const stopped=new Promise<void>((resolve)=>server.once('exit',()=>resolve()));server.kill();await stopped;}}
},{scope:'test',timeout:45_000}]});

export async function expectFullShell(page:Page){
await expect(page.locator('[data-event-theme]')).toBeVisible();await expect(page.getByRole('contentinfo')).toBeVisible();
await expect(page.getByTestId('cookie-preferences-button')).toBeVisible();await expect(page.getByRole('region',{name:'Notifications alt+T'})).toBeAttached();
}
