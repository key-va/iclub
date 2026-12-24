process.env.RESOURCE_GROUP_PREFIX = "test";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const load = Module._load;
const tables = { ops:new Map(), guids:new Map() };
const key = (pk,rk) => pk+"|"+rk;
let version = 0;
function put(table, row) {
    const saved = {...row,etag:String(++version)};
    tables[table].set(key(row.partitionKey,row.rowKey), saved);
    return saved;
}
class TableClient {
    constructor(url,table) { this.table=table; this.rows=tables[table]; }
    async *listEntities({queryOptions}={}) {
        for(const row of [...this.rows.values()])
            if(!queryOptions?.filter || row.partitionKey===queryOptions.filter) yield {...row};
    }
    async getEntity(pk,rk) {
        const row = this.rows.get(key(pk,rk));
        if(!row) throw {statusCode:404};
        return {...row};
    }
    async createEntity(row) {
        if(this.rows.has(key(row.partitionKey,row.rowKey))) throw {statusCode:409};
        return put(this.table,row);
    }
    async upsertEntity(row) { return put(this.table,row); }
    async updateEntity(row,mode,{etag}) {
        const current=await this.getEntity(row.partitionKey,row.rowKey);
        if(current.etag!==etag) throw {statusCode:412};
        return put(this.table,mode==="Replace"?row:{...current,...row});
    }
    async deleteEntity(pk,rk,{etag}) {
        if(this.rows.get(key(pk,rk))?.etag!==etag) throw {statusCode:412};
        this.rows.delete(key(pk,rk));
    }
}
const events=[];
let sending=false, failPublish=false;
Module._load=function(name,...args){
    if(name==="@azure/data-tables")return {TableClient,odata:(_,value)=>value};
    if(name==="@azure/identity")return {DefaultAzureCredential:class{}};
    if(name.endsWith("/logResponse"))return {logScheduled:async()=>{}};
    if(name.endsWith("/doGuidsToPrivate"))return {doGuidsToPrivate:async()=>{
        events.push("publish");
        if(failPublish)throw Error("offline");
        return 1;
    }};
    if(name.endsWith("/doSendPush"))return {doSendPush:async message=>{
        events.push(message.heading);return sending;
    }};
    if(/functions\/(teamCreate|compDraw|league)$/.test(name))return {};
    return load.call(this,name,...args);
};
const {runHourly}=require("../dist/src/functions/runIntegrity");
const {markChanged,enqueueNotice}=require("../dist/src/helpers/hourlyWork");
Module._load=load;
const context={warn(){}};
test("hourly repair coalesces publications, persists failed delivery and leaves live ops alone",async()=>{
    put("guids",{partitionKey:"team",rowKey:"team_a",state:"active",name:"Team"});
    put("guids",{partitionKey:"user",rowKey:"user_a"});
    put("guids",{partitionKey:"team_a",rowKey:"user_a",state:"rejecting"});
    put("ops",{partitionKey:"operation_guard",rowKey:"group_a",expires:10});
    put("ops",{partitionKey:"operation_guard",rowKey:"league_b",expires:Date.now()+60000});
    put("ops",{partitionKey:"otp_challenge",rowKey:"expired",expires:0,sends:""});
    put("ops",{partitionKey:"otp_challenge",rowKey:"recent",expires:0,sends:String(Date.now())});
    put("ops",{partitionKey:"court_booking",rowKey:"match_a",status:"confirmed"});
    put("guids",{partitionKey:"match",rowKey:"match_done",state:"complete"});
    put("guids",{partitionKey:"booking",rowKey:"booking_done",ext_reference:"saved",ext_venue:"TestClub",state:"confirmed"});
    put("guids",{partitionKey:"match_done",rowKey:"booking_done"});
    put("guids",{partitionKey:"booking_done",rowKey:"match_done"});
    put("ops",{partitionKey:"court_booking",rowKey:"match_done",status:"confirmed",booking_id:"booking_done",reference:"saved",ext_venue:"TestClub",initiated_by:"user_a"});
    put("ops",{partitionKey:"comp_draw",rowKey:"comp_a",draw_version:1});
    put("ops",{partitionKey:"guids",rowKey:"old",expires:1});
    const batch=async()=> {
        await markChanged();
        await markChanged();
        const notice={userIds:["user_a"],heading:"retry",content:"test"};
        await enqueueNotice(notice);
        await enqueueNotice(notice);
    };
    failPublish=true;
    await assert.rejects(runHourly(context,batch),/offline/);
    assert.deepEqual(events,["publish"]);
    failPublish=false;
    assert.ok(tables.ops.has("publication|graph"));
    await runHourly(context,async()=>{});
    assert.deepEqual(events,["publish","publish","Team","retry"]);
    sending=true;
    await runHourly(context,async()=>{});
    assert.equal(events.filter(x=>x==="retry").length,2);
    assert.equal(tables.guids.get("booking_done|user_a").role,"booked_by");
    assert.equal(tables.guids.get("user_a|booking_done").role,"booked_by");
    assert.equal(tables.guids.has("team_a|user_a"),false);
    assert.deepEqual([...tables.ops.keys()].sort(),["court_booking|match_a","operation_guard|league_b","otp_challenge|recent"]);
});

test("hourly cleanup uses the pending court timestamp and includes the one-hour boundary", async t => {
    const now = Date.now();
    t.mock.method(Date, "now", () => now);
    const cutoff = now - 3_600_000;
    for (const [id, offset] of [["recent", 1], ["boundary", 0], ["old", -1]]) {
        put("ops", { partitionKey: "court_booking", rowKey: "match_" + id, status: "pending",
            ext_venue: "TestClub", timestamp: new Date(cutoff + offset), expiresAt: offset > 0 ? 1 : now + 60000 });
    }
    await runHourly(context, async () => {});
    assert.ok(tables.ops.has("court_booking|match_recent"));
    assert.ok(!tables.ops.has("court_booking|match_boundary"));
    assert.ok(!tables.ops.has("court_booking|match_old"));
});
