'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const engine=require('./esurance-engine'),create=require('./profiles');
const p=create(engine),run=(text,i=1)=>p.analyze(i,'','',text);
const order='订单1700套，8周后交货，周产能200套，';
test('只用已确认且可分配的数量',()=>{
 const r=run(order+'每套用2件支架，支架库存3400件，已被其他订单占用1000件。');
 assert.equal(r.constraints.parts,2400);assert.equal(r.constraints.gap,500);
 assert.equal(run(order+'周产能已调整为100套。').constraints.gap,900);
 assert.equal(run(order+'成品库存100套尚未确认。').constraints.gap,100);
 assert.equal(run('计划开60个班，每班40套，可调入800套待确认，每周可供200套，还有8周。',0).constraints.gap,800);
});
test('对象、单位、版本和重复扣除不明确时停止计算',()=>{
 for(const t of [order+'周产能100套。',order+'每套用2件支架，支架库存3400件，冻结100件，占用100件。',order.replace('200套','200台'),order+'下周起周产能调整为100套'])assert.equal(run(t).origin,'incomplete',t);
 assert.equal(run('甲区预计入学人数1200人，乙区可招生学位1300个。',0).origin,'incomplete');
});
test('短表和无全局交集不抹去原有配对',()=>{
 const s='月份,A\n2025-01,1\n2025-02,2\n2025-03,3\n2025-04,4\n月份,B\n2025-01,4\n2025-02,3\n2025-03,2\n2025-04,1\n月份,C\n';
 for(const c of ['2025-03,1\n2025-04,2','2025-06,3']){
  const r=run(s+c);assert.equal(r.analysis.links[0].opposite,3);
  assert.equal(r.analysis.periods.length,c.includes('06')?0:2);
 }
});
test('普通粘贴自动轮换目标并比较单表和多表，缺可得日不报提前量',()=>{
 const text=['流量','工时','需求'].map((name,j)=>'日期,'+name+'\n'+Array.from({length:60},(_,i)=>
  new Date(Date.UTC(2025,0,1+i)).toISOString().slice(0,10)+','+((i*13+j*7)%31)).join('\n')).join('\n');
 const r=run(text);assert.equal(r.analysis.experiments.length,3);
 for(const x of r.analysis.experiments){
  assert.equal(x.grade,'E0');assert.equal(x.verified,24);
  assert(x.metrics.rolling&&x.metrics.previous&&x.metrics.combined);assert(!x.sealed);
 }
 assert.match(r.facts.join(''),/最优对照/);
});
