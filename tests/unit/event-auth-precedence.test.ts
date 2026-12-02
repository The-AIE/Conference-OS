/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import{createRequire}from'node:module';import{NextRequest,NextResponse}from'next/server';import{afterEach,beforeEach,expect,it,vi}from'vitest';import{isProtectedRouteFallback}from'@/lib/middleware/routes';
const mocks=vi.hoisted(()=>({embed:vi.fn(),gate:vi.fn(),domain:vi.fn(),event:vi.fn(),member:vi.fn(),authenticate:vi.fn(),user:vi.fn()}));vi.mock('@/lib/db',()=>({prisma:{embedConfig:{findUnique:mocks.embed},event:{findUnique:mocks.event},eventMember:{findFirst:mocks.member}}}));
vi.mock('@/lib/event-member',()=>({getEventMemberAccess:mocks.member}));vi.mock('@/lib/middleware/event-access',async(original)=>({...await original<typeof import('@/lib/middleware/event-access')>(),enforceEventAccess:mocks.gate}));
vi.mock('@/lib/middleware/custom-domain',()=>({rewriteCustomDomainHost:mocks.domain}));vi.mock('@clerk/nextjs/server',()=>({clerkClient:async()=>({authenticateRequest:mocks.authenticate,users:{getUser:mocks.user}})}));
import{clerkIdentityProvider}from'@/lib/identity/clerk';const{getEventMemberAccess}=await vi.importActual<typeof import('@/lib/event-member')>('@/lib/event-member');const require=createRequire(import.meta.url);const clerkPath=require.resolve('@clerk/nextjs/server');
type Callback=(auth:unknown,req:NextRequest)=>Promise<Response>;
function installClerk(run:(callback:Callback,req:NextRequest)=>Response|Promise<Response>){
require.cache[clerkPath]={exports:{createRouteMatcher:()=>(req:NextRequest)=>isProtectedRouteFallback(req.nextUrl.pathname),clerkMiddleware:(callback:Callback)=>(req:NextRequest)=>run(callback,req)}}as NodeModule;
}
const original=require.cache[clerkPath];afterEach(()=>{
if(original)require.cache[clerkPath]=original;else delete require.cache[clerkPath];vi.unstubAllGlobals();vi.unstubAllEnvs();vi.resetModules();});const paths=[
'/organizer/events/gated','/organizer/events/gated/crm/pipeline','/organizer/events/gated/cfp',
'/organizer/admin','/reviewer','/organizer/admin/integrations','/organizer/admin/esp',
'/organizer/events/gated/integrations','/organizer/events/gated/esp','/sponsor/onboarding/invite',
'/dashboard','/profile','/promoter','/speaker','/checkin','/setup',
'/events/gated/me','/events/gated/privacy','/api/admin','/api/comms','/api/profile','/api/meetup','/api/inngest',
];it.each([false,true])('auth precedes event and domain gates (Clerk=%s)',async(configured)=>{
for(const key of['CLERK_SECRET_KEY','NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY'])vi.stubEnv(key,configured?'configured':'');
const denied=new Error('authentication required');const protect=vi.fn().mockRejectedValue(denied);const auth=Object.assign(vi.fn().mockResolvedValue({userId:'fixture'}),{protect});installClerk((callback,req)=>callback(auth,req));vi.resetModules();const{default:middleware}=await import('@/middleware');for(const path of paths)for(const refuses of[false,true]){
mocks.gate.mockClear().mockResolvedValue(refuses?new NextResponse(null,{status:401}):null);mocks.domain.mockClear().mockResolvedValue(NextResponse.rewrite('https://conference.example/events/gated'));protect.mockClear();const req=new NextRequest(`https://conference.example${path}`);
if(configured){
await expect(middleware(req),path).rejects.toBe(denied);expect(protect,path).toHaveBeenCalledOnce();}else{
const res=await middleware(req);expect(res.status,path).toBe(307);expect(new URL(res.headers.get('location')!).pathname,path).toBe(path.startsWith('/organizer/events/')?'/demo-preview':'/setup-required');}
expect(mocks.gate,path).not.toHaveBeenCalled();expect(mocks.domain,path).not.toHaveBeenCalled();}
if(configured){
protect.mockResolvedValue(undefined);mocks.gate.mockResolvedValue(new NextResponse(null,{status:401}));expect((await middleware(new NextRequest('https://conference.example/events/gated/me'))).status).toBe(401);expect(mocks.gate).toHaveBeenCalledOnce();}});
it('preserves Clerk renewal before event checks',async()=>{
const real=await vi.importActual<typeof import('@/lib/middleware/event-access')>('@/lib/middleware/event-access');mocks.gate.mockImplementation(real.enforceEventAccess);mocks.domain.mockResolvedValue(null);const renewal=NextResponse.redirect('https://identity.example/renew');
renewal.cookies.set('renewal','fixture',{httpOnly:true,secure:true});let handshake=true;mocks.member.mockResolvedValue(null);installClerk((callback,req)=>handshake?renewal:callback({},req));mocks.event.mockClear().mockResolvedValue({id:'gated',slug:'gated',status:'PUBLISHED',visibility:'PRIVATE',accessPasswordHash:'hash'});
vi.resetModules();const{default:middleware}=await import('@/middleware');const req=new NextRequest('https://conference.example/api/events/gated/tickets/validate-discount');const res=await middleware(req);
expect(res.status).toBe(307);expect(res.headers.get('location')).toBe('https://identity.example/renew');expect(res.headers.get('set-cookie')).toBe(renewal.headers.get('set-cookie'));expect(mocks.event).not.toHaveBeenCalled();handshake=false;expect((await middleware(req)).status).toBe(401);
mocks.member.mockResolvedValue({kind:'member',clerkUserId:'staff',eventMemberRole:'ADMIN'});expect((await middleware(req)).status).toBe(200);});beforeEach(()=>{
for(const key of['CLERK_SECRET_KEY','NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY'])vi.stubEnv(key,'configured');
mocks.authenticate.mockResolvedValue({toAuth:()=>({userId:'staff'})});mocks.user.mockResolvedValue({id:'staff',publicMetadata:{role:'attendee'}});mocks.member.mockResolvedValue({id:'membership',userId:'staff',status:'ACTIVE',role:'ADMIN'});});
it('authenticates request identity before event membership',async()=>{
const req=new Request('https://conference.example/events/gated');const access=await getEventMemberAccess('event',()=>clerkIdentityProvider.resolveRequestActor!(req));expect(access).toMatchObject({kind:'member',clerkUserId:'staff',eventMemberRole:'ADMIN'});expect(mocks.authenticate).toHaveBeenCalledWith(req);
expect(mocks.member.mock.calls.at(-1)?.[0].where).toEqual({eventId:'event',status:'ACTIVE',OR:[{userId:'staff'}]});mocks.member.mockResolvedValue(null);expect(await getEventMemberAccess('other-event',()=>clerkIdentityProvider.resolveRequestActor!(req))).toBeNull();});
it('rejects absent, forged, unavailable and mismatched identities',async()=>{
const req=new Request('https://conference.example/events/gated',{headers:{'x-user-id':'staff'}});mocks.authenticate.mockResolvedValue({toAuth:()=>({userId:null})});expect(await clerkIdentityProvider.resolveRequestActor!(req)).toEqual({status:'unauthenticated'});
mocks.authenticate.mockRejectedValue(new Error('unavailable'));expect(await clerkIdentityProvider.resolveRequestActor!(req)).toEqual({status:'transient_error'});mocks.authenticate.mockResolvedValue({toAuth:()=>({userId:'staff'})});mocks.user.mockResolvedValue({id:'different',publicMetadata:{role:'admin'}});
expect(await getEventMemberAccess('event',()=>clerkIdentityProvider.resolveRequestActor!(req))).toBeNull();vi.stubEnv('CLERK_SECRET_KEY','');expect(await clerkIdentityProvider.resolveRequestActor!(req)).toEqual({status:'unconfigured'});});
it.each(['embed','domain'])('runs %s handlers before Clerk handshakes',async(surface)=>{
const realGate=await vi.importActual<typeof import('@/lib/middleware/event-access')>('@/lib/middleware/event-access');mocks.gate.mockImplementation(realGate.enforceEventAccess);
const realDomain=await vi.importActual<typeof import('@/lib/middleware/custom-domain')>('@/lib/middleware/custom-domain');mocks.domain.mockImplementation(realDomain.rewriteCustomDomainHost);
const event={id:'gated',slug:'gated',status:'PUBLISHED',visibility:'PUBLIC',accessPasswordHash:null};mocks.event.mockResolvedValue(event);mocks.embed.mockResolvedValue({enabled:true,kind:'SCHEDULE',event});
const fetch=vi.fn().mockImplementation(async()=>Response.json({enabled:true,allowedDomains:['partner.example']}));vi.stubGlobal('fetch',fetch);vi.stubEnv('NEXT_PUBLIC_APP_URL','https://conference.example');
const protect=vi.fn();let authenticated=false;const auth=Object.assign(vi.fn().mockResolvedValue({userId:'staff'}),{protect});
const clerk=vi.fn((callback,req)=>authenticated?callback(auth,req):NextResponse.redirect('https://identity.example/handshake'));
installClerk(clerk);
vi.resetModules();const{default:middleware}=await import('@/middleware');
for(authenticated of[false,true]){
clerk.mockClear();fetch.mockClear();const host=surface==='embed'?'conference.example':'custom.example';
const request=(path:string)=>new NextRequest(`https://${host}${path}`,{headers:{host,origin:'https://partner.example','sec-fetch-site':'cross-site','sec-fetch-dest':'iframe',cookie:authenticated?'__session=fixture':''}});
const res=await middleware(request(surface==='embed'?'/embed/issued-embed-token/schedule':'/schedule'));
expect(res.status).toBe(200);expect(res.headers.get('location')).toBeNull();expect(clerk).not.toHaveBeenCalled();
if(surface==='embed'){expect(res.headers.get('content-security-policy')).toContain('frame-ancestors https://partner.example');expect(fetch).toHaveBeenCalledOnce();}
else{expect(res.headers.get('x-middleware-rewrite')).toBe('https://custom.example/events/gated/schedule');expect(res.headers.get('x-event-slug')).toBe('gated');
mocks.event.mockResolvedValue({...event,visibility:'PRIVATE'});mocks.member.mockResolvedValue(null);expect((await middleware(request('/schedule'))).status).toBe(404);expect(clerk).not.toHaveBeenCalled();mocks.event.mockResolvedValue(event);}
const ordinary=await middleware(request('/profile'));expect(clerk).toHaveBeenCalledOnce();expect(ordinary.status).toBe(authenticated?200:307);
expect(ordinary.headers.get('location')).toBe(authenticated?null:'https://identity.example/handshake');expect(protect).toHaveBeenCalledTimes(authenticated?1:0);
}
});
