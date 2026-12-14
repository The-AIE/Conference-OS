/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import{expect,test,expectFullShell}from'./helpers/event-shell-fixture';import{randomUUID}from'node:crypto';import{createPrismaClient}from'@/lib/prisma-factory';import bcrypt from'bcryptjs';const prisma=createPrismaClient();test.afterAll(async()=>{await prisma.$disconnect();});
test('private content never enters HTML or direct child RSC responses (#528)',async({request:req,page},testInfo)=>{
const[password,slug,sentinel]=[randomUUID(),`private-probe-${randomUUID()}`,`Private session ${randomUUID()}`];const event=await prisma.event.create({data:{
name:'Private probe',description:'Hidden description',logoUrl:'/hidden-logo.svg',xHandle:'hidden-social',customHeadScripts:'<meta name="hidden-head" content="private">',gaMeasurementId:'G-PRIVATEPROBE',slug,visibility:'PRIVATE',accessPasswordHash:await bcrypt.hash(password,10),
status:'PUBLISHED',scheduleStatus:'PUBLISHED',startDate:new Date('2026-01-01'),endDate:new Date('2026-01-03'),
sessions:{create:{title:sentinel,speakerName:'Probe speaker',isPublished:true,
startTime:new Date('2026-01-02T10:00:00Z'),endTime:new Date('2026-01-02T11:00:00Z')}},
},include:{sessions:{select:{id:true}}}});const sponsor=await prisma.sponsor.create({data:{companyName:'Hidden sponsor',contactName:'Fixture',contactEmail:'fixture@example.invalid'}});
const tier=await prisma.sponsorTier.create({data:{eventId:event.id,name:'Hidden tier',price:0,benefits:[],logoSize:'small'}});await prisma.eventSponsor.create({data:{eventId:event.id,sponsorId:sponsor.id,tierId:tier.id}});try{
for(const path of[`/api/public/quote-card-data?eventSlug=${slug}&quoteId=probe`,
`/api/public/session-card-data?eventSlug=${slug}&sessionId=probe`,
`/api/public/brand?slug=${slug}`,
`/api/og/quote-card?eventSlug=${slug}&quoteId=probe`,
`/api/og/speaker-card?eventSlug=${slug}&sessionId=probe`,
`/api/events/${slug}/tickets/validate-discount?code=probe`,
]){const res=await req.get(path,{maxRedirects:0});expect(res.status(),path).toBe(401);expect(await res.text()).not.toContain(sentinel);expect(res.headers()['cache-control']).toBe('private, no-store');}
for(const headers of[{},{RSC:'1'}]as Record<string,string>[]){
const res=await req.get(`/events/${slug}/access`,{headers});expect(res.status()).toBe(200);expect(res.headers()['content-type']).toContain(headers.RSC?'text/x-component':'text/html');
const body=await res.text();for(const copy of['Private event','Enter the access password shared with you to continue.'])expect(body).toContain(copy);
for(const privateItem of['Private probe','Hidden description','hidden-logo','hidden-social','hidden-head','G-PRIVATEPROBE',sentinel,'Probe speaker','Hidden sponsor'])expect(body).not.toContain(privateItem);}
await page.goto(`/events/${slug}/access?next=/events/${slug}/register/group`);await expect(page.getByPlaceholder('Enter password')).toBeVisible();expect(await page.locator('body').innerText()).toBe('Private event\n\nEnter the access password shared with you to continue.\n\nAccess password\nContinue');
if(['desktop-chrome','mobile'].includes(testInfo.project.name))await page.screenshot({path:`.audit/fix9/locked-${testInfo.project.name==='mobile'?'mobile':'desktop'}.png`,fullPage:true});await page.getByLabel('Access password').fill(password);
await page.getByRole('button',{name:'Continue',exact:true}).click();await page.waitForURL((url)=>url.pathname===`/events/${slug}/register/group`);await expect(page.locator('[data-event-theme]')).toBeVisible();
await page.evaluate(()=>{Object.assign(window,{shellNavigationProbe:true});});await page.getByRole('link',{name:'Schedule',exact:true}).first().click();await page.waitForURL((url)=>url.pathname===`/events/${slug}/schedule`);
await expectFullShell(page);
expect(await page.evaluate(()=>Reflect.get(window,'shellNavigationProbe'))).toBe(true);if(['desktop-chrome','mobile'].includes(testInfo.project.name))await page.screenshot({path:`.audit/fix9/shell-${testInfo.project.name}.png`,fullPage:true});
const unlocked=await page.evaluate(async(url)=>{
const res=await fetch(url);return{status:res.status,body:await res.text()};},`/api/public/session-card-data?eventSlug=${slug}&sessionId=${event.sessions[0].id}`);expect(unlocked.status).toBe(200);expect(JSON.parse(unlocked.body).title).toBe(sentinel);
// Exercise the production child RSC, share kit, edge renderer and its data route with real unlocks.
const ownedId = event.sessions[0].id;
// The renderer deliberately forwards credentials only to a configured HTTPS origin.
const httpsCards = process.env.NEXT_PUBLIC_APP_URL?.startsWith('https:') === true;
const foreign = await prisma.event.create({ data: {
  slug: `other-private-${randomUUID()}`, name: 'Other private gathering', visibility: 'PRIVATE',
  accessPasswordHash: await bcrypt.hash(randomUUID(), 10), status: 'PUBLISHED', scheduleStatus: 'PUBLISHED',
  startDate: new Date('2026-01-01'), endDate: new Date('2026-01-03'),
  sessions: { create: { title: 'Foreign hidden talk', speakerName: 'Foreign speaker', isPublished: true,
    startTime: new Date('2026-01-02T10:00:00Z'), endTime: new Date('2026-01-02T11:00:00Z') } },
}, include: { sessions: { select: { id: true } } } });
try {
  const sharePath = `/events/${slug}/speakers/${ownedId}/share`;
  for (const path of [`/events/${slug}/schedule/${ownedId}`, sharePath]) {
    for (const headers of [{}, { RSC: '1', 'next-url': `/events/${slug}/access` }] as Record<string, string>[]) {
      const response = await page.request.get(path, { headers });
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toContain(headers.RSC ? 'text/x-component' : 'text/html');
      expect(await response.text()).toContain(sentinel);
      const locked = await req.get(path, { headers, maxRedirects: 0 });
      expect([307, 308]).toContain(locked.status());
      expect(await locked.text()).not.toContain(sentinel);
    }
  }
  const cookie = (await page.context().cookies()).find((entry) => entry.name.startsWith('cos_evt_access_'))!;
  for (const path of ['/api/public/session-card-data', '/api/og/speaker-card']) {
    const url = `${path}?eventSlug=${slug}&sessionId=${ownedId}`;
    const allowed = await page.request.get(url);
    const imagePath = path.includes('/og/');
    expect(allowed.status()).toBe(imagePath && !httpsCards ? 502 : 200);
    if (imagePath && !httpsCards) {
      expect(await allowed.text()).toBe('Speaker card data unavailable');
    } else if (imagePath) {
      expect(allowed.headers()['cache-control']).toBe('private, no-store');
      expect(allowed.headers()['content-type']).toContain('image/png');
      expect((await allowed.body()).length).toBeGreaterThan(1000);
    } else {
      expect(allowed.headers()['cache-control']).toBe('private, no-store');
      expect((await allowed.json()).title).toBe(sentinel);
    }
    for (const value of ['invalid', `${cookie.value}invalid`]) {
      const denied = await req.get(url, { headers: { cookie: `${cookie.name}=${value}` } });
      expect(denied.status()).toBe(401);
      expect(await denied.text()).not.toContain(sentinel);
    }
    for (const id of [foreign.sessions[0].id, 'missing-session']) {
      const denied = await page.request.get(`${path}?eventSlug=${slug}&sessionId=${id}`);
      expect(denied.status()).toBe(path.includes('/og/') && !httpsCards ? 502 : 404);
      expect(await denied.text()).not.toContain('Foreign hidden talk');
    }
    const wrongEvent = await page.request.get(`${path}?eventSlug=${foreign.slug}&sessionId=${foreign.sessions[0].id}`);
    expect(wrongEvent.status()).toBe(401);
    expect(await wrongEvent.text()).not.toContain('Foreign hidden talk');
  }
  for (const path of [`/events/${slug}/speakers/${foreign.sessions[0].id}/share`, `/events/${slug}/schedule/${foreign.sessions[0].id}`]) {
    const response = await page.request.get(path, { headers: { RSC: '1' } });
    const body = await response.text();
    expect([200, 404]).toContain(response.status());
    if (response.status() === 200) expect(body).toContain('NEXT_HTTP_ERROR_FALLBACK;404');
    expect(body).not.toContain('Foreign hidden talk');
  }
  const wrongTokenChild = await req.get(sharePath, { headers: { RSC: '1', cookie: `${cookie.name}=invalid` }, maxRedirects: 0 });
  expect([307, 308]).toContain(wrongTokenChild.status());
  expect(await wrongTokenChild.text()).not.toContain(sentinel);
  await page.goto(sharePath);
  await expect(page.getByRole('heading', { name: /speaker/i }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'View your session →', exact: true })).toBeVisible();
  await page.screenshot({ path: `.audit/774f1/private-share-${testInfo.project.name}.png`, fullPage: true });
  await page.evaluate(() => { Object.assign(window, { privateShareNavigationProbe: true }); });
  await page.getByRole('link', { name: 'Schedule', exact: true }).first().click();
  await page.waitForURL((url) => url.pathname === `/events/${slug}/schedule`);
  expect(await page.evaluate(() => Reflect.get(window, 'privateShareNavigationProbe'))).toBe(true);
  await expectFullShell(page);
  for (const data of [{ isPublished: false }, { isPublished: true, sessionType: 'BREAK' as const }]) {
    await prisma.session.update({ where: { id: ownedId }, data });
    for (const path of ['/api/public/session-card-data', '/api/og/speaker-card']) {
      const denied = await page.request.get(`${path}?eventSlug=${slug}&sessionId=${ownedId}`);
      expect(denied.status()).toBe(path.includes('/og/') && !httpsCards ? 502 : 404);
      expect(await denied.text()).not.toContain(sentinel);
    }
    const child = await page.request.get(sharePath, { headers: { RSC: '1' } });
    const body = await child.text();
    expect([200, 404]).toContain(child.status());
    if (child.status() === 200) expect(body).toContain('NEXT_HTTP_ERROR_FALLBACK;404');
    expect(body).not.toContain(sentinel);
  }
  await prisma.session.update({ where: { id: ownedId }, data: { isPublished: true, sessionType: 'TALK' } });
  await prisma.event.update({ where: { id: event.id }, data: { scheduleStatus: 'DRAFT' } });
  for (const path of ['/api/public/session-card-data', '/api/og/speaker-card']) {
    const denied = await page.request.get(`${path}?eventSlug=${slug}&sessionId=${ownedId}`);
    expect(denied.status()).toBe(path.includes('/og/') && !httpsCards ? 502 : 404);
    expect(await denied.text()).not.toContain(sentinel);
  }
  await prisma.event.update({ where: { id: event.id }, data: { scheduleStatus: 'PUBLISHED' } });
} finally { await prisma.event.delete({ where: { id: foreign.id } }); }
const scenarios:Record<string,string>[]=[{},{RSC:'1','next-url':`/events/${slug}/access`,'x-pathname':`/events/${slug}/access`,'x-invoke-path':`/events/${slug}/access`}];for(const headers of scenarios){
let url=`/events/${slug}/schedule`;let res=await req.get(url,{headers,maxRedirects:0});
      // Follow only Next's RSC cache-key normalization, never the access redirect under test.
for(let i=0;i<3&&res.headers().location?.includes('_rsc=');i++){
url=res.headers().location;res=await req.get(url,{headers,maxRedirects:0});}
expect.soft(await res.text()).not.toContain(sentinel);expect.soft(res.status()).toBe(307);expect.soft(res.headers().location).toContain(`/events/${slug}/access`);}
for(const data of[{status:'DRAFT'as const},{status:'PUBLISHED'as const,accessPasswordHash:null}]){
await prisma.event.update({where:{id:event.id},data});for(const headers of[{},{RSC:'1'}]as Record<string,string>[])for(const client of[req,page.request]){
for(const path of[`/events/${slug}/access`,`/events/missing-${slug}/access`]){
const res=await client.get(path,{headers});expect([res.status(),await res.text()]).toEqual([404,'']);}
}
}
await prisma.event.update({where:{id:event.id},data:{status:'DRAFT'}});
const report=await prisma.promoterReport.create({data:{eventId:event.id,promoterName:'Fixture',promoterEmail:'report@example.invalid',reportType:'REGISTRATION_SUMMARY',reportData:{metric:'Capability-only report payload'}}});
expect((await req.get(`/reports/${report.token}`)).status()).toBe(200);await page.goto(`/reports/${report.token}`);await expect(page.getByText('Capability-only report payload')).toBeVisible();await expect(page.getByRole('button',{name:'Print report'})).toBeVisible();
await expect(page.locator('[data-event-theme]')).toHaveCount(0);await expect(page.getByRole('contentinfo')).toHaveCount(0);
await prisma.event.update({where:{id:event.id},data:{status:'PUBLISHED',visibility:'PUBLIC',ticketSaleOpen:true,ticketTypes:{create:{name:'Group pass',price:0,quantity:2}}}});
await page.goto(`/events/${slug}/register/group`);await expect(page.getByPlaceholder('Purchaser first name')).toBeVisible();await expectFullShell(page);}finally{await prisma.event.delete({where:{id:event.id}});await prisma.sponsor.delete({where:{id:sponsor.id}});}
});test('public event assets load without an event lookup or unlock (#528)',async({request:req})=>{
for(const asset of['logo.svg','feature.webp','sizzle-poster.jpg']){
const res=await req.get(`/events/ai-space-jam/${asset}`,{maxRedirects:0});expect(res.status()).toBe(200);expect(res.headers()['content-type']).toMatch(/^image\//);expect((await res.body()).length).toBeGreaterThan(0);}
});
