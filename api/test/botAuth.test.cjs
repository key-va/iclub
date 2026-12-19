process.env.RESOURCE_GROUP_PREFIX='test';
const {test,beforeEach,after}=require('node:test');
const assert=require('node:assert/strict');const crypto=require('node:crypto');
const Module=require('node:module');const original=Module._load;
const stores={ops:new Map(),guids:new Map(),auths:new Map()};let deletes=0,exportsCount=0,authReads=0;
const transactions=[];
const restoreFiles=new Map();
let exportedClub;
let activeTransactions=0,maxActiveTransactions=0,failDeletes=false;
const key=(pk,rk)=>`${pk}|${rk}`;
const seed=(table,pk,rk,props={})=>stores[table].set(key(pk,rk),{partitionKey:pk,rowKey:rk,...props});
class TableClient{
 constructor(url,table){this.table=table;}
 async getEntity(pk,rk){if(this.table==='auths')authReads++;const row=stores[this.table].get(key(pk,rk));if(!row)throw {statusCode:404};return {...row};}
 async *listEntities(options={}){
  const filter=options.queryOptions?.filter;
  const fields=filter?[...filter.text.matchAll(/(PartitionKey|url) eq /g)].map(m=>m[1]==='PartitionKey'?'partitionKey':m[1]):[];
  for(const row of [...stores[this.table].values()])if(fields.every((field,i)=>row[field]===filter.values[i]))yield {...row};
 }
 async updateEntity(row,mode){assert.equal(mode,'Merge');Object.assign(stores[this.table].get(key(row.partitionKey,row.rowKey)),row);}
 async deleteEntity(pk,rk){if(this.table!=='ops')deletes++;stores[this.table].delete(key(pk,rk));}
 async createEntity(row){if(this.table==='ops' && stores.ops.has(key(row.partitionKey,row.rowKey)))throw {statusCode:409};stores[this.table].set(key(row.partitionKey,row.rowKey),{...row});return {etag:'v1'};}
 async submitTransaction(actions){
  assert.ok(actions.length>0 && actions.length<=100);
  assert.equal(new Set(actions.map(([,row])=>row.partitionKey)).size,1);
  transactions.push([actions[0][0],actions.length]);
  maxActiveTransactions=Math.max(maxActiveTransactions,++activeTransactions);
  try {
   await new Promise(resolve=>setImmediate(resolve));
   if(actions[0][0]==='delete' && failDeletes && deletes>0)throw Error('Delete transaction failed');
   for(const [action,row] of actions){
    if(action==='delete'){
     await this.deleteEntity(row.partitionKey,row.rowKey);
    }else{
     assert.ok(['create','upsert'].includes(action));
     await this.createEntity(row);
    }
   }
  } finally {
   activeTransactions--;
  }
 }

}
Module._load=function(id){
 if(id==='@azure/functions')return {app:{http(){}}};
 if(id==='@azure/identity')return {DefaultAzureCredential:class{}};
 if(id==='@azure/data-tables')return {TableClient,odata:(strings,...values)=>({text:strings.join(''),values})};
 if(id==='@azure/storage-blob')return {BlobServiceClient:class {
  getContainerClient(container){
   assert.ok(['private','backup'].includes(container));
   return {getBlockBlobClient:name=>({
    uploadData:async bytes=>{assert.equal(container,'backup');restoreFiles.set(name,JSON.parse(bytes.toString()));},
    delete:async options=>{assert.equal(options.conditions.leaseId,'test-lease');restoreFiles.delete(name);},
    getBlobLeaseClient:()=>({

     leaseId:'test-lease',
     acquireLease:async()=>{assert.equal(container,"backup");if(!restoreFiles.has(name))throw {statusCode:404};},
     releaseLease:async()=>{}
    }),
    downloadToBuffer:async()=>Buffer.from(JSON.stringify(restoreFiles.get(name)))
   })};
  }
 }};
 if(id.endsWith('/doGuidsToPrivate')){
  const actual=original.apply(this,arguments);
  return {...actual,doGuidsToPrivate:async clubId=>{exportsCount++;exportedClub=clubId;return stores.guids.size;}};
 }
 if(id.endsWith('/doAssetFromPublic'))return {doAssetFromPublic:async()=>{}};
 return original.apply(this,arguments);
};
const {doSignatureVerification,doBotVerification,buildSignedMessage}=require('../dist/src/helpers/doSignatureVerification');
const {systemBackup,backupName}=require('../dist/src/functions/systemBackup');
const {enterGraph}=require('../dist/src/helpers/graphMaintenance');
const {systemRestore}=require('../dist/src/functions/systemRestore');
const {systemAbout}=require('../dist/src/functions/systemAbout');
const {systemManifest}=require('../dist/src/functions/systemManifest');
const {ladderDelete}=require('../dist/src/functions/ladderDelete');
const context={error(){},log(){},warn(){}};
const botId='bot_0000-00-00_00-00-00_bootstrap00b';const botKey='test-only-bot-key-never-a-real-secret';
beforeEach(()=>{Object.values(stores).forEach(s=>s.clear());deletes=exportsCount=authReads=0;transactions.length=0;restoreFiles.clear();exportedClub=undefined;activeTransactions=maxActiveTransactions=0;failDeletes=false;process.env.INTRA_CLUB_BOT_KEY=botKey;delete process.env.SYSTEM_BOT_SECRET;});
after(()=>Module._load=original);
const { entityGet, entityList } = require('../dist/src/functions/entity');
const { ladderParticipantActive } = require('../dist/src/functions/ladderParticipantActive');
const { requestClub } = require('../dist/src/helpers/requestClub');
const { requestScope } = require('../dist/src/helpers/requestScope');
const botRequest = (data, caller_id = botId, signature = botKey) => ({
    params: { ladder_id: 'ladder_a' }, headers: new Headers(),
    json: async () => ({ caller_id, signature, data })
});

test('direct graph actions require the exact bot and key', async () => {
    for (const fn of [entityGet, entityList, ladderParticipantActive]) {
        for (const [id, token] of [['user_member', botKey], ['bot_other', botKey], [botId, 'bad']])
            assert.equal((await fn(botRequest({}, id, token), context)).status, 401);
    }
    assert.equal(authReads, 0);
    assert.equal(stores.ops.size, 0);
});

test('bot reads live entities across clubs and only outgoing rows for one id', async () => {
    seed('guids', 'ladder', 'ladder_a', { state: 'archived' });
    seed('guids', 'ladder', 'ladder_b');
    seed('guids', 'ladder_a', 'user_a', { state: 'withdrawing', etag: 'v7' });
    seed('guids', 'user_a', 'ladder_a');
    const list = await entityList(botRequest({ entity_type: 'ladder' }), context);
    assert.deepEqual(list.jsonBody.data.map(row => row.rk), ['ladder_a', 'ladder_b']);
    const get = await entityGet(botRequest({ entity_id: 'ladder_a' }), context);
    assert.deepEqual(get.jsonBody.data, [
        { pk: 'ladder', rk: 'ladder_a', state: 'archived' },
        { pk: 'ladder_a', rk: 'user_a', state: 'withdrawing', et: 'v7' }
    ]);
    assert.equal((await entityGet(botRequest({ entity_id: 'ladder_missing' }), context)).status, 404);
    assert.equal((await entityList(botRequest({ entity_type: 'ladder_a' }), context)).status, 400);
});

test('without Origin only verified bots can supply an existing club for root creation', async () => {
    const client = new TableClient('', 'guids');
    seed('guids', 'club', 'club_a');
    const resolve = id => requestClub(botRequest({}), client, undefined, id);
    assert.equal(await resolve('club_a'), null);
    await requestScope.run({}, async () => {
        doBotVerification({ callerId: botId, signature: botKey });
        assert.equal(await resolve(undefined), null);
        assert.equal(await resolve('club_missing'), null);
        assert.equal((await resolve('club_a')).clubId, 'club_a');
        seed('guids', 'group_a', 'club_a');
        assert.equal((await requestClub(botRequest({}), client, 'group_a')).clubId, 'club_a');
    });
});

for (const [format, participant_id] of [['singles', 'user_a'], ['doubles', 'pair_a']]) {
    test('participant-active updates both cooling links once for ' + format, async () => {
        const id = 'ladder_a';
        seed('guids', 'ladder', id, { format, state: 'active', etag: 'l1' });
        seed('guids', id, 'club_a');
        seed('guids', participant_id.split('_')[0], participant_id);
        seed('guids', id, participant_id, { state: 'cooling', is_participant: true, rank: 2, etag: 'v2' });
        seed('guids', participant_id, id, { state: 'cooling', etag: 'v3' });
        const run = () => ladderParticipantActive(botRequest({ participant_id }));
        const row = stores.guids.get(key(id, participant_id));
        const mirror = stores.guids.get(key(participant_id, id));
        for (const state of ['away', 'busy', 'active', 'pending']) {
            row.state = mirror.state = state;
            assert.equal((await run()).status, 409);
            assert.equal(row.state, state);
            assert.equal(mirror.state, state);
        }
        row.state = 'cooling';
        assert.equal((await run()).status, 409);
        assert.equal(exportsCount, 0);
        mirror.state = 'cooling';
        assert.equal((await run()).status, 200);
        assert.equal(row.state, 'active');
        assert.equal(row.rank, 2);
        assert.equal(stores.guids.get(key(participant_id, id)).state, 'active');
        assert.equal((await run()).status, 409);
        assert.equal(exportsCount, 1);
        assert.equal(exportedClub, 'club_a');
        assert.equal(stores.ops.size, 0);
    });
}

const restore=body=>systemRestore({json:async()=>body},context);
test('bot key replaces cryptographic signature without a registered device or auth lookup',async()=>{
 await doSignatureVerification({callerId:botId,signature:botKey,url:'https://api.example/api/test'},context);
 assert.equal(authReads,0);
 await assert.rejects(doSignatureVerification({callerId:botId,signature:'wrong',url:'/api/test'}),/Invalid bot key/);
 assert.throws(()=>doBotVerification({callerId:'user_someone',signature:botKey}),/bot caller_id/);
});
test('missing or unresolved key fails closed and legacy SYSTEM_BOT_SECRET is not accepted',()=>{
 delete process.env.INTRA_CLUB_BOT_KEY;process.env.SYSTEM_BOT_SECRET=botKey;
 assert.throws(()=>doBotVerification({callerId:botId,signature:botKey}),/not configured/);
 for(const value of ['@Microsoft.KeyVault(VaultName=test;SecretName=intra-club-bot-key)','@microsoft.keyvault(unresolved)']){
  process.env.INTRA_CLUB_BOT_KEY=value;assert.throws(()=>doBotVerification({callerId:botId,signature:value}),/not configured/);
 }
});
test('normal users still require a device and a valid ECDSA signature; bot key cannot impersonate a user',async()=>{
 const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 seed('guids','user','user_test',{name:'Member'});
 seed('auths','user_test','device_test',{key:pair.publicKey.export({type:'spki',format:'der'}).toString('base64')});
 const body={timestamp:Date.now(),data:{scores:[1,2]}};
 const input={body,callerId:'user_test',deviceId:'device_test',url:'https://api.example/api/test'};
 const signature=crypto.sign('sha256',Buffer.from(buildSignedMessage(input)),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
 await doSignatureVerification({...input,signature});
 seed('guids','user','user_test',{state:'archived'});
 await assert.rejects(doSignatureVerification({...input,signature}), /archived/);
 seed('guids','user','user_test',{name:'Member'});
 await assert.rejects(doSignatureVerification({...input,signature,body:{...body,data:{scores:[2,1]}}}),/Invalid signature/);
 await assert.rejects(doSignatureVerification({...input,signature,body:{...body,timestamp:body.timestamp+1}}),/Invalid signature/);
 for(const timestamp of [undefined,null,String(body.timestamp),body.timestamp+0.5,Date.now()-130000,Date.now()+130000]){
  await assert.rejects(doSignatureVerification({...input,signature,body:{...body,timestamp}}),/timestamp/);
 }
 await assert.rejects(doSignatureVerification({...input,signature:botKey}));
 await assert.rejects(doSignatureVerification({callerId:'user_test',signature:botKey,url:input.url}),/Device ID/);
 await assert.rejects(doSignatureVerification({...input,url:'/api/other',signature}));
});
test('restore rejects unauthenticated, wrong-key and normal-user callers without deleting data',async()=>{
 seed('guids','club','club_existing',{name:'Preserved'});
 for(const auth of [{},{caller_id:botId,signature:'wrong'},{caller_id:'user_test',signature:botKey}]){
  const response=await restore({...auth,data:[]});assert.equal(response.status,401);assert.equal(deletes,0);assert.equal(stores.guids.size,1);assert.equal(exportsCount,0);
  assert.equal(JSON.stringify(response).includes(botKey),false);
 }
 assert.equal((await restore([])).status,401);
});
const clubRestore = (clubId, rows) => {
 if (rows) restoreFiles.set('guids.restore', rows);
 return restore({caller_id:botId,signature:botKey,data:{club_id:clubId}});
};
const relation = (pk,rk,props={}) => [{pk,rk,...props},{pk:rk,rk:pk,...props}];
function seedGraph(rows){
 for(const {pk,rk,...props} of rows)seed('guids',pk,rk,props);
}
test('restore can seed a missing club from the staged backup and publishes only that club',async()=>{
 const rows=[{pk:'bot',rk:botId,name:'Bot'},{pk:'club',rk:'club_test',name:'Restored'}];
 assert.equal((await clubRestore('club_test')).status,404);
 const response=await clubRestore('club_test',rows);
 assert.equal(response.status,200);
 assert.equal(stores.guids.size,2);
 assert.equal(exportedClub,'club_test');
 assert.equal(exportsCount,1);
});

test('restore replaces the selected club and preserves other clubs, shared users and auths',async()=>{
 seedGraph([
  {pk:'club',rk:'club_test',name:'Current'}, {pk:'club',rk:'club_other'},
  {pk:'user',rk:'user_shared',name:'Current name'}, {pk:'bot',rk:botId,name:'Current bot'},
  {pk:'ladder',rk:'ladder_test',state:'active'}, {pk:'team',rk:'team_other'},
  {pk:'match',rk:'match_new',state:'pending'},
  ...relation('club_test','ladder_test'), ...relation('club_other','team_other'),
  ...relation('club_test','user_shared',{is_admin:false}), ...relation('club_other','user_shared',{is_admin:true}),
  ...relation('ladder_test','match_new'), ...relation('match_new','user_shared')
 ]);
 seed('auths','user','user_shared',{email:'shared@example.test'});
 const rows=[
  {pk:'club',rk:'club_test',name:'Backup'}, {pk:'user',rk:'user_shared',name:'Old name'},
  {pk:'bot',rk:botId,name:'Old bot'}, {pk:'user',rk:'user_missing',name:'Recovered'},
  {pk:'ladder',rk:'ladder_test',state:'pending',ts:'exported',et:'exported'},
  ...relation('club_test','ladder_test'), ...relation('club_test','user_shared',{is_admin:true}),
  ...relation('ladder_test','user_missing')
 ];
 assert.equal((await clubRestore('club_test',rows)).status,200);
 assert.equal(stores.guids.get(key('club','club_test')).name,'Backup');
 assert.equal(stores.guids.get(key('user','user_shared')).name,'Current name');
 assert.equal(stores.guids.get(key('bot',botId)).name,'Current bot');
 assert.equal(stores.guids.get(key('team','team_other')).rowKey,'team_other');
 assert.equal(stores.guids.get(key('user_shared','club_other')).is_admin,true);
 assert.equal(stores.guids.get(key('user_shared','club_test')).is_admin,true);
 assert.equal(stores.guids.get(key('user','user_missing')).name,'Recovered');
 assert.equal(stores.auths.size,1);
 assert.deepEqual(stores.guids.get(key('ladder','ladder_test')),{partitionKey:'ladder',rowKey:'ladder_test',state:'pending'});
 assert.equal([...stores.guids.values()].some(row=>row.partitionKey==='match_new'||row.rowKey==='match_new'),false);
 assert.equal(exportedClub,'club_test');
 assert.equal((await clubRestore('club_test')).status,404);
});

test('restore validates scope and mirrors before writing',async()=>{
 seedGraph([{pk:'club',rk:'club_other'},{pk:'ladder',rk:'ladder_other'},...relation('club_other','ladder_other')]);
 const club={pk:'club',rk:'club_test'};
 for(const rows of [
  [], [club,club], [{pk:'club',rk:'club_other'}], [club,{pk:'club_test',rk:'team_missing'}],
  [club,{pk:'club',rk:'club_b'},{pk:'ladder',rk:'ladder_b'},...relation('club_test','ladder_b'),...relation('club_b','ladder_b')],
  [club,{pk:'user',rk:'user_test'},{pk:'club_test',rk:'user_test'}],
  [club,{pk:'ladder',rk:'ladder_other'},...relation('club_test','ladder_other')]
 ])assert.equal((await clubRestore('club_test',rows)).status,400);
 assert.deepEqual(transactions,[]);
 assert.equal(exportsCount,0);
});

test('restore retries after failed deletion and keeps partition batches bounded',async()=>{
 const matches=Array.from({length:201},(_,i)=>`match_${i}`);
 seedGraph([{pk:'club',rk:'club_test'},{pk:'ladder',rk:'ladder_test'},...relation('club_test','ladder_test'),
   ...matches.flatMap(rk=>[{pk:'match',rk},...relation('ladder_test',rk)])]);
 const backup=[{pk:'club',rk:'club_test'}];
 failDeletes=true;
 assert.equal((await clubRestore('club_test',backup)).status,500);
 assert.equal(exportsCount,0);
 assert.ok(restoreFiles.has('guids.restore'));
 assert.ok(deletes>0);
 failDeletes=false;
 assert.equal((await clubRestore('club_test')).status,200);
 assert.equal(stores.guids.size,1);
 assert.ok(transactions.some(([action,count])=>action==='delete'&&count===100));
 assert.equal(maxActiveTransactions,8);
});
test('about and manifest remain public and never expose the bot key',async()=>{
 seed('guids','club','club_next',{name:'Next Club',url:'next.intra.club',foreground:'#00BFFF',background:'#B67233',suburb:'Example',team_request_until:123});
 const about=await systemAbout({headers:new Headers()});assert.equal(about.status,200);assert.equal(about.jsonBody.result.version,'261212');assert.deepEqual(Object.keys(about.jsonBody.result).sort(),['WEB_PUSH_PUBLIC_KEY','version']);assert.equal('ONESIGNAL_APP_ID' in about.jsonBody.result,false);assert.equal(JSON.stringify(about).includes(botKey),false);
 const branded=await systemAbout({headers:new Headers({origin:'https://next.intra.club'})});
 assert.equal(branded.jsonBody.result.club.clubId,'club_next');
 assert.equal(branded.jsonBody.result.club.background,'#B67233');
 assert.equal(branded.jsonBody.result.club.entity.suburb,'Example');
 assert.equal(branded.jsonBody.result.club.entity.team_request_until,undefined);
 assert.equal('counts' in branded.jsonBody.result,false);
 const manifest=await systemManifest({query:new URLSearchParams({origin:'https://next.intra.club'})});assert.equal(manifest.status,200);assert.equal(JSON.stringify(manifest).includes(botKey),false);
});
test('only the verified bootstrap bot can administer a ladder without a device or relation',async()=>{
 seed('guids','ladder','ladder_test',{name:'Test'});
 const request={params:{ladder_id:'ladder_test'},url:'https://api.example/api/ladder/ladder_test/delete',json:async()=>({caller_id:botId,signature:botKey})};
 const { requestScope, isSystemAdmin }=require('../dist/src/helpers/requestScope');
 for(const body of [{caller_id:'bot_other',signature:botKey},{caller_id:botId,signature:'wrong'}]){
   await requestScope.run({},async()=>{
     assert.notEqual((await ladderDelete({...request,json:async()=>body},context)).status,200);
     assert.equal(isSystemAdmin(),false);
   });
 }
 assert.equal((await requestScope.run({},()=>ladderDelete(request,context))).status,200);
 assert.equal(isSystemAdmin(),false);assert.equal(stores.guids.get(key('ladder','ladder_test')).state,'archived');
 assert.equal(stores.guids.get(key('ladder','ladder_test')).name,'Test');
 assert.equal(deletes,0);
});

const backup = (signature=botKey)=>systemBackup({json:async()=>({caller_id:botId,signature})},context);
test('Sydney rotation uses a raw full-table array and restore consumes only the staged copy',async()=>{
 assert.equal(backupName(new Date('2026-01-31T13:00:00Z')),'guids.01');
 assert.equal(backupName(new Date('2026-06-09T14:00:00Z')),'guids.10');
 assert.equal((await backup('wrong')).status,401);
 assert.equal((await backup()).status,409);
 seedGraph([{pk:'club',rk:'club_a',name:'Original',etag:'etag',timestamp:'now',operation_guard:12},
  {pk:'club',rk:'club_b',name:'Other'}, {pk:'ladder',rk:'ladder_a',state:'archived'},
  ...relation('club_a','ladder_a'),{pk:'user',rk:'user_b'},...relation('club_b','user_b')]);
 const result=await backup();
 assert.equal(result.status,200);
 const {name,count}=result.jsonBody.result;
 const rows=restoreFiles.get(name);
 assert.equal(count,8);
 assert.equal(rows.length,count);
 assert.deepEqual(rows[0],{pk:'club',rk:'club_a',name:'Original'});
 seed('guids','club','club_b',{name:'Updated'});
 stores.guids.delete(key('user','user_b'));
 seed('guids','club','club_a',{name:'Changed'});
 assert.equal((await clubRestore('club_a',rows)).status,200);
 assert.equal(stores.guids.get(key('club','club_a')).name,'Original');
 assert.equal(stores.guids.get(key('club','club_b')).name,'Updated');
 assert.equal(stores.guids.has(key('user','user_b')),false);
 assert.equal(stores.guids.get(key('ladder','ladder_a')).state,'archived');
 assert.equal(restoreFiles.has('guids.restore'),false);
 assert.equal(restoreFiles.has(name),true);
 assert.equal(stores.ops.size,0);
});
test('backup and restore exclude overlapping graph writers and each other',async()=>{
 const release=await enterGraph('write',context);
 assert.equal((await backup()).status,409);
 assert.equal((await clubRestore('club_a')).status,409);
 await release();
 const finish=await enterGraph('restore',context);
 assert.equal(await enterGraph('write',context),undefined);
 assert.equal((await backup()).status,409);
 await finish();
 assert.equal(stores.ops.size,0);
});
