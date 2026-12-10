'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
process.env.ESURANCE_LOCAL=fs.mkdtempSync(path.join(os.tmpdir(),'esurance-test-'));
const init=require('./api.cjs');
const api=init(null,'test');
const throws=status=>e=>e.status===status;
async function complete(record,c,actual){
 let r=record;
 const call=(action,data,actor)=>api(action,{id:r.id,rev:r.rev,...data},actor);
 for(const [role] of c.contacts)if(!r.workflow.confirmations[role])r=await call('receipt',{role,note:'确认',status:'confirmed'});
 r=await call('approve',{evidence:'批准记录'},{id:'approver',roles:['审批']});
 r=await call('execute',{evidence:'执行记录'},{id:'operator',roles:['执行']});
 return call('outcome',{note:'测试结束',actual,evidence:'核验记录'},{id:'verifier',roles:['核验']});
}

test('six domain contracts, concurrency, receipts, restart, closed records',async()=>{
 const {cases,keys}=await api('catalog');
 assert.equal(cases.length,6);
 for(const c of cases){
  assert.deepEqual(c.nodes.flatMap(n=>n.fields).sort(),[...keys].sort());
  assert(c.nodes.every(n=>c.contacts.some(([role])=>role===n.role)));
  const p=Object.fromEntries(keys.map((k,i)=>[k,c.sample[i]]));
  const v=await api('preview',{p});
  assert.equal(v.length,3);
  if(process.env.ESURANCE_ENGINE==='ortools')assert.match(v[2].engine,/OR-Tools/);
 }
 const c=cases[3],p=Object.fromEntries(keys.map((k,i)=>[k,c.sample[i]]));
 const body={caseId:c.id,p,choice:'combined',source:'合成',owner:'测试岗',title:'<example>',deadline:new Date(Date.now()+3600000).toISOString()};
 await assert.rejects(api('create',{...body,deadline:'2001-01-01'}),throws(400));
 await assert.rejects(api('create',{...body,caseId:['gov-finance']}),throws(400));
 for(const per of [0,-1,1.2,1e10,null,'2'])await assert.rejects(api('preview',{p:{...p,per}}),throws(400));
 const first=await api('create',body);
 const ref={id:first.id,rev:1,role:'采购',status:'confirmed',note:'合成调整',key:'parts',value:0};
 await assert.rejects(api('receipt',{...ref,role:'未知'}),throws(400));
 const writes=await Promise.allSettled([api('receipt',ref),api('receipt',ref)]);
 assert.equal(writes.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(writes.find(x=>x.status==='rejected').reason.status,409);
 const [revised,original]=await init(null,'restart')('history');
 assert.deepEqual(original,first);assert.equal(revised.previous,first.hash);
 assert(revised.plans[2].gap>original.plans[2].gap);
 assert.deepEqual(revised.receipts[0].impact.roles,['生产计划','销售','财务']);
 const closed=await complete(revised,c,1);
 assert.equal(closed.workflow.status,'已核验');
 await assert.rejects(api('receipt',{...ref,rev:closed.rev}),throws(409));
 assert.equal((await api('history')).length,closed.rev);
});
test('缺少权属方确认的资源承诺被拒绝',async()=>{
 const {cases,keys}=await api('catalog'),c=cases[3];
 const p=Object.fromEntries(keys.map((k,i)=>[k,c.sample[i]]));
 const item={field:'stock',resource:'测试库位',unit:'台',capacity:p.stock,confirmed:true,from:'2030-01-01',until:'2030-03-01'};
 const body={caseId:c.id,p,choice:'combined',source:'合成',owner:'测试',title:'资源测试',deadline:new Date(Date.now()+3600000).toISOString(),commitments:[item]};
 await assert.rejects(api('create',body),throws(409));
});
test('截止后回执只能改变末版，不能给截止前的判断加分',async t=>{
 const {cases,keys}=await api('catalog'),c=cases[3];
 const p=Object.fromEntries(keys.map((k,i)=>[k,c.sample[i]]));
 t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,0,1)});
 const first=await api('create',{caseId:c.id,p,choice:'combined',source:'合成',owner:'测试',title:'时间测试',deadline:new Date(Date.now()+60000).toISOString()});
 const b={id:first.id,rev:1,key:'parts',value:0,note:'确认',status:'confirmed'};
 await assert.rejects(api('receipt',{...b,role:'销售'}),throws(403));
 t.mock.timers.tick(60000);
 const late=await api('receipt',{...b,role:'采购'});
 const result=await complete(late,c,late.plans[2].gap);
 const {scores}=result.outcome;
 assert.equal(scores.latest.absoluteError,0);assert.equal(scores.latest.timely,false);
 assert.equal(scores.beforeDeadline.rev,1);assert.equal(scores.first.absoluteError,650);
});
