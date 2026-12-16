const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
process.env.RESOURCE_GROUP_PREFIX = 'test';
process.env.INTRA_CLUB_BOT_KEY = 'test-only';
const original = Module._load;
const sent = [];
Module._load = function(id) {
    if (id === '@azure/functions') return {app:{http(){}}};
    if (id === '@azure/identity') return {DefaultAzureCredential:class {}};
    if (id === '@azure/data-tables') return {TableClient: class {
        async getEntity(pk,rk) { return {email:rk === 'user_one' ? 'one@example.invalid' : undefined}; }
    }};
    if (id.endsWith('/sendOtpEmail')) return {sendEmail:async (...args)=>sent.push(args)};
    if (id.endsWith('/doSendPush')) return {doSendPush:async msg=>!!sent.push(msg)};
    return original.apply(this, arguments);
};
const {systemPush,systemEmail}=require('../dist/src/functions/systemDelivery');
Module._load = original;
const bot = { caller_id:'bot_0000-00-00_00-00-00_bootstrap00b', signature:'test-only' };
const call = (handler,data,auth=bot)=>handler({json:async()=>({...auth,data})},{});
test('delivery requires the verified bot and resolves email from the registered account', async()=>{
    const data = {user_id:'user_one',email:'other@example.invalid',subject:'Subject',message:'Test'};
    for(const handler of [systemEmail,systemPush]) {
        for(const auth of [{},{...bot,caller_id:'user_one'},{...bot,signature:'invalid'}])
            assert.equal((await call(handler,data,auth)).status,401);
    }
    assert.equal((await call(systemEmail,{...data,subject:'a\nb'})).status,400);
    assert.equal((await call(systemEmail,{...data,user_id:'user_missing'})).status,404);
    assert.equal((await call(systemEmail,data)).status,200);
    assert.deepEqual(sent,[['one@example.invalid','Subject','Test']]);
});
test('push preserves club routing and rejects external links', async()=>{
    const data = {user_ids:['user_one'],title:'Title',message:'Message',entity_id:'match_a',path:'match/match_a'};
    assert.equal((await call(systemPush,{...data,path:'https://example.invalid'})).status,400);
    assert.equal((await call(systemPush,data)).status,200);
    assert.equal(sent.at(-1).entityId,'match_a');
    assert.equal(sent.at(-1).path,data.path);
});
