process.env.RESOURCE_GROUP_PREFIX = 'iclub-test';
require("./guardFixture.cjs");
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
const rows = new Map();
const pushes = [];
const versions = new Map();
let rejectSignature = false;
let failMatchWrite = false;
const key = (pk, rk) => `${pk}|${rk}`;
const entity = (pk, rk, attributes = {}) => rows.set(key(pk,rk), { partitionKey: pk, rowKey: rk, timestamp: new Date(), ...attributes });
const relation = (a,b,attributes={}) => { entity(a,b,attributes); entity(b,a,attributes); };
const get = (pk,rk) => rows.get(key(pk,rk));
const activity = [];
class TableClient {
    constructor(url, table) { this.table = table; }
    async createEntity(row) { assert.equal(this.table, 'logs'); activity.push(row); }
    async getEntity(pk,rk) {
        if (pk === 'court_booking' && this.table !== 'ops') throw {statusCode:404};
        const row = get(pk,rk); if (!row) throw Object.assign(new Error('Missing'),{statusCode:404}); return {...row, etag: String(versions.get(key(pk,rk)) ?? 0)}; }
    async updateEntity(row, mode, options) {
        const id=key(row.partitionKey,row.rowKey), current=get(row.partitionKey,row.rowKey);
        if(options?.etag !== undefined && options.etag !== String(versions.get(id) ?? 0)) throw {statusCode:412};
        versions.set(id,(versions.get(id) ?? 0)+1);rows.set(id,{...(mode === "Merge" ? current : {}),...row});
    }
    async submitTransaction(updates) {
        for (const [, row, , options] of updates) {
            const id = key(row.partitionKey, row.rowKey);
            if (!rows.has(id)) throw { statusCode: 404 };
            if (options.etag !== String(versions.get(id) ?? 0)) throw { statusCode: 412 };
        }
        for (const [, row] of updates) {
            const id = key(row.partitionKey, row.rowKey);
            versions.set(id, (versions.get(id) ?? 0) + 1);
            rows.set(id, { ...rows.get(id), ...row });
        }
    }
    async upsertEntity(row) {
        if (failMatchWrite && row.partitionKey === 'match') throw Error('Match write interrupted');
        entity(row.partitionKey,row.rowKey,row);
    }
    async deleteEntity(pk, rk) {
        if (!rows.delete(key(pk, rk))) throw { statusCode: 404 };
    }
    async *listEntities({queryOptions:{filter}}) {
        const fields = [...filter.text.matchAll(/(PartitionKey|RowKey|state) eq /g)].map(m => m[1] === 'PartitionKey' ? 'partitionKey' : m[1] === 'RowKey' ? 'rowKey' : m[1]);
        for (const row of [...rows.values()]) if (fields.every((field,i) => row[field] === filter.values[i])) yield {...row};
    }
}
Module._load = function(id, parent, isMain) {
    if (id === '@azure/data-tables') return {TableClient, odata: (strings,...values) => ({text:strings.join(''),values})};
    if (id === '@azure/identity') return {DefaultAzureCredential:class {}};
    if (id === '@azure/functions') return {app:{http(){},timer(){}}};
    if (id.endsWith('/doSignatureVerification')) return {doSignatureVerification:async()=>{if(rejectSignature)throw Error('Invalid signature');}};
    if (id.endsWith('/doGuidsToPrivate')) return {doGuidsToPrivate:async()=>{}};
    if (id.endsWith('/callAsBot')) return {callAsBot:async(route,data)=>{
        assert.equal(route,'message/create');
        const response=await call(message,'bot_0000-00-00_00-00-00_bootstrap00b',data);
        assert.equal(response.status,201);
    }};
    if (id.endsWith('/doSendPush')) return {doSendPush:async(message)=>{pushes.push(message);return false;}};
    return originalLoad.apply(this,arguments);
};
const load = name => require(`../dist/src/functions/${name}.js`)[name];
const join=load('ladderJoin'), accept=load('ladderAccept'), create=load('matchCreate'), matchAccept=load('matchAccept');
const complete=load('matchComplete'), forfeit=load('matchForfeit'), retire=load('pairRetire'), message=load('messageCreate'), batch=load('batchHourly');
const {completeMatch}=require('../dist/src/services/completeMatch.js');
const {doFindDueMatches}=require('../dist/src/helpers/doFindDueMatches.js');
const context={invocationId:'timer-1',log(){},warn(){}};
const L='ladder_test', A='user_a', B='user_b', C='user_c', D='user_d', ADMIN='user_admin';
const req=(caller,data,params={})=>({params,url:'https://test/api',json:async()=>({caller_id:caller,device_id:'device_test',signature:'test',data})});
const call=(handler,caller,data,params={})=>handler(req(caller,data,params),context);
function seed(format='doubles',system='win_points') {
    entity('ladder',L,{name:'Test ladder',format,state:'active',ladder_system:system,cool_period:2,play_period:9});
    relation(L,ADMIN,{is_admin:true});
    for (const id of [A,B,C,D,ADMIN,'user_outsider']) entity('user',id,{name:id});
}
function pair(id, users,rank,state='active') {
    entity('pair',id,{name:users.join(' and '),ladder_id:L});
    relation(L,id,{is_participant:true,rank,points:rank,state});
    for (const user of users) { relation(id,user,{role:'member'}); relation(L,user,{is_participant:true,state:'active'}); }
}
function doubles(system='win_points') { seed('doubles',system);pair('pair_top',[A,B],1);pair('pair_bottom',[C,D],2); }
async function challenge(caller=D) {
    const r=await call(create,caller,{ladder_id:L,challenger_id:'pair_bottom',defender_id:'pair_top'});
    assert.equal(r.status,201,JSON.stringify(r));return r.jsonBody.subject;
}
function mirrored() {
    for(const row of rows.values()) {
        if (!row.partitionKey.includes('_')) continue;
        const opposite=get(row.rowKey,row.partitionKey);
        assert.ok(opposite,`missing mirror ${key(row.rowKey,row.partitionKey)}`);
        const attrs=({partitionKey,rowKey,timestamp,...rest})=>rest;
        assert.deepEqual(attrs(row),attrs(opposite));
    }
}
beforeEach(()=>{activity.length=0;rows.clear();versions.clear();pushes.length=0;rejectSignature=false;failMatchWrite=false;});
after(()=>{Module._load=originalLoad;});

test('individual requests stay pending; only admin can pair two distinct pending users',async()=>{
    seed();
    entity('club','club_home',{});relation(L,'club_home',{});
    for (const user of [A,B]) { assert.equal((await call(join,user,undefined,{ladder_id:L})).status,200);assert.equal(get(L,user).state,'pending'); }
    assert.equal((await call(accept,A,{user_ids:[A,B]},{ladder_id:L})).status,403);
    assert.equal((await call(accept,ADMIN,{user_ids:[A,A]},{ladder_id:L})).status,400);
    const r=await call(accept,ADMIN,{user_ids:[B,A]},{ladder_id:L});assert.equal(r.status,200);
    const id=r.jsonBody.result.pair_id;
    assert.ok(get(id,'club_home'));assert.ok(get('club_home',id));
    assert.equal(get('pair',id).ladder_id,L);assert.equal(get(id,A).role,'member');assert.equal(get(id,B).role,'member');
    assert.equal(get(L,id).rank,1);assert.equal(get(L,A).is_admin,undefined);
    assert.equal((await call(accept,ADMIN,{user_ids:[A,B]},{ladder_id:L})).status,409);mirrored();
});

test('archiving a ladder preserves a pending match but blocks further play', async () => {
    doubles();
    const id = await challenge();
    get('ladder', L).state = 'archived';
    assert.equal((await call(matchAccept, A, undefined, { match_id: id })).status, 409);
    assert.equal((await call(retire, A, undefined, { pair_id: 'pair_top' })).status, 409);
    assert.equal(get('match', id).state, 'pending');
    assert.ok(get(L, 'pair_top'));
});

test('either partner can challenge and either defending partner can accept; only the defending side/admin accepts',async()=>{
    for (const challenger of [C,D]) for (const defender of [A,B]) {
        rows.clear();doubles();const id=await challenge(challenger);
        assert.equal(get('match',id).name,'user_c and user_d vs user_a and user_b');
        assert.equal((await call(matchAccept,C,undefined,{match_id:id})).status,403);
        assert.equal((await call(matchAccept,defender,undefined,{match_id:id})).status,200);
        assert.deepEqual(new Set(pushes.at(-1).userIds),new Set([C,D]));
        assert.equal(get(L,'pair_top').state,'busy');assert.equal(get(id,A).competitor_id,'pair_top');mirrored();
    }
});

test('singles match names use full player names and retain the missing-name fallback',async()=>{
    seed('singles');
    relation(L,A,{is_participant:true,rank:1,points:1,state:'active'});
    relation(L,C,{is_participant:true,rank:2,points:2,state:'active'});
    get('user',C).name='  Andre Agassi  ';get('user',A).name='Pete Sampras';
    const data={ladder_id:L,challenger_id:C,defender_id:A};
    const r=await call(create,C,data);assert.equal(r.status,201);
    assert.equal(get('match',r.jsonBody.subject).name,'Andre Agassi vs Pete Sampras');
    assert.equal(pushes.at(-1).heading,'Andre Agassi vs Pete Sampras');
    assert.equal(r.jsonBody.message,'Match Andre Agassi vs Pete Sampras created');
    get(L,A).state='active';get(L,C).state='active';
    get('user',C).name='  ';delete get('user',A).name;
    const fallback=await call(create,C,data);assert.equal(fallback.status,201);
    assert.equal(get('match',fallback.jsonBody.subject).name,'Player vs Player');
});

test('scores and forfeits clear the confirmed booking helper and retain the match reference', async () => {
    for (const action of [complete, forfeit]) {
        rows.clear();
        doubles();
        const id = await challenge();
        await call(matchAccept, A, undefined, {match_id:id});
        get('match', id).court_booking_reference = 'fixture';
        entity('court_booking', id, {status:'confirmed', reference:'fixture'});
        const scores = action === complete ? {challenger_score:6, defender_score:2} : undefined;
        assert.equal((await call(action, A, scores, {match_id:id})).status, 200);
        assert.equal(get('match', id).court_booking_reference, 'fixture');
        assert.equal(get('court_booking', id), undefined);
    }
});

test('all four participants may submit results; ranks, points, cooling and user history are pair-aware',async()=>{
    for (const caller of [A,B,C,D]) {
        rows.clear();doubles();const id=await challenge();await call(matchAccept,A,undefined,{match_id:id});
        assert.equal((await call(complete,'user_outsider',{challenger_score:6,defender_score:2},{match_id:id})).status,403);
        assert.equal((await call(complete,caller,{challenger_score:6,defender_score:2},{match_id:id})).status,200);
        assert.equal(get(L,'pair_bottom').rank,1);assert.equal(get(L,'pair_bottom').points,5);
        assert.equal(get(L,'pair_top').rank,2);assert.equal(get(L,'pair_top').state,'cooling');
        assert.equal(get(id,D).result,'winner');assert.equal(get(id,B).score,2);
        assert.deepEqual(new Set(pushes.at(-1).userIds),new Set([A,B,C,D]));
        assert.equal((await call(complete,caller,{challenger_score:6,defender_score:2},{match_id:id})).status,409);mirrored();
    }
});

test('Win Points keeps the last point when a challenger forfeits', async () => {
    doubles();
    relation(L,'pair_bottom',{is_participant:true,rank:2,points:1,state:'active'});
    const id = await challenge();
    assert.equal((await call(forfeit,C,undefined,{match_id:id})).status,200);
    assert.equal(get(L,'pair_bottom').points,1);
    mirrored();
});
test('either member can forfeit for their side; outsider cannot; challenger pays the challenge cost on forfeiture',async()=>{
    for (const caller of [A,B,C,D]) {
        rows.clear();doubles();const id=await challenge();
        assert.equal((await call(forfeit,'user_outsider',undefined,{match_id:id})).status,403);
        assert.equal((await call(forfeit,caller,undefined,{match_id:id})).status,200);
        const losingPair=[A,B].includes(caller)?'pair_top':'pair_bottom';
        assert.equal(get(id,losingPair).result,'forfeiter');
        if(losingPair==='pair_bottom')assert.equal(get(L,'pair_bottom').points,1);mirrored();
    }
});

test('match messaging is open to signed-in users and pushes target only the four participants',async()=>{
    doubles();const id=await challenge();
    assert.equal((await call(message,'user_outsider',{match_id:id,text:'Good luck!'})).status,201);
    assert.deepEqual(new Set(pushes.at(-1).userIds),new Set([A,B,C,D]));
    assert.ok(!pushes.at(-1).userIds.includes(ADMIN));
});

test('pair retirement forfeits pending/active matches, closes gaps, preserves history and returns both members to pending',async()=>{
    for (const state of ['pending','active']) {
        rows.clear();doubles();const id=await challenge();if(state==='active')await call(matchAccept,A,undefined,{match_id:id});
        assert.equal((await call(retire,'user_outsider',undefined,{pair_id:'pair_top'})).status,403);
        assert.equal((await call(retire,B,undefined,{pair_id:'pair_top'})).status,200);
        assert.equal(get('match',id).state,'complete');assert.equal(get(id,'pair_top').result,'forfeiter');
        assert.equal(get(L,'pair_top').state,'retired');assert.equal(get(L,'pair_top').rank,undefined);
        assert.equal(get(L,'pair_bottom').rank,1);
        for(const user of [A,B]){assert.equal(get(L,user).state,'pending');assert.equal(get(L,user).is_participant,false);assert.equal(get('pair_top',user).role,'member');}
        assert.equal((await call(accept,ADMIN,{user_ids:[A,B]},{ladder_id:L})).status,200);
        assert.equal((await call(retire,A,undefined,{pair_id:'pair_top'})).status,409);mirrored();
    }
});

test('admin may retire a pair without matches; retirement preserves completed match history',async()=>{
    doubles();const id=await challenge();await call(matchAccept,A,undefined,{match_id:id});await call(complete,C,{challenger_score:6,defender_score:2},{match_id:id});
    const old={...get(id,'pair_top')};assert.equal((await call(retire,ADMIN,undefined,{pair_id:'pair_top'})).status,200);
    assert.deepEqual(get(id,'pair_top'),old);assert.equal(get(L,'pair_bottom').rank,1);mirrored();
});

for (const [state, days, verb] of [['pending',2,'accept'], ['active',9,'complete']]) {
    test(state+' ladder match warns at 24 hours and silently awards the challenger a win at expiry', async()=>{
        doubles();
        const id=await challenge();
        if (state==='active') await call(matchAccept,B,undefined,{match_id:id});
        const messages=()=>[...rows.values()].filter(row=>row.partitionKey==='message').map(row=>row.name);
        const runAt=async hoursLeft=>{
            get('match',id).timestamp=new Date(Date.now()-(days*24-hoursLeft)*3600000);
            await batch({},context);
        };
        pushes.length=0;
        await runAt(24.5);
        assert.deepEqual(messages(),[]);
        await runAt(24);
        const warning='Time violation warning, 24 hours remain to '+verb+' this match';
        assert.deepEqual(messages(),[warning]);
        assert.equal(get('match',id).state,state);
        assert.deepEqual(new Set(pushes.at(-1).userIds),new Set([A,B,C,D]));
        assert.ok(activity.some(row=>row.action==='match/warn' && row.target===id));
        await runAt(23);
        await runAt(12);
        await runAt(0);
        assert.equal(get('match',id).state,'complete');
        assert.equal(get(id,'pair_top').result,'forfeiter');
        assert.equal(get(id,'pair_bottom').result,'winner');
        assert.deepEqual(messages(),[warning]);
        assert.equal(pushes.length,1);
        const log=activity.find(row=>row.action==='match/forfeit');
        assert.equal(log.partitionKey,'bot_0000-00-00_00-00-00_bootstrap00b');
        assert.equal(log.invocation_id,'timer-1');
        assert.equal(log.target,id);
        assert.equal(log.success,true);
        get(L,'pair_top').timestamp=new Date(Date.now()-3*86400000);
        await batch({},context);
        assert.equal(get(L,'pair_top').state,'active');
        mirrored();
        assert.ok(activity.some(row=>row.action==='ladder/release' && row.target==='pair_top' && row.subject===L));
    });
}

test('format mismatch, overlapping pairs, busy opponents, reach and signature checks reject invalid challenges',async()=>{
    doubles();
    assert.equal((await call(create,C,{ladder_id:L,challenger_id:C,defender_id:A})).status,400);
    assert.equal((await call(create,'user_outsider',{ladder_id:L,challenger_id:'pair_bottom',defender_id:'pair_top'})).status,403);
    get(L,'pair_bottom').points=0;assert.equal((await call(create,C,{ladder_id:L,challenger_id:'pair_bottom',defender_id:'pair_top'})).status,409);
    get(L,'pair_bottom').points=2;get(L,'pair_top').state='busy';assert.equal((await call(create,C,{ladder_id:L,challenger_id:'pair_bottom',defender_id:'pair_top'})).status,409);
    rejectSignature=true;assert.equal((await call(retire,B,undefined,{pair_id:'pair_top'})).status,401);
});

test('singles joining, acceptance, challenges, scoring, messaging and forfeit remain supported',async()=>{
    seed('singles');
    entity('club','club_home',{});relation(L,'club_home',{});
    for(const user of [A,C]){await call(join,user,undefined,{ladder_id:L});assert.equal((await call(accept,ADMIN,{user_id:user},{ladder_id:L})).status,200);}
    const r=await call(create,C,{ladder_id:L,challenger_id:C,defender_id:A});assert.equal(r.status,201);const id=r.jsonBody.subject;
    assert.ok(get(id,'club_home'));assert.ok(get('club_home',id));
    await call(matchAccept,A,undefined,{match_id:id});
    assert.equal((await call(complete,C,{challenger_score:6,defender_score:1},{match_id:id})).status,200);
    assert.equal(get(L,C).rank,1);assert.equal(get(L,A).state,'cooling');assert.deepEqual(new Set(pushes.at(-1).userIds),new Set([A,C]));
    await call(message,B,{match_id:id,text:'Well played'});assert.equal(pushes.at(-1).userIds.length,2);
    get(L,A).state='active';const again=await call(create,A,{ladder_id:L,challenger_id:A,defender_id:C});assert.equal(again.status,201);
    assert.equal((await call(forfeit,A,undefined,{match_id:again.jsonBody.subject})).status,200);mirrored();
});

test('doubles completion uses the supported rank-based rules, including rank shifts',async()=>{
    for(const system of ['half_rank','ten_percent_fixed','static_1']){
        rows.clear();doubles(system);if(system==='ten_percent_fixed')for(let i=0;i<8;i++)pair(`pair_filler_${i}`,[`user_filler_${i}_a`,`user_filler_${i}_b`],i+3);const id=await challenge();await call(matchAccept,A,undefined,{match_id:id});
        await call(complete,D,{challenger_score:6,defender_score:0},{match_id:id});
        assert.equal(get(L,'pair_bottom').rank,1);assert.equal(get(L,'pair_bottom').points,2);assert.equal(get(L,'pair_top').rank,2);
    }
});

test('completion refuses a forfeiter who is not a competitor',async()=>{
    doubles();const id=await challenge();assert.equal((await completeMatch({matchId:id,forfeiterId:'pair_unknown'},context)).status,400);
});

test('pair membership is ladder-specific; retirement closes middle gaps and preserves admin flags',async()=>{
    doubles();entity('user','user_e',{name:'E'});entity('user','user_f',{name:'F'});pair('pair_third',['user_e','user_f'],3);
    relation(L,A,{is_admin:true,is_participant:true,state:'active'});
    const other='ladder_other';entity('ladder',other,{name:'Other',format:'doubles',state:'active',ladder_system:'win_points'});relation(other,ADMIN,{is_admin:true});
    relation(other,A,{state:'pending'});relation(other,C,{state:'pending'});
    assert.equal((await call(accept,ADMIN,{user_ids:[A,C]},{ladder_id:other})).status,200);
    assert.equal((await call(retire,D,undefined,{pair_id:'pair_bottom'})).status,200);
    assert.equal(get(L,'pair_top').rank,1);assert.equal(get(L,'pair_third').rank,2);
    assert.equal(get(other,C).state,'active');
    assert.equal((await call(retire,A,undefined,{pair_id:'pair_top'})).status,200);assert.equal(get(L,A).is_admin,true);
    assert.equal(get('pair_top',A).role,'member');mirrored();
});

test('overlapping pairs cannot challenge; retired pairs cannot start matches',async()=>{
    doubles();relation('pair_top',C,{role:'member'});
    assert.equal((await call(create,C,{ladder_id:L,challenger_id:'pair_bottom',defender_id:'pair_top'})).status,409);
    rows.delete(key('pair_top',C));rows.delete(key(C,'pair_top'));get(L,'pair_bottom').is_participant=false;
    assert.equal((await call(create,C,{ladder_id:L,challenger_id:'pair_bottom',defender_id:'pair_top'})).status,409);
});

test('multi-set results, invalid scores and zero cooling work for doubles',async()=>{
    doubles();get('ladder',L).match_format='best_of_three';get('ladder',L).cool_period=0;
    const id=await challenge();await call(matchAccept,B,undefined,{match_id:id});
    assert.equal((await call(complete,A,{challenger_score:[6,2],defender_score:[2,6]},{match_id:id})).status,400);
    assert.equal((await call(complete,D,{challenger_score:[6,2,6],defender_score:[2,6,4]},{match_id:id})).status,200);
    assert.equal(get(id,'pair_bottom').score,'6,2,6');assert.equal(get(L,'pair_bottom').points,2);assert.equal(get(L,'pair_top').state,'active');
});

test('single set accepts a completed tiebreak score and rejects an unfinished or multi-set result',async()=>{
    doubles();get('ladder',L).match_format='single_set';
    const id=await challenge();await call(matchAccept,B,undefined,{match_id:id});
    assert.equal((await call(complete,A,{challenger_score:6,defender_score:5},{match_id:id})).status,400);
    assert.equal((await call(complete,A,{challenger_score:[6,6],defender_score:[2,3]},{match_id:id})).status,400);
    assert.equal((await call(complete,A,{challenger_score:7,defender_score:6},{match_id:id})).status,200);
    assert.equal(get(id,'pair_bottom').score,7);
});

test('retirement handles every unresolved match but preserves already completed matches',async()=>{
    doubles();const id=await challenge();
    // Historical storage can contain multiple unresolved matches; retirement must close all of them.
    entity('match','match_extra',{name:'Extra',state:'active'});relation('match_extra',L);relation('match_extra','pair_top',{role:'challenger'});relation('match_extra','pair_bottom',{role:'defender'});
    assert.equal((await call(retire,A,undefined,{pair_id:'pair_top'})).status,200);
    assert.equal(get('match',id).state,'complete');assert.equal(get('match','match_extra').state,'complete');assert.equal(get(L,'pair_bottom').rank,1);mirrored();
});

test('singles deadline processing and away still work; doubles away is pair-aware',async()=>{
    const away=load('ladderAway');seed('singles');relation(L,A,{is_participant:true,rank:1,points:1,state:'active'});relation(L,C,{is_participant:true,rank:2,points:2,state:'active'});
    const r=await call(create,C,{ladder_id:L,challenger_id:C,defender_id:A});const id=r.jsonBody.subject;
    get('match',id).timestamp=new Date(Date.now()-3*86400000);await batch({},context);assert.equal(get('match',id).state,'complete');
    assert.equal((await call(away,A,undefined,{ladder_id:L})).status,200);
    rows.clear();doubles();assert.equal((await call(away,A,undefined,{ladder_id:L})).status,200);assert.equal(get(L,'pair_top').state,'away');
});



test('fixed ten percent enforces the same ladder-size range for singles and doubles',async()=>{
 for(const format of ['singles','doubles']) for(const [count,rank,target,expected] of [[60,20,14,201],[60,20,13,409],[60,50,44,201],[60,50,43,409],[69,20,13,409],[70,20,13,201],[70,20,12,409],[9,9,8,409],[10,9,8,201]]){
  rows.clear();seed(format,'ten_percent_fixed');
  const challenger=format==='doubles'?'pair_bottom':C,defender=format==='doubles'?'pair_top':A;
  if(format==='doubles'){pair(challenger,[C,D],rank);pair(defender,[A,B],target);}
  else {relation(L,challenger,{is_participant:true,rank,state:'active'});relation(L,defender,{is_participant:true,rank:target,state:'active'});}
  for(let i=0;i<count-2;i++){
   if(format==='doubles')pair(`pair_extra_${i}`,[`user_extra_${i}_a`,`user_extra_${i}_b`],i+100,i%2?'away':'cooling');
   else relation(L,`user_extra_${i}`,{is_participant:true,rank:i+100,state:i%2?'away':'cooling'});
  }
  relation(L,`${format==='doubles'?'pair':'user'}_pending`,{state:'pending'});
  relation(L,`${format==='doubles'?'pair':'user'}_left`,{is_participant:false});
  const response=await call(create,C,{ladder_id:L,challenger_id:challenger,defender_id:defender});
  assert.equal(response.status,expected,`${format}: ${count} entries, rank ${rank} targeting ${target}`);
 }
});

test('missing cooldown settings use three days for pending deadlines and notifications',async()=>{
 doubles();delete get('ladder',L).cool_period;
 const id=await challenge();assert.match(pushes[0].content,/within 3 days/);
 get('match',id).timestamp=new Date(Date.now()-2.5*86400000);
 assert.deepEqual(await doFindDueMatches('pending'),[]);
 get('match',id).timestamp=new Date(Date.now()-3.5*86400000);
 assert.equal((await doFindDueMatches('pending'))[0].matchId,id);
});


test('static_1 allows a challenge one place up and rejects more distant targets',async()=>{
 for(const format of ['singles','doubles']) for(const [target,expected] of [[3,201],[2,409]]){
  rows.clear();seed(format,'static_1');
  const challenger=format==='doubles'?'pair_bottom':C,defender=format==='doubles'?'pair_top':A;
  if(format==='doubles'){pair(challenger,[C,D],4);pair(defender,[A,B],target);}
  else {relation(L,challenger,{is_participant:true,rank:4,state:'active'});relation(L,defender,{is_participant:true,rank:target,state:'active'});}
  assert.equal((await call(create,C,{ladder_id:L,challenger_id:challenger,defender_id:defender})).status,expected);
 }
});

test('missing cooldown settings cool a losing competitor for three days',async()=>{
 doubles();delete get('ladder',L).cool_period;
 const id=await challenge();await call(matchAccept,A,undefined,{match_id:id});
 assert.equal((await call(complete,C,{challenger_score:6,defender_score:0},{match_id:id})).status,200);
 assert.equal(get(L,'pair_top').state,'cooling');
 get(L,'pair_top').timestamp=new Date(Date.now()-2.5*86400000);
 await batch({},context);assert.equal(get(L,'pair_top').state,'cooling');
 get(L,'pair_top').timestamp=new Date(Date.now()-3.5*86400000);
 await batch({},context);assert.equal(get(L,'pair_top').state,'active');
});


const {membershipAction}=require('../dist/src/functions/membership.js');
const membership=(type,action,caller,id=L)=>membershipAction(req(caller,undefined,{[`${type}_id`]:id}),context,type,action);
test('doubles away forfeits matches, preserves partner status, and only cools when both return',async()=>{
 doubles();const id=await challenge();await call(matchAccept,A,undefined,{match_id:id});
 assert.equal((await membership('ladder','away',A)).status,200);
 assert.equal(get('match',id).state,'complete');assert.equal(get(id,'pair_top').result,'forfeiter');
 assert.equal(get(L,A).state,'away');assert.equal(get(L,B).state,'active');assert.equal(get(L,'pair_top').state,'away');
 assert.equal((await membership('ladder','away',B)).status,200);
 assert.equal((await membership('ladder','return',A)).status,200);
 assert.equal(get(L,A).state,'active');assert.equal(get(L,B).state,'away');assert.equal(get(L,'pair_top').state,'away');
 assert.equal((await membership('ladder','return',B)).status,200);assert.equal(get(L,'pair_top').state,'cooling');
 assert.equal((await membership('ladder','return',B)).status,409);mirrored();
});
test('leave checks the last admin before forfeiture; doubles withdrawal removes both memberships and closes rank gaps',async()=>{
 doubles();relation(L,ADMIN,{is_admin:false});relation(L,A,{is_participant:true,state:"active",is_admin:true});const id=await challenge();
 assert.equal((await membership('ladder','leave',B)).status,409);assert.equal(get('match',id).state,'pending');assert.equal(get(L,'pair_top').is_participant,true);
 relation(L,ADMIN,{is_admin:true});assert.equal((await membership('ladder','leave',B)).status,200);
 assert.equal(get('match',id).state,'complete');assert.equal(get(L,'pair_top').is_participant,false);assert.equal(get(L,'pair_top').rank,undefined);
 for(const user of [A,B]){assert.equal(get(L,user).state,'left');assert.equal(get(L,user).is_participant,false);}
 assert.equal(get(L,'pair_bottom').rank,1);mirrored();
});
test('singles away forfeits pending matches and return enters cooling; leaving then closes ranks',async()=>{
 seed('singles');relation(L,A,{is_participant:true,rank:1,state:'active'});relation(L,C,{is_participant:true,rank:2,state:'active',points:2});
 const match=await call(create,C,{ladder_id:L,challenger_id:C,defender_id:A});
 assert.equal((await membership('ladder','away',C)).status,200);assert.equal(get('match',match.jsonBody.subject).state,'complete');assert.equal(get(L,C).state,'away');
 assert.equal((await membership('ladder','return',C)).status,200);assert.equal(get(L,C).state,'cooling');
 assert.equal((await membership('ladder','leave',C)).status,200);assert.equal(get(L,C).state,'left');assert.equal(get(L,A).rank,1);mirrored();
});
test('team and group leave reject the last admin, preserve history, and withdraw future availability',async()=>{
 for(const type of ['team','group']){
  rows.clear();const id=`${type}_test`;entity(type,id,{state:'active'});relation(id,A,{is_admin:true,is_participant:true,is_member:true});
  entity('round','round_future',{state:'pending'});relation(id,'round_future',{});relation('round_future',A,{role:'selected'});
  entity('round','round_past',{state:'complete'});relation(id,'round_past',{});relation('round_past',A,{role:'selected'});
  assert.equal((await membership(type,'leave',A,id)).status,409);
  relation(id,B,{is_admin:true});assert.equal((await membership(type,'leave',A,id)).status,200);
  assert.equal(get(id,A).state,'left');assert.equal(get(id,A).is_admin,false);
  if(type==='team'){assert.equal(get('round_future',A).role,'unavailable');assert.equal(get('round_past',A).role,'selected');}
  assert.equal((await membership(type,'leave',A,id)).status,409);mirrored();
 }
});
test('membership changes reject invalid signatures and unrelated users without graph writes',async()=>{
 doubles();const before=JSON.stringify([...rows]);rejectSignature=true;
 assert.equal((await membership('ladder','away',A)).status,401);assert.equal(JSON.stringify([...rows]),before);
 rejectSignature=false;assert.equal((await membership('ladder','away','user_outsider')).status,409);assert.equal(JSON.stringify([...rows]),before);
});


test('membership guard prevents simultaneous partner changes from losing the pair state',async()=>{
 doubles();
 let results=await Promise.all([membership('ladder','away',A),membership('ladder','away',B)]);
 assert.deepEqual(results.map(result=>result.status).sort(),[200,409]);
 const second=get(L,A).state==='away'?B:A;assert.equal((await membership('ladder','away',second)).status,200);
 results=await Promise.all([membership('ladder','return',A),membership('ladder','return',B)]);
 assert.deepEqual(results.map(result=>result.status).sort(),[200,409]);
 const remaining=get(L,A).state==='away'?A:B;assert.equal(get(L,'pair_top').state,'away');
 assert.equal((await membership('ladder','return',remaining)).status,200);assert.equal(get(L,'pair_top').state,'cooling');
 assert.equal(get('ladder',L).operation_guard,undefined);mirrored();
});
test('simultaneous admin departures leave an administrator and busy operations reject without membership writes',async()=>{
 const id='group_test';entity('group',id,{state:'active'});relation(id,A,{is_admin:true,is_participant:true});relation(id,B,{is_admin:true,is_participant:true});
 const results=await Promise.all([membership('group','leave',A,id),membership('group','leave',B,id)]);
 assert.deepEqual(results.map(result=>result.status).sort(),[200,409]);
 const remaining=get(id,A).is_admin?A:B;assert.equal((await membership('group','leave',remaining,id)).status,409);
 rows.clear();doubles();get('ladder',L).operation_guard=Date.now()+60000;
 assert.equal((await membership('ladder','away',A)).status,409);assert.equal(get(L,A).state,'active');assert.equal(get(L,'pair_top').state,'active');
});

test('concurrent singles challenges reserve both entrants in one transaction', async () => {
    seed('singles');
    for (const [index, user] of [A, B, C, D].entries())
        relation(L, user, { is_participant: true, rank: index + 1, points: 4, state: 'active' });
    const issue = (challenger, defender) => call(create, challenger, {
        ladder_id: L, challenger_id: challenger, defender_id: defender
    });
    for (const [one, two, message] of [
        [[D, B], [D, C], 'A match is already in progress'],
        [[C, A], [D, A], 'The opponent already has an ongoing match']
    ]) {
        const results = await Promise.all([issue(...one), issue(...two)]);
        assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
        assert.equal(results.find(result => result.status === 409).jsonBody.message, message);
        assert.equal([...rows.values()].filter(row => row.partitionKey === 'match').length, 1);
        assert.equal(pushes.length, 1);
        mirrored();
        rows.clear();
        versions.clear();
        pushes.length = 0;
        seed('singles');
        for (const [index, user] of [A, B, C, D].entries())
            relation(L, user, { is_participant: true, rank: index + 1, points: 4, state: 'active' });
    }
});

test('either doubles partner reserves the same pair and a failed write releases both sides', async () => {
    doubles();
    const issue = (caller) => call(create, caller, {
        ladder_id: L, challenger_id: 'pair_bottom', defender_id: 'pair_top'
    });
    failMatchWrite = true;
    assert.equal((await issue(C)).status, 503);
    assert.equal(get(L, 'pair_bottom').state, 'active');
    assert.equal(get('pair_top', L).state, 'active');
    assert.equal([...rows.values()].filter(row => row.rowKey.startsWith('match_') || row.partitionKey.startsWith('match')).length, 0);
    mirrored();
    failMatchWrite = false;
    const results = await Promise.all([issue(C), issue(D)]);
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
    assert.equal(results.find(result => result.status === 409).jsonBody.message, 'A match is already in progress');
    assert.equal([...rows.values()].filter(row => row.partitionKey === 'match').length, 1);
    assert.equal(pushes.length, 1);
    mirrored();
});

test('a doubles rejection clears only the selected request and the pair cannot be accepted', async () => {
    seed();
    const reject = load('ladderReject');
    const params = { ladder_id: L };
    for (const user of [A, B]) assert.equal((await call(join, user, {}, params)).status, 200);
    assert.equal((await call(reject, B, { user_id: A }, params)).status, 403);
    assert.equal((await call(reject, ADMIN, { user_id: A }, params)).status, 200);
    assert.equal(get(L, A), undefined);
    assert.equal(get(A, L), undefined);
    assert.equal(get(L, B).state, 'pending');
    assert.deepEqual(pushes.at(-1).userIds, [A]);
    assert.equal((await call(accept, ADMIN, { user_ids: [A, B] }, params)).status, 409);
});

test('rejecting a playing application preserves existing ladder administration', async () => {
    seed();
    const reject = load('ladderReject');
    const params = { ladder_id: L };
    relation(L, A, { is_admin: true, state: 'pending', is_participant: false });
    assert.equal((await call(reject, ADMIN, { user_id: A }, params)).status, 200);
    for (const [pk, rk] of [[L, A], [A, L]]) {
        assert.equal(get(pk, rk).is_admin, true);
        assert.equal(get(pk, rk).state, undefined);
        assert.equal(get(pk, rk).is_participant, undefined);
    }
});

test('only the challenging side can withdraw a pending ladder challenge', async () => {
    doubles();
    const withdraw = load('matchWithdraw');
    const id = await challenge();
    const params = { match_id: id };
    for (const viewer of [A, ADMIN])
        assert.equal((await call(withdraw, viewer, {}, params)).status, 403);
    assert.equal((await call(withdraw, D, {}, params)).status, 200);
    assert.equal(get('match', id).state, 'withdrawn');
    assert.equal(get(id, 'pair_bottom').result, undefined);
    assert.equal(get(id, 'pair_top').result, undefined);
    for (const [pairId, rank] of [['pair_top', 1], ['pair_bottom', 2]]) {
        assert.equal(get(L, pairId).points, rank);
        assert.equal(get(L, pairId).rank, rank);
        assert.equal(get(L, pairId).state, 'active');
        assert.equal(get(pairId, L).state, 'active');
    }
    const sent = pushes.length;
    assert.equal((await call(withdraw, C, {}, params)).status, 200);
    assert.equal(pushes.length, sent);
    assert.equal((await call(matchAccept, A, {}, params)).status, 409);

    rows.clear();
    doubles();
    const acceptedId = await challenge();
    assert.equal((await call(matchAccept, A, {}, { match_id: acceptedId })).status, 200);
    assert.equal((await call(withdraw, C, {}, { match_id: acceptedId })).status, 409);
    assert.equal(get('match', acceptedId).state, 'active');
});

const { departAccount, bootstrapUser } = require('../dist/src/functions/accountDeparture');

test('deleting a sole club and ladder admin transfers both roles without transferring identity', async () => {
    seed('singles');
    entity('user',bootstrapUser,{name:'Owner'});
    entity('club','club_home');
    relation(L,'club_home');
    relation('club_home',ADMIN,{is_admin:true});
    assert.equal(await departAccount(ADMIN,context),undefined);
    for(const id of ['club_home',L]) {
        assert.equal(get(id,bootstrapUser).is_admin,true);
        assert.equal(get(id,ADMIN).is_admin,false);
        assert.equal(get(id,ADMIN).state,'left');
    }
    mirrored();
});

test('sole activity admin hands over to all club admins, preserving their existing roles', async () => {
    seed('singles');
    entity('club','club_home');
    relation('club_home',A,{is_admin:true});
    relation('club_home',B,{is_admin:true});
    relation(L,'club_home');
    relation(L,A,{is_participant:true,rank:1,state:'active'});
    await departAccount(ADMIN,context);
    assert.equal(get(L,A).rank,1);
    assert.equal(get(L,A).is_admin,true);
    assert.equal(get(L,B).is_admin,true);
    assert.equal(get(L,ADMIN).is_admin,false);
    mirrored();
});

test('account deletion retires a pair, forfeits once and returns only the partner to pending', async () => {
    doubles();
    const id=await challenge();
    assert.equal(await departAccount(A,context),undefined);
    assert.equal(get('match',id).state,'complete');
    assert.equal(get(L,'pair_top').state,'retired');
    assert.equal(get(L,'pair_top').rank,undefined);
    assert.equal(get(L,'pair_bottom').rank,1);
    assert.equal(get(L,A).state,'left');
    assert.equal(get(L,B).state,'pending');
    assert.ok(get('pair_top',A));
    assert.equal(await departAccount(A,context),undefined);
    assert.equal(get(L,B).state,'pending');
    mirrored();
});

test('missing administrative fallback blocks departure before changing any roles',async()=>{
    seed('singles');
    entity('club','club_home');
    relation('club_home',ADMIN,{is_admin:true});
    relation(L,'club_home');
    assert.equal((await departAccount(ADMIN,context)).status,409);
    assert.equal(get(L,ADMIN).is_admin,true);
    assert.equal(get('club_home',ADMIN).is_admin,true);
});

test('account departure forfeits a singles challenge and keeps the other ladder admin',async()=>{
    seed('singles');
    relation(L,A,{is_admin:true,is_participant:true,rank:1,state:'active'});
    relation(L,C,{is_participant:true,rank:2,state:'active',points:2});
    const match=await call(create,C,{ladder_id:L,challenger_id:C,defender_id:A});
    assert.equal(match.status,201);
    assert.equal(await departAccount(A,context),undefined);
    assert.equal(get(match.jsonBody.subject,A).result,'forfeiter');
    assert.equal(get(L,C).rank,1);
    assert.equal(get(L,ADMIN).is_admin,true);
    assert.equal(get(L,A).is_admin,false);
    mirrored();
});

test('linked courts leave pending deadlines intact and legacy timestamps only apply to their saved state',async()=>{
    doubles();
    const id = await challenge();
    const match = get('match',id);
    match.timestamp = new Date(Date.now()-4*86400000);
    entity('booking','booking_a',{state:'confirmed'});
    relation(id,'booking_a');
    assert.equal((await doFindDueMatches('pending'))[0].matchId,id);
    match.court_booking_match_state = 'pending';
    match.court_booking_state_since = match.timestamp.toISOString();
    match.timestamp = new Date();
    assert.equal((await doFindDueMatches('pending'))[0].matchId,id);
    match.state = 'active';
    match.court_booking_state_since = new Date(Date.now()-10*86400000).toISOString();
    assert.equal((await doFindDueMatches('active')).length,0);
});

test('new singles receive rounded-up Win Points with a one-point floor', async () => {
    for (const [size, expected] of [[0,1],[1,1],[2,2],[8,8],[9,9],[10,9],[11,10],[20,18]]) {
        rows.clear();
        seed('singles');
        for (let i = 1; i <= size; i++)
            relation(L, 'user_ranked_' + i, {is_participant:true, rank:i, points:5, state:'active'});
        relation(L, A, {state:'pending'});
        assert.equal((await call(accept, ADMIN, {user_id:A}, {ladder_id:L})).status, 200);
        assert.equal(get(L,A).points, expected);
        assert.equal(get(A,L).points, expected);
        if (size > 0) assert.equal(get(L,A).points >= get(L,A).rank - 1, size < 10);
    }
});

test('doubles count ranked pairs once and other scoring systems still start at zero', async () => {
    for (const system of ['win_points','static_1']) {
        rows.clear();
        seed('doubles', system);
        for (let i = 1; i <= 20; i++) pair('pair_' + i, ['user_a_' + i, 'user_b_' + i], i);
        for (const id of [A,B]) relation(L,id,{state:'pending'});
        const response = await call(accept,ADMIN,{user_ids:[A,B]},{ladder_id:L});
        assert.equal(response.status, 200);
        assert.equal(get(L,response.jsonBody.result.pair_id).points, system === 'win_points' ? 18 : 0);
    }
});

const dayMs = 86_400_000;
function rankedSingles(system = 'win_points') {
    seed('singles', system);
    [A,B,C,D].forEach((user,index) => relation(L,user,{
        is_participant:true, rank:index+1, points:system === 'win_points' ? 3 : 0, state:'active'
    }));
}

test('away uses the playing period, catches up missed periods once and stops awarding at the bottom', async t => {
    let now = Date.now();
    t.mock.method(Date,'now',()=>now);
    rankedSingles();
    assert.equal((await membership('ladder','away',A)).status,200);
    const start = now;
    now += 9 * dayMs - 1;
    await batch({},context);
    assert.equal(get(L,A).rank,1);
    now++;
    await batch({},context);
    assert.equal(get(L,A).rank,2);
    assert.equal(get(L,A).points,4);
    assert.equal(get(L,A).state,'away');
    assert.equal(get(L,B).rank,1);
    now = start + 30 * dayMs;
    await batch({},context);
    await batch({},context);
    assert.equal(get(L,A).away_since,start + 27 * dayMs);
    assert.equal(get(L,A).rank,4);
    assert.equal(get(L,A).points,6);
    now += 18 * dayMs;
    await batch({},context);
    assert.equal(get(L,A).points,6);
    assert.equal(get(L,A).away_since,start + 45 * dayMs);
    assert.equal((await membership('ladder','return',A)).status,200);
    assert.equal(get(L,A).state,'cooling');
    assert.equal(get(L,A).away_since,undefined);
    mirrored();
});

test('a due away block drops together across ladder systems without restarting cooling',async t=>{
    const now = Date.now();
    t.mock.method(Date,'now',()=>now);
    for (const system of ['win_points','static_1','ten_percent_fixed','half_rank']) {
        rows.clear();
        rankedSingles(system);
        get('ladder',L).play_period=4;
        for (const user of [A,B,C]) relation(L,user,{is_participant:true,rank:get(L,user).rank,
            points:get(L,user).points,state:'away',away_since:now-4*dayMs});
        relation(L,D,{is_participant:true,rank:4,state:'cooling',timestamp:new Date(now-dayMs)});
        await batch({},context);
        assert.deepEqual([A,B,C,D].map(u=>get(L,u).rank),[2,3,4,1]);
        for (const user of [A,B,C]) assert.equal(get(L,user).points,system==='win_points'?4:0);
        assert.equal(get(L,D).state,'cooling');
        assert.equal(get(L,D).cooling_since,now-dayMs);
        mirrored();
    }
});

test('doubles use one continuous pair clock until both partners return',async t=>{
    let now=Date.now();
    t.mock.method(Date,'now',()=>now);
    doubles();
    await membership('ladder','away',A);
    const start=now;
    now+=5*dayMs;
    await membership('ladder','away',B);
    await membership('ladder','return',A);
    assert.equal(get(L,'pair_top').away_since,start);
    now+=4*dayMs;
    await batch({},context);
    assert.equal(get(L,'pair_top').rank,2);
    assert.equal(get(L,'pair_top').points,2);
    assert.equal(get(L,'pair_bottom').rank,1);
    assert.equal(get(L,B).points,undefined);
    await membership('ladder','return',B);
    assert.equal(get(L,'pair_top').state,'cooling');
    assert.equal(get(L,'pair_top').away_since,undefined);
    mirrored();
});

test('existing absences start prospectively and nobody moves above another away player',async t=>{
    const now=Date.now();
    t.mock.method(Date,'now',()=>now);
    rankedSingles();
    relation(L,A,{is_participant:true,rank:1,points:2,state:'away',away_since:now-9*dayMs});
    relation(L,B,{is_participant:true,rank:2,points:3,state:'away',timestamp:new Date(now-30*dayMs)});
    await batch({},context);
    assert.equal(get(L,B).away_since,now);
    assert.deepEqual([A,B,C,D].map(u=>get(L,u).rank),[1,2,3,4]);
    assert.equal(get(L,A).points,2);
    get('ladder',L).state='archived';
    get(L,B).away_since=now-9*dayMs;
    await batch({},context);
    assert.deepEqual([A,B,C,D].map(u=>get(L,u).rank),[1,2,3,4]);
});
