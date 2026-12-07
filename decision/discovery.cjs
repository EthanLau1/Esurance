'use strict';
// A period is an explicit forecast origin and a later observation.
// No ordinal offsets are inferred from missing calendar rows.
const {createHash}=require('node:crypto');
const {evaluate}=require('../src/input-analysis.js');
const {error}=require('./store.cjs');
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

function stamp(s){
 if(typeof s!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(s)||!Number.isFinite(Date.parse(s))||
   new Date(s).toISOString()!==s.replace(/(\d\d:\d\d:\d\d)Z$/,'$1.000Z'))throw error('请提供含 UTC 时区的完整时间');
 return Date.parse(s);
}
function validate(input,now){
 const {series,periods,season=1}=input||{};
 if(!Array.isArray(series)||series.length<1||series.length>12||!Array.isArray(periods)||!periods.length||periods.length>256||
  !Number.isInteger(season)||season<1||season>52)throw error('需提供 1 至 12 个指标和最多 256 个有序期间');
 const names=new Set();
 const times=periods.map((p,i)=>{
  const at=stamp(p?.at),event=stamp(p.event),deadline=p.deadline?stamp(p.deadline):null;
  if(at>=event||at>now||i&&stamp(periods[i-1].event)>at)throw error('预测时点必须早于结果，期间不能重叠或倒序');
  return {at,event,deadline};
 });
 const columns=series.map(m=>{
  if(!m||!['name','scope','unit','domain','source'].every(k=>typeof m[k]==='string'&&m[k].trim()&&m[k].length<=80)||
   names.has(m.name)||!Array.isArray(m.rows)||m.rows.length>512)throw error('请核对指标、对象、来源、单位与行数');
  names.add(m.name);
  const policy=m.policy;
  if(policy&&(!Number.isFinite(policy.threshold)||![policy.miss,policy.falseAlarm].every(x=>Number.isFinite(x)&&x>=0&&x<=1e9)))throw error('告警阈值和误报漏报成本无效');
  const byPeriod=new Map();
  for(const r of m.rows){
   if(!Number.isInteger(r?.period)||!times[r.period]||!Number.isFinite(r.value)||Math.abs(r.value)>1e12||!['confirmed','pending','withdrawn'].includes(r.status))throw error('请检查数值、期间与确认状态');
   const event=stamp(r.event),available=stamp(r.available),ingested=stamp(r.ingested),revised=r.revised?stamp(r.revised):available;
   if(ingested>now||event!==times[r.period].event||available<event||revised<available||ingested<revised)throw error('数据时序冲突，请确认发生、公开、修订和入库时间');
   const versions=byPeriod.get(r.period)||[];
   if(versions.some(v=>v.revised===revised))throw error('同一期间存在冲突版本');
   versions.push({value:r.value,revised,ingested,status:r.status,available});byPeriod.set(r.period,versions);
  }
  for(const vs of byPeriod.values())vs.sort((a,b)=>b.revised-a.revised);
  return {...m,get(i,t){
   const v=byPeriod.get(i)?.find(x=>x.ingested<=t);
   return v?.status==='confirmed'?v.value:null;
  }};
 });
 return {columns,times,season};
}
// A missing row is never evidence of zero activity. Require explicit observations.
function trace(relationships=[],columns,times,now){
 if(!Array.isArray(relationships)||relationships.length>48)throw error('关系数量或格式无效');
 const signals=[];
 for(const link of relationships){
  const a=columns.find(m=>m.name===link?.from),b=columns.find(m=>m.name===link?.to);
  if(!a||!b||a===b||a.source===b.source||!Number.isInteger(link.lag)||link.lag<0||link.lag>52||
    typeof link.basis!=='string'||!link.basis.trim()||link.basis.length>200)throw error('请提供两项独立记录、时间间隔与关联依据');
  const {kind,lag,basis}=link;
  if(!['commitment','allocation','transmission','neighbor'].includes(kind))throw error('关系类型无效');
  if(kind==='allocation'&&(a.scope!==b.scope||a.unit!==b.unit))throw error('供需差额必须使用同一范围与单位');
  if(kind==='commitment'&&a.scope!==b.scope)throw error('投入与兑现对象不匹配');
  const control=columns.find(m=>m.name===link.control);
  if(kind==='neighbor'&&(!control||control.unit!==b.unit||new Set([a.scope,b.scope,control.scope]).size!==3))throw error('周边变化需要独立对照地区和同单位指标');
  for(let i=lag;i<times.length;i++){
   const x=a.get(i-lag,now),y=b.get(i,now);
   if(x===null||y===null)continue;
   const record={kind,basis,from:a.name,to:b.name,period:i,lag,grade:'candidate',x,y};
   if(kind==='commitment'&&x>0&&y===0)signals.push({...record,reason:'投入后指定期间未观察到兑现量，需核对实际进度'});
   if(kind==='allocation'&&x>y)signals.push({...record,gap:x-y,unit:a.unit});
   if(kind==='transmission'||kind==='neighbor'){
    const before=a.get(i-lag-1,now),prior=b.get(i-1,now);
    if(before===null||prior===null||x===before)continue;
    let delta=y-prior;
    if(kind==='neighbor'){
     const c=control.get(i,now),d=control.get(i-1,now);
     if(c===null||d===null)continue;
     delta-=c-d;
    }
    if(delta!==0)signals.push({...record,sourceChange:x-before,relativeChange:delta,control:control?.name});
   }
  }
 }
 return signals;
}
function discover(input,build,now=Date.now()){
 const {columns,times,season}=validate(input,now);
 return {mode:'historical-replay',signals:trace(input.relationships,columns,times,now),evaluatedAt:new Date(now).toISOString(),results:columns.map(t=>evaluate(t,columns,times,season,now,build,digest))};
}
module.exports={discover};
