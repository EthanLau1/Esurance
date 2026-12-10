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
 // Existing client-provided capacity is not an authoritative resource ledger.
 if(requested.length)throw error('资源权属方确认尚未接入，暂不能登记资源承诺',409);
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
module.exports=function(profiles,build,space=null,channelConfig=null){
 const root=process.env.ESURANCE_LOCAL||path.join(__dirname,'../.local');
 const {append,latest,list,channel,ledger}=connect(space?path.join(root,'spaces',space):root,build,channelConfig);
 const domain=catalog(profiles),scenarios=domain.scenarios;
 const run=async function(action,b,actor=null){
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
    owner:clean(b.owner),deadline:new Date(due).toISOString(),choice:b.choice,p,plans,event:'封存',receipts:[],opened:new Date().toISOString(),
    workflow:{status:'待确认',planVersion:1,required:domain.cases.find(c=>c.id===b.caseId).contacts.map(row=>row[0]),confirmations:{}}},b.commitments));
  }
  if(!['receipt','dispatch','reserve','resource-action','approve','execute','outcome'].includes(action))throw error('接口不存在',404);
  const old=latest(clean(b.id));
  if(action==='dispatch'&&actor?.id&&actor.roles?.includes('派发')){
   const previous=list(old.id).find(r=>r.dispatch?.requestId===b.requestId);
   if(previous){
    const requested={requestId:b.requestId,to:b.to,sequence:b.sequence,purpose:b.purpose,fields:b.fields,actor:actor.id,baseRev:b.rev};
    if(JSON.stringify(previous.dispatch)!==JSON.stringify(requested))throw error('重复请求内容不一致',409);
    return previous;
   }
  }
  if(old.rev!==b.rev||old.outcome)throw error('版本已变化或已核验，请刷新记录',409);
  const {hash,...prior}=old;
  const next={...prior,rev:old.rev+1,previous:hash};
  delete next.dispatch;
  const wf=old.workflow&&structuredClone(old.workflow);
  if(!wf)throw error('旧记录需先完成迁移和人工核对',409);
  if(action!=='receipt'&&(!actor?.id||!actor.roles?.includes(({dispatch:'派发',reserve:'派发','resource-action':'派发',approve:'审批',execute:'执行',outcome:'核验'})[action])))throw error('当前身份无权执行此操作',403);
  if(action==='resource-action'){
   const item=(wf.reservations||[]).find(r=>r.requestId===b.reservationId);
   if(!item||!['used','released'].includes(b.operation))throw error('资源操作无效');
   if(b.operation==='used'&&(wf.status!=='已批准'||item.status!=='confirmed'||Date.parse(item.expires)<=Date.now()))throw error('资源不可执行或已过期',409);
   if(b.operation==='released'&&!['pending','confirmed','stale'].includes(item.status))throw error('资源当前不可取消',409);
   const event={id:clean(b.requestId,100),to:item.to,task:old.id,sequence:b.sequence,purpose:clean(b.purpose,100),type:'reservation_action',planVersion:item.planVersion,expires:b.operation==='released'?new Date(Date.now()+3600000).toISOString():old.deadline,payload:{reservationId:item.requestId,operation:b.operation}};
   item.status=b.operation==='used'?'use_pending':'release_pending';next.workflow=wf;next.event='资源操作';next.receipts=[];
   return append(next,[event]);
  }
  if(action==='reserve'){
   if(wf.status!=='待确认'||(wf.reservations||[]).some(r=>r.field===b.field&&!['released','rejected'].includes(r.status)))throw error('当前资源已有申请或方案状态不符',409);
   const plan=old.plans.find(x=>x.mode===old.choice),p=old.p;
   const amounts={stock:Math.min(p.stock,p.early+p.late),parts:p.parts-plan.remainingParts,budget:plan.cost};
   if(!Object.hasOwn(amounts,b.field)||!Number.isSafeInteger(amounts[b.field])||amounts[b.field]<=0)throw error('当前方案没有可申请的资源');
   const expires=Date.parse(b.expires),start=Date.parse(b.start),end=Date.parse(b.end);
   if(![expires,start,end].every(Number.isFinite)||expires<=Date.now()||expires>Date.parse(old.deadline)||expires>end||start>=end)throw error('资源占用期限无效');
   const event={id:clean(b.requestId,100),to:clean(b.to,100),task:old.id,sequence:b.sequence,purpose:clean(b.purpose,100),type:'reservation',planVersion:wf.planVersion,expires:old.deadline,
    payload:{resource:clean(b.resource),unit:clean(b.unit,20),amount:amounts[b.field],start:new Date(start).toISOString(),end:new Date(end).toISOString(),expires:new Date(expires).toISOString()}};
   wf.reservations=[...(wf.reservations||[]),{requestId:event.id,to:event.to,field:b.field,amount:event.payload.amount,expires:event.payload.expires,planVersion:wf.planVersion,status:'pending'}];
   next.workflow=wf;next.event='资源申请';next.receipts=[];
   return append(next,[event]);
  }
  if(action==='dispatch'){
   if(wf.status!=='待确认')throw error('当前状态不能派发任务',409);
   const available={caseId:old.caseId,deadline:old.deadline,gap:old.plans.find(x=>x.mode===old.choice).gap};
   if(!Array.isArray(b.fields)||!b.fields.length||new Set(b.fields).size!==b.fields.length||b.fields.some(k=>!Object.hasOwn(available,k)))throw error('共享字段无效');
   const event={id:clean(b.requestId,100),to:clean(b.to,100),task:old.id,sequence:b.sequence,purpose:clean(b.purpose,100),type:'task',planVersion:wf.planVersion,expires:old.deadline,payload:Object.fromEntries(b.fields.map(k=>[k,available[k]]))};
   next.event='派发';next.receipts=[];next.workflow=wf;
   next.dispatch={requestId:b.requestId,to:b.to,sequence:b.sequence,purpose:b.purpose,fields:b.fields,actor:actor.id,baseRev:b.rev};
   return append(next,[event]);
  }
  if(action==='receipt'){
   if(!['待确认'].includes(wf.status))throw error('当前阶段不能修改回执',409);
   const role=clean(b.role);
   if(!domain.cases.find(c=>c.id===old.caseId).contacts.some(row=>row[0]===role))throw error('协作岗位无效');
   if(!['accepted','confirmed','objection'].includes(b.status))throw error('请选择接单、确认或提出异议');
   const receipt={role,status:b.status,note:clean(b.note,500),at:new Date().toISOString()};
   if(b.key){
    if(!keys.includes(b.key))throw error('未知字段');
    const owner=domain.cases.find(c=>c.id===old.caseId).nodes.find(n=>n.fields.includes(b.key));
    if(owner?.role!==role)throw error('此约束由'+owner.role+'负责核对',403);
    Object.assign(receipt,{key:b.key,before:old.p[b.key],after:b.value});
    next.p={...old.p,[b.key]:b.value};next.plans=await solve(next.p);
    wf.planVersion++;wf.confirmations={};
    for(const item of wf.reservations||[])if(!['released','rejected'].includes(item.status))item.status='stale';
    const nodes=affected(domain.cases.find(c=>c.id===old.caseId).nodes,b.key);
    const before=old.plans.find(v=>v.mode===old.choice),after=next.plans.find(v=>v.mode===old.choice);
    receipt.impact={objects:nodes.map(n=>n.label),roles:[...new Set(nodes.map(n=>n.role))].filter(r=>r!==role),
     gap:after.gap-before.gap,cost:after.cost-before.cost};
   }
   wf.confirmations[role]={status:receipt.status,note:receipt.note,planVersion:wf.planVersion,at:receipt.at};
   next.receipts=[receipt];next.event='回执';
  }else if(action==='approve'){
   if((wf.reservations||[]).some(r=>!['released','rejected'].includes(r.status)&&(r.status!=='confirmed'||Date.parse(r.expires)<=Date.now())))throw error('资源未确认或已过期',409);
   if((wf.reservations||[]).some(r=>['released','rejected'].includes(r.status)&&!wf.reservations.some(x=>x.field===r.field&&x.status==='confirmed'&&Date.parse(x.expires)>Date.now())))throw error('未获资源需重新确认',409);
   if(wf.status!=='待确认'||wf.required.some(role=>wf.confirmations[role]?.planVersion!==wf.planVersion||wf.confirmations[role]?.status!=='confirmed'))throw error('仍有岗位未确认当前方案或提出异议',409);
   wf.status='已批准';wf.approvedBy=actor.id;wf.approvalEvidence=clean(b.evidence,500);next.event='批准';next.receipts=[];
  }else if(action==='execute'){
   if((wf.reservations||[]).some(r=>!['released','rejected','used'].includes(r.status)))throw error('资源尚未由权属方确认占用',409);
   if((wf.reservations||[]).some(r=>['released','rejected'].includes(r.status)&&!wf.reservations.some(x=>x.field===r.field&&x.status==='used')))throw error('未获资源需重新确认',409);
   if(wf.status!=='已批准')throw error('方案尚未批准',409);
   wf.status='已执行';wf.executionEvidence=clean(b.evidence,500);wf.executedBy=actor.id;next.event='执行';next.receipts=[];
  }else{
   if(wf.status!=='已执行')throw error('方案尚未执行',409);
   if(wf.approvedBy===actor.id)throw error('核验人不能与审批人相同',403);
   wf.verificationEvidence=clean(b.evidence,500);wf.verifiedBy=actor.id;wf.status='已核验';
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
  next.workflow=wf;
  if(action==='receipt')prepare(next,old.commitments);
  return append(next);
 };
 run.channel=channel;
 run.ledger=ledger;
 return run;
};
