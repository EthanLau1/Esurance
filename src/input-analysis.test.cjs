'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const engine=require('./esurance-engine');
const profiles=require('./profiles')(engine);
const analyze=(s,role=1)=>profiles.analyze(role,'','',s);
const {check}=require('../decision/check.cjs');
test('公开代码不含历史案例，用户输入不借用案例结果',()=>{
 assert.deepEqual(profiles.catalog,[]);
 const r=analyze('监测站水质如何？',0);assert.equal(r.origin,'incomplete');assert(!r.caseId&&!r.visual&&!r.profile);
});
test('按实际期间对齐，保留来源和未匹配行，不跨断档累计次数',()=>{
 const r=analyze('月份\t指标A\n2025-04\t100\n2025-01\t1\n2025-02\t2\n2025-05\t9\n\n日期,指标B\n2025/1,40%\n2025/2,22%\n2025/4,15%');
 assert.equal(r.origin,'table');assert.deepEqual(r.analysis.excluded,[1,0]);
 assert.deepEqual(r.analysis.unmatched[0],[{period:'2025-05',line:5}]);
 assert.deepEqual(r.analysis.metrics[0].lines,[3,4,2]);
 assert.equal(r.analysis.changes[1].diff,-7);assert.match(r.summary[1][1],/百分点/);
 assert.equal(r.analysis.links[0].opposite,1);assert.match(r.desc,/不连续/);
 assert.match(r.title,/上升.*下降/);
 assert.equal(analyze('月份,A\n2025-01,0\n2025-02,-2').analysis.changes[0].diff,-2);
});
test('拒绝重复、缺失、混合周期、错误日期、混合单位、无交集和公式',()=>{
 for(const t of ['2025-01,1\n2025-1,2','2025-01,\n2025-02,4','2025-02,2\n2025-03-01,1','2025-02-29,3\n2025-03-01,2','2025-01,2%\n2025-02,4','2025-01,1\n2025-02,2\n月份,B\n2025-03,4','2025-01,=A2\n2025-02,2']){
  const r=analyze('月份,A\n'+t);assert.equal(r.origin,'incomplete');assert(!r.analysis);
 }
});
test('改变输入后缺口变更，求解器独立复核且拒绝冲突',async()=>{
 const make=(weekly,stock)=>analyze('订单1700套，8周后交货，周产能'+weekly+'套，每套用2件支架，支架库存'+stock+'件。');
 for(const [r,gap] of [[make(200,3400),100],[make(220,3400),0],[make(200,2000),700],[analyze('计划开60个班，每班40套，复用700套，每周可供200套，还有8周',0),100]]){
  assert.equal(r.constraints.gap,gap);const verified=await check(r);
  if(process.env.ESURANCE_ENGINE==='ortools')assert.equal(verified.verification,'cp-sat');
 }
 if(process.env.ESURANCE_ENGINE==='ortools'){
  const r=make(200,3400);r.constraints.gap=1;
  await assert.rejects(check(r),e=>e.status===409);
 }
});
