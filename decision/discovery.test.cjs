'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {discover}=require('./discovery.cjs');
const date=n=>new Date(Date.UTC(2024,0,1)+86400000*n).toISOString();
function fixture(){
 const periods=Array.from({length:60},(_,i)=>({at:date(i),event:date(i+.8),deadline:date(i+.5)}));
 const value=i=>((i*19+123)**2%101);
 const series=['流量','工时','需求'].map((name,j)=>({name,domain:name,scope:'甲区',source:'来源'+j,unit:'份',
  policy:{threshold:50,miss:3,falseAlarm:1},rows:periods.map(({event},i)=>({period:i,event,available:event,ingested:event,status:'confirmed',
  value:j===2?value(i-1):value(i)+(j?1:-1)*(i%5-2)*4}))}));
 return {periods,series,season:7};
}
const replay=d=>discover(d,'test',Date.parse(date(100))).results[2];
test('自动枚举目标，独立末段评分，比较单源、组合、季节和前值',()=>{
 const d=fixture(),r=replay(d);
 assert.equal(r.verified,24);assert.equal(r.sealed[0].leadHours,12);
 assert(r.metrics.combined.mae<r.metrics.previous.mae);
 assert(r.metrics.one&&r.metrics.two&&r.metrics.own&&r.metrics.seasonal);
 assert.equal(r.validated,false);assert.equal(r.metrics.combined.n,24);
 const last=d.series[2].rows.at(-1);last.value+=999;
 const changed=replay(d);assert.deepEqual(changed.sealed,r.sealed);assert.notEqual(changed.metrics.combined.mae,r.metrics.combined.mae);
});
test('迟到的修订不进入历史特征，撤回、同源和缺时间均受限',()=>{
 const d=fixture(),r=replay(d);
 d.series[0].rows.push({...d.series[0].rows[20],revised:date(75),ingested:date(76),value:99999});
 assert.deepEqual(replay(d).sealed,r.sealed);
 d.series[1].source=d.series[0].source;assert(!replay(d).sealed);
 delete d.series[0].rows[0].available;assert.throws(()=>replay(d),/时间/);
});
test('本地监测按空间隔离，去重提示，追加修订不回填历史，允许停止',()=>{
 const monitor=require('./watch.cjs').monitor('test'),d=fixture();
 for(const s of d.series){s.rows.pop();s.policy.threshold=-1000}
 const now=Date.parse(date(59.25)),initial={initial:d,revision:0,id:'test'};
 const a=monitor('a',initial,now);
 assert(a.alerts.length>0);assert(a.alerts.every(x=>x.remainingMs===21600000));
 assert.throws(()=>monitor('b',{id:'test',revision:1},now),/版本/);
 assert.throws(()=>monitor('a',initial,now),/版本/);
 const before=d.series[0].rows[20];
 const x=monitor('a',{revision:1,id:'test',changes:[{name:'流量',row:{...before,value:1e6,revised:date(59.1)}}]},now);
 assert.deepEqual(x.alerts,[]);assert.deepEqual(x.report.results[2].sealed,a.report.results[2].sealed);
 assert(monitor('a',{id:'test',revision:2,stop:true},now).stopped);
});
test('有投入但无兑现须有明确零值，缺报不当零，周边变化须另有对照',()=>{
 const d=fixture(),now=Date.parse(date(90));
 d.relationships=[{kind:'commitment',from:'流量',to:'工时',lag:1,basis:'测试项目一致'}];
 d.series[1].rows[8].value=0;
 const check=()=>discover(d,'test',now).signals.some(x=>x.period===8);
 assert(check());d.series[1].rows[8].status='withdrawn';assert(!check());
 d.relationships[0].kind='neighbor';assert.throws(check,/对照/);
 d.series[1].scope='乙区';d.series[2].scope='丙区';d.relationships[0].control='需求';
 assert(discover(d,'test',now).signals.length>0);
});
test('监测重启恢复并避免重复发出持续中的提醒',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'watch-test-')),'watch.sqlite');
 const d=fixture();for(const s of d.series){s.rows.pop();s.policy.threshold=-1000}
 const now=Date.parse(date(59.25));
 const first=require('./watch.cjs').monitor('test',file);
 assert(first('a',{initial:d,revision:0,id:'test'},now).alerts.length>0);
 const restarted=require('./watch.cjs').monitor('test',file);
 const next=restarted('a',{id:'test',revision:1},now);
 assert.equal(next.revision,2);assert.deepEqual(next.alerts,[]);
});
