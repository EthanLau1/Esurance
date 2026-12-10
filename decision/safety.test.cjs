'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
process.env.ESURANCE_LOCAL=fs.mkdtempSync(path.join(os.tmpdir(),'esurance-safety-'));
const init=require('./api.cjs');
test('unverified resource commitments and premature outcomes fail closed',async()=>{
 const a=init(null,'test','a'), b=init(null,'test','b');
 const {cases,keys}=await a('catalog'),c=cases[3];
 const p=Object.fromEntries(keys.map((k,i)=>[k,c.sample[i]]));
 const body={caseId:c.id,p,choice:'combined',source:'synthetic',owner:'test',title:'test',deadline:new Date(Date.now()+3600000).toISOString()};
 const resource={field:'stock',resource:'shared',unit:'台',capacity:p.stock,confirmed:true,from:'2030-01-01',until:'2030-03-01'};
 for(const api of [a,b])await assert.rejects(api('create',{...body,commitments:[resource]}),e=>e.status===409);
 const record=await a('create',body);
 await assert.rejects(a('outcome',{id:record.id,rev:1,note:'test',actual:0},{id:'v',roles:['核验']}),e=>e.status===409);
 assert.equal((await a('history')).length,1);
});
