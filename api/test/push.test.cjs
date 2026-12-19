process.env.RESOURCE_GROUP_PREFIX = 'test';
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const webpush = require('web-push');
process.env.WEB_PUSH_VAPID_KEYS = JSON.stringify(webpush.generateVAPIDKeys());
const Module = require('node:module');
const original = Module._load;
const rows = new Map();
const sent = [];
const notices = [];
let noticeStatus = "Succeeded";
let mockSend;
const rowKey = (pk,rk) => `${pk}|${rk}`;
const seed = (pk,rk,props) => rows.set(rowKey(pk,rk), {partitionKey:pk,rowKey:rk,etag:'version',...props});
class TableClient {
 constructor(_url,table){this.table=table;}
 async deleteEntity(pk,rk) { rows.delete(rowKey(pk,rk)); }
 async getEntity(pk,rk) {
  if(this.table==='guids' && pk==='user' && rk==='user_a')return {name:'Member'};
  const row=rows.get(rowKey(pk,rk));if(!row)throw Object.assign(Error(),{statusCode:404});return {...row};}
 async updateEntity(row,mode,options) {
  const previous=await this.getEntity(row.partitionKey,row.rowKey);
  if(options?.etag && options.etag!==previous.etag)throw Object.assign(Error(),{statusCode:412});
  rows.set(rowKey(row.partitionKey,row.rowKey), mode==='Merge'?{...previous,...row}:row);
 }
 async *listEntities({queryOptions:{filter}}) {
  for(const row of [...rows.values()]) {
   const fields=[...filter.text.matchAll(/(PartitionKey|push_endpoint|url|origin) eq /g)].map(m=>m[1]==='PartitionKey'?'partitionKey':m[1]);
   if(fields.every((field,i)=>row[field]===filter.values[i]))yield {...row};
  }
 }
}
Module._load=function(id){
 if(id==='@azure/communication-email')return {EmailClient:class {
  async beginSend(message){notices.push(message);return {pollUntilDone:async()=>({status:noticeStatus})};}
 }};
 if(id==='web-push')return {...webpush,sendNotification:(...args)=>mockSend(...args)};
 if(id==='@azure/data-tables')return {TableClient,odata:(strings,...values)=>({text:strings.join(''),values})};
 if(id==='@azure/identity')return {DefaultAzureCredential:class{}};
 if(id==='@azure/functions')return {app:{http(){}}};
 return original.apply(this,arguments);
};
const {systemManifest}=require('../dist/src/functions/systemManifest');
const {userDevices}=require('../dist/src/functions/userDevices');
const {userPush}=require('../dist/src/functions/userPush');
const {doSendPush}=require('../dist/src/helpers/doSendPush');
const {buildSignedMessage}=require('../dist/src/helpers/doSignatureVerification');
const context={warn(){},log(){}};
const endpoint='https://fcm.googleapis.com/fcm/send/test';
const browserKey=crypto.createECDH('prime256v1');browserKey.generateKeys();
const subscription={endpoint,keys:{p256dh:browserKey.getPublicKey().toString('base64url'),auth:crypto.randomBytes(16).toString('base64url')}};
let deviceKeys;
beforeEach(()=>{
 rows.clear();sent.length=0;
 deviceKeys=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 seed('user_a','device_a',{key:deviceKeys.publicKey.export({format:'der',type:'spki'}).toString('base64')});
 mockSend=async(sub,payload,options)=>{sent.push({sub,payload:JSON.parse(payload),options});return {statusCode:201};};
});
after(()=>{Module._load=original;});
test('device count and confirmed revocation are scoped to the signed user and preserve this device',async()=>{
 seed('user','user_a',{email:'member@example.test'});
 seed('user_a','device_b',{key:'other',push_endpoint:endpoint});
 seed('user_a','device_c',{key:'old'});
 seed('user_a','metadata',{});
 seed('user_b','device_b',{key:'unrelated'});
 const url='https://api.example/api/user/devices';
 const send=async(revokeOthers,tamper=false)=>{
  const body={timestamp:Date.now(),data:{revokeOthers}};
  const message=buildSignedMessage({callerId:'user_a',deviceId:'device_a',url,body});
  const signature=crypto.sign('sha256',Buffer.from(message),{key:deviceKeys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
  if(tamper) body.data.revokeOthers=true;
  return userDevices({url,json:async()=>({...body,caller_id:'user_a',device_id:'device_a',signature})},context);
 };
 const counted=await send(false);
 assert.deepEqual(counted.jsonBody.result,{count:3,removed:0});
 assert.equal(counted.jsonBody.message,'3 registered devices');
 assert.equal((await send(false,true)).status,401);
 assert.equal(rows.size,6);
 assert.equal(notices.length,0);
 const removed=await send(true);
 assert.deepEqual(removed.jsonBody.result,{count:1,removed:2});
 assert.equal(removed.jsonBody.message,'2 other devices removed');
 assert.deepEqual([...rows.keys()],['user_a|device_a','user|user_a','user_a|metadata','user_b|device_b']);
 const repeated=await send(true);
 assert.equal(repeated.jsonBody.result.count,1);
 assert.equal(repeated.jsonBody.message,'No other devices to remove');
 assert.equal(notices.length,1);
 assert.equal(notices[0].recipients.to[0].address,'member@example.test');
 assert.equal(notices[0].content.plainText,"2 devices were removed from your Intra Club account. If you didn't request this, contact support by replying to this email.\n\nThanks,\n🤖 Intra Club Bot");
 seed('user_a','device_d',{key:'another'});
 assert.equal((await send(true)).jsonBody.message,'1 other device removed');
 assert.equal(notices[1].content.subject,'1 device was removed from your Intra Club account');
 seed('user_a','device_e',{key:'last'});
 noticeStatus='Failed';
 let logged=false;
 context.error=()=>{logged=true;};
 try {
  assert.equal((await send(true)).jsonBody.result.count,1);
  assert.equal(logged,true);
  assert.equal(rows.has('user_a|device_e'),false);
 } finally {
  noticeStatus='Succeeded';
  delete context.error;
 }
});
function request(sub=subscription,valid=true){
 const url='https://api.example/api/user/push';
 const body={timestamp:Date.now(),data:{subscription:sub}};
 const signature=crypto.sign('sha256',Buffer.from(buildSignedMessage({callerId:'user_a',deviceId:'device_a',url,body})),{key:deviceKeys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
 return {url,headers:new Headers({origin:'https://app.example'}),json:async()=>({caller_id:'user_a',device_id:'device_a',signature:valid?signature:'bad',...body})};
}
test('signed registration merges subscription into existing device, preserving its authentication key',async()=>{
 const key=rows.get('user_a|device_a').key;
 assert.equal((await userPush(request(),context)).status,200);
 const row=rows.get('user_a|device_a');assert.equal(row.key,key);assert.equal(row.origin,'https://app.example');assert.equal(row.push_endpoint,endpoint);
 assert.equal(rows.size,1);
 assert.equal((await userPush(request(null),context)).status,200);assert.equal(rows.get('user_a|device_a').push_endpoint,'');assert.equal(rows.get('user_a|device_a').key,key);
});
test('registration rejects invalid signatures and non-provider endpoints',async()=>{
 assert.equal((await userPush(request(subscription,false),context)).status,401);
 for(const invalid of ['https://localhost/private','http://fcm.googleapis.com/test','https://fcm.googleapis.com.evil.test/test','https://fcm.googleapis.com:444/test'])
  assert.equal((await userPush(request({...subscription,endpoint:invalid}),context)).status,400);
 assert.equal(rows.get('user_a|device_a').push_endpoint,undefined);
});
test('rebinding a browser clears previous account/device binding without deleting their auth key',async()=>{
 seed('user_old','device_old',{key:'old-key',push_endpoint:endpoint});
 assert.equal((await userPush(request(),context)).status,200);
 assert.equal(rows.get('user_old|device_old').key,'old-key');assert.equal(rows.get('user_old|device_old').push_endpoint,'');
});
test('fan-out excludes actor, deduplicates subscriptions and preserves payload within the club',async()=>{
 seed('club','club_a',{url:'app.example'});
 seed('match_1','ladder_a',{});
 seed('ladder_a','club_a',{});
 await userPush(request(),context);
 seed('user_a','device_duplicate',{...rows.get('user_a|device_a'),partitionKey:'user_a',rowKey:'device_duplicate'});
 seed('user_b','device_b',{origin:'https://app.example',push_endpoint:endpoint+'2',push_p256dh:subscription.keys.p256dh,push_auth:subscription.keys.auth});
 const result=await doSendPush({userIds:['user_a','user_a','user_b','user_actor'],exceptUserId:'user_actor',heading:'Challenge',content:'Play now',path:'match/match_1',collapseId:'match_1'},context);
 assert.equal(result,true);assert.equal(sent.length,2);
 assert.deepEqual(sent.map(s=>s.payload.url),['https://app.example/match/match_1','https://app.example/match/match_1']);
 assert.equal(sent[0].payload.tag,'match_1');assert.equal(sent[0].payload.title,'Challenge');
 // Real web-push encryption and VAPID signing, without contacting an external provider.
 const details=webpush.generateRequestDetails(sent[0].sub,JSON.stringify(sent[0].payload),sent[0].options);
 assert.ok(details.body.length>0);assert.match(details.headers.Authorization,/^vapid /);assert.equal(details.headers['Content-Encoding'],'aes128gcm');
});
test('expired endpoints are cleared while auth survives; transient failures retain the subscription',async()=>{
 await userPush(request(),context);
 seed('club','club_a',{url:'app.example'});
 const message={userIds:['user_a'],heading:'Test',content:'Update',path:'/',clubId:'club_a'};
 mockSend=async()=>{throw {statusCode:503};};
 assert.equal(await doSendPush(message,context),false);assert.equal(rows.get('user_a|device_a').push_endpoint,endpoint);
 mockSend=async()=>{throw {statusCode:410};};
 assert.equal(await doSendPush(message,context),false);assert.equal(rows.get('user_a|device_a').push_endpoint,'');assert.ok(rows.get('user_a|device_a').key);
});


test('manifest selects the club for the visiting origin and keeps navigation on that origin',async()=>{
 seed('club','club_next',{name:'Next Club',url:'next.intra.club',foreground:'#00BFFF',background:'#B67233'});
 const result=await systemManifest({query:new URLSearchParams({origin:'https://next.intra.club'})});
 assert.equal(result.status,200);assert.equal(result.headers['Content-Type'],'application/manifest+json');
 assert.equal(result.jsonBody.name,'Intra Club');assert.equal(result.jsonBody.short_name,'Intra Club');assert.equal(result.jsonBody.theme_color,'#B67233');assert.equal(result.jsonBody.background_color,'#B67233');
 assert.equal(result.jsonBody.start_url,'https://next.intra.club/');assert.equal(result.jsonBody.scope,'https://next.intra.club/');
 assert.equal(result.jsonBody.icons[0].src,'https://testxsa.blob.core.windows.net/public/club_next_192.png');
 assert.equal(result.jsonBody.icons[0].sizes,'192x192');assert.equal(result.jsonBody.icons[1].sizes,'512x512');assert.equal(result.jsonBody.icons[1].src,'https://testxsa.blob.core.windows.net/public/club_next_512.png');
 for(const origin of ['https://unknown.example','https://next.intra.club/path','http://next.intra.club','not-a-url'])
  assert.equal((await systemManifest({query:new URLSearchParams({origin})})).status,404);
});
test('a shared account receives pushes only on the club that owns the event',async()=>{
 await userPush(request(),context);
 seed('club','club_a',{name:'Club A',url:'app.example'});
 seed('club','club_b',{name:'Club B',url:'other.example'});
 seed('match_a','ladder_a',{});
 seed('match_a','club_a',{});
 seed('ladder_a','club_a',{});
 seed('match_a','pair_shared',{});
 seed('pair_shared','ladder_b',{});
 seed('round_b','team_b',{});
 seed('team_b','club_b',{});
 seed('user_a','device_other',{origin:'https://other.example',push_endpoint:endpoint+'other',push_p256dh:subscription.keys.p256dh,push_auth:subscription.keys.auth});
 for (const path of ['match/match_a', 'round/round_b'])
  assert.equal(await doSendPush({userIds:['user_a'],heading:'Update',content:'Updated',path},context),true);
 assert.deepEqual(sent.map(s=>s.payload.url),['https://app.example/match/match_a','https://other.example/round/round_b']);
 assert.deepEqual(sent.map(s=>s.payload.icon),['https://testxsa.blob.core.windows.net/public/club_a.jpg','https://testxsa.blob.core.windows.net/public/club_b.jpg']);
 assert.deepEqual(sent.map(s=>s.payload.badge),sent.map(s=>s.payload.icon));
});

test('generic destinations use the event owner even when its creation request was deleted',async()=>{
 await userPush(request(),context);
 seed('club','club_a',{url:'app.example'});
 seed('group_a','club_a',{});
 const message={userIds:['user_a'],heading:'Rejected',content:'Update'};
 assert.equal(await doSendPush({...message,entityId:'group_a'},context),true);
 assert.equal(await doSendPush({...message,clubId:'club_a',entityId:'team_deleted'},context),true);
 assert.equal(await doSendPush({...message,entityId:'team_missing'},context),false);
 seed('team_ambiguous','club_a',{});
 seed('team_ambiguous','club_b',{});
 assert.equal(await doSendPush({...message,entityId:'team_ambiguous'},context),false);
 assert.deepEqual(sent.map(s=>s.payload.url),Array(2).fill('https://app.example/club/club_a'));
});
