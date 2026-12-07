'use strict';
const crypto=require('node:crypto'),path=require('node:path');
const {connect,error}=require('./store.cjs');
const {catalog,keys}=require('./domains.cjs');
const {affected}=require('./graph.cjs');
const {solve}=require('./optimizer.cjs');
function clean(value,max=120){
 if(typeof value!=='string'||!value.trim()||value.length>max)throw error('请填写有效的文字，最多 '+max+' 字');
 return value.trim();
}
function prepare(record,requested=[]){
 const {caseId,p,plans,choice}=record;
 const plan=plans.find(x=>x.mode===choice),gov=caseId.startsWith('gov-');
 const limit=record.limit;
 if(limit!=null&&(!Number.isSafeInteger(limit)||limit<0))throw error('约束上限必须是非负整数');
 const key=gov?'earlyGap':'cost';
 record.policy={objective:gov?'优先保障首期服务':'控制交付增量成本',key,limit:limit??null};
 if(limit!=null&&plan[key]>limit)throw error(gov?'首期未覆盖量超过允许值':'交付增量成本超过允许值',409);
 if(!Array.isArray(requested)||requested.length>3)throw error('无效的资源承诺');
 const amounts={stock:Math.min(p.stock,p.early+p.late),parts:p.parts-plan.remainingParts,budget:plan.cost};
 const ids=new Set(),fields=new Set();
 record.commitments=requested.map(x=>{
  const resource=clean(x?.resource),unit=clean(x.unit,20),from=Date.parse(x.from),until=Date.parse(x.until);
  if(ids.has(resource)||fields.has(x.field)||!Object.hasOwn(amounts,x.field)||!Number.isSafeInteger(x.capacity)||x.capacity<0||
    !Number.isFinite(from)||!Number.isFinite(until)||from>=until||x.confirmed!==true)throw error('请核对已确认的资源、容量和占用起止时间');
  ids.add(resource);fields.add(x.field);
  return {resource,unit,from:new Date(from).toISOString(),until:new Date(until).toISOString(),confirmed:true,
   field:x.field,capacity:x.capacity,amount:amounts[x.field]};
 });
 return record;
}
module.exports=function(profiles,build,space=null){
 const root=process.env.ESURANCE_LOCAL||path.join(__dirname,'../.local');
 const {append,latest,list}=connect(space?path.join(root,'spaces',space):root,build);
 const domain=catalog(profiles),scenarios=domain.scenarios;
 return async function(action,b){
  if(action==='catalog')return domain;
  if(action==='history')return list();
  if(!b||typeof b!=='object')throw error('请求格式有误');
  if(action==='preview')return solve(b.p);
  if(action==='create'){
   if(typeof b.caseId!=='string'||!Object.hasOwn(scenarios,b.caseId)||!['internal','stock','combined'].includes(b.choice))throw error('请选择有效场景与方案');
   const due=Date.parse(clean(b.deadline,40));
   if(!Number.isFinite(due)||due<=Date.now())throw error('截止时间须晚于当前时间');
   const p=Object.fromEntries(keys.map(k=>[k,b.p?.[k]]));
   const plans=await solve(p);
   if(due<=Date.now())throw error('截止时间已过');
   return append(prepare({limit:b.limit??null,id:crypto.randomUUID(),rev:1,caseId:b.caseId,title:clean(b.title),source:clean(b.source,400),
    owner:clean(b.owner),deadline:new Date(due).toISOString(),choice:b.choice,p,plans,event:'封存',receipts:[],opened:new Date().toISOString()},b.commitments));
  }
  if(!['receipt','outcome'].includes(action))throw error('接口不存在',404);
  const old=latest(clean(b.id));
  if(old.rev!==b.rev||old.outcome)throw error('版本已变化或已核验，请刷新记录',409);
  const {hash,...prior}=old;
  const next={...prior,rev:old.rev+1,previous:hash};
  if(action==='receipt'){
   const role=clean(b.role);
   if(!domain.cases.find(c=>c.id===old.caseId).contacts.some(row=>row[0]===role))throw error('协作岗位无效');
   const receipt={role,note:clean(b.note,500),at:new Date().toISOString()};
   if(b.key){
    if(!keys.includes(b.key))throw error('未知字段');
    const owner=domain.cases.find(c=>c.id===old.caseId).nodes.find(n=>n.fields.includes(b.key));
    if(owner?.role!==role)throw error('此约束由'+owner.role+'负责核对',403);
    Object.assign(receipt,{key:b.key,before:old.p[b.key],after:b.value});
    next.p={...old.p,[b.key]:b.value};next.plans=await solve(next.p);
    const nodes=affected(domain.cases.find(c=>c.id===old.caseId).nodes,b.key);
    const before=old.plans.find(v=>v.mode===old.choice),after=next.plans.find(v=>v.mode===old.choice);
    receipt.impact={objects:nodes.map(n=>n.label),roles:[...new Set(nodes.map(n=>n.role))].filter(r=>r!==role),
     gap:after.gap-before.gap,cost:after.cost-before.cost};
   }
   next.receipts=[receipt];next.event='回执';
  }else{
   if(!Number.isSafeInteger(b.actual)||b.actual<0||b.actual>2e7)throw error('请填写实际未交数量');
   next.receipts=[];next.event='核验';const versions=list(old.id);
   const score=r=>{
    if(!r)return null;
    const predicted=r.plans.find(v=>v.mode===r.choice).gap;
    const leadMs=Date.parse(r.deadline)-Date.parse(r.at);
    return {rev:r.rev,hash:r.hash,build:r.build,sealedAt:r.at,predicted,leadMs,timely:leadMs>0,
     residual:b.actual-predicted,absoluteError:Math.abs(b.actual-predicted)};
   };
   const scores={first:score(versions.at(-1)),beforeDeadline:score(versions.find(r=>Date.parse(r.at)<Date.parse(r.deadline))),latest:score(old)};
   next.outcome={actual:b.actual,note:clean(b.note,500),at:new Date().toISOString(),scores};
  }
  if(action==='receipt')prepare(next,old.commitments);
  return append(next);
 };
};
