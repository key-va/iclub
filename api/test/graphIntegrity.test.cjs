const { test } = require("node:test");
const assert = require("node:assert/strict");
const { repairGraph } = require("../dist/src/services/graphIntegrity");

function fixture() {
    const rows = new Map(), notices = [], warnings = [], guarded = new Set();
    let version = 0;
    const put = (a,b,values = {}) => rows.set(a+"|"+b, { ...values, partitionKey:a, rowKey:b, etag:String(++version) });
    const get = (a,b) => rows.get(a+"|"+b);
    const entity = (id,state = "active") => put(id.split("_")[0], id, {name:id,state});
    const link = (a,b,values) => { put(a,b,values); put(b,a,values); };
    const graph = {
        async updateEntity(row, mode, {etag}) {
            const {partitionKey:a,rowKey:b} = row;
            assert.equal(mode, "Replace");
            assert.equal(get(a,b).etag, etag);
            put(a,b,row);
            return get(a,b);
        },
        async createEntity(row) {
            const {partitionKey:a,rowKey:b} = row;
            assert.equal(get(a,b), undefined);
            put(a,b,row);
        },
        async deleteEntity(a,b,{etag}) {
            assert.equal(get(a,b).etag, etag);
            rows.delete(a+"|"+b);
        }
    };
    const hooks = { guarded, async beforeWrite(){}, async recovery(){}, async finish(){},
        async notify(_,message){ notices.push(message); }, warn(...args){warnings.push(args);} };
    const run = () => repairGraph(graph, [...rows.values()], hooks);
    return { put,get,entity,link,run,guarded,notices,warnings,hooks };
}

test("repair only trusted forward rows and respect active guards and conflicting permissions", async () => {
    const f = fixture();
    for (const id of ["group_a","user_a","user_b","user_c","user_d","user_e"]) f.entity(id);
    f.put("group_a","user_a",{state:"active", is_participant:true});
    f.put("group_a","user_b",{state:"pending"});
    f.put("user_b","group_a",{state:"active",old:true});
    f.put("group_a","user_c",{is_admin:true});
    f.put("user_d","group_a",{is_participant:true});
    f.put("group_a","user_e",{state:"left"});
    f.put("user_e","group_a",{is_admin:true});
    f.guarded.add("group_a");
    assert.equal(await f.run(),0);
    f.guarded.clear();
    assert.equal(await f.run(),2);
    assert.equal(f.get("user_a","group_a").is_participant,true);
    assert.equal(f.get("user_b","group_a").state,"pending");
    assert.equal(f.get("user_b","group_a").old,undefined);
    assert.equal(f.get("user_c","group_a"),undefined);
    assert.equal(f.get("group_a","user_d"),undefined);
    assert.equal(f.get("user_e","group_a").is_admin,true);
    assert.equal(await f.run(),0);
});

test("finish interrupted withdrawals without freeing a player in another live match", async () => {
    const f = fixture();
    for (const id of ["user_a","user_b","user_c","user_d","ladder_l","match_new"]) f.entity(id);
    for (const id of ["user_a","user_b","user_c","user_d"])
        f.link("ladder_l",id,{state:"busy",is_participant:true});
    f.entity("match_old","withdrawing");
    for (const id of ["match_old","match_new"]) {
        f.link(id,"ladder_l");
        f.link(id,"user_a",{role:"challenger"});
        f.link(id,id==="match_old"?"user_b":"user_c",{role:"defender"});
    }
    await f.run();
    assert.equal(f.get("match","match_old").state,"withdrawn");
    for (const [user,state] of [["user_a","busy"],["user_b","active"],["user_c","busy"],["user_d","active"]]) {
        assert.equal(f.get("ladder_l",user).state,state);
        assert.equal(f.get(user,"ladder_l").state,state);
    }
    assert.deepEqual(f.notices[0].userIds,["user_b"]);
    assert.equal(await f.run(),0);
    assert.equal(f.notices.length,1);
});

test("reject join requests in both directions, retain administrators and archive rejected creations", async () => {
    const f = fixture();
    for (const id of ["club_a","ladder_l","user_a","user_b"]) f.entity(id);
    f.entity("group_g","rejected");
    f.link("club_a","group_g");
    f.link("group_g","user_b",{is_admin:true});
    f.put("ladder_l","user_a",{state:"rejecting",is_admin:true});
    f.link("ladder_l","user_b",{state:"rejecting"});
    await f.run();
    assert.equal(f.get("group","group_g").state,"archived");
    assert.equal(f.get("club_a","group_g"),undefined);
    assert.equal(f.get("user_b","group_g"),undefined);
    assert.equal(f.get("user_b","ladder_l"),undefined);
    assert.equal(f.get("ladder_l","user_b"),undefined);
    assert.equal(f.get("ladder_l","user_a").state,undefined);
    assert.equal(f.get("user_a","ladder_l").is_admin,true);
    assert.equal(f.notices.length,3);
    assert.equal(await f.run(),0);
});

test("only abandoned challenge links are purged; uncertain or recent references are reported", async () => {
    const f = fixture();
    f.entity("ladder_l");
    f.link("ladder_l","match_old",{timestamp:new Date(0)});
    f.link("ladder_l","match_new",{timestamp:new Date()});
    f.link("ladder_l","user_missing",{timestamp:new Date(0)});
    assert.equal(await f.run(),2);
    assert.equal(f.get("ladder_l","match_old"),undefined);
    assert.ok(f.get("ladder_l","match_new"));
    assert.ok(f.get("ladder_l","user_missing"));
    assert.ok(f.warnings.length);
});
