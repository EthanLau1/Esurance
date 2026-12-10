'use strict';
const fs=require('node:fs'), path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const error=(message,status=400)=>Object.assign(new Error(message),{status});
function connect(dir,build,channelConfig=null){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const db=new DatabaseSync(path.join(dir,'records.sqlite'));
 db.exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY, id TEXT, rev INTEGER, body TEXT, UNIQUE(id,rev));
 CREATE TRIGGER IF NOT EXISTS no_rewrite BEFORE UPDATE ON log BEGIN SELECT RAISE(ABORT,'append only'); END;
 CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON log BEGIN SELECT RAISE(ABORT,'append only'); END;`);
 const ledger=channelConfig?require('./resources.cjs').resources(dir,{database:db}):null;
 const channel=channelConfig?require('./exchange.cjs').exchange(dir,{...channelConfig,database:db,applyEvent,onAcknowledged}):null;
 function list(id){
  const rows=id?db.prepare('SELECT body FROM log WHERE id=? ORDER BY rev').all(id):
   db.prepare('SELECT body FROM log ORDER BY seq').all();
  const heads=new Map();
  return rows.map(({body})=>{
   const r=JSON.parse(body),{hash,...payload}=r,prev=heads.get(r.id);
   if(hash!==digest(payload)||r.previous!==prev?.hash||r.rev!==(prev?.rev||0)+1)throw error('版本链核对失败，已停止读取',409);
   heads.set(r.id,r);return r;
  }).reverse();
 }
 function latest(id){
  const r=list(id)[0];if(!r)throw error('记录不存在',404);return r;
 }
 // A simulation never reserves anything. Serialize checks and inserts across local processes.
 function checkCommitments(r){
  if(!r.commitments?.length)return;
  const seen=new Set([r.id]),active=[];
  for(const row of list()){
   if(seen.has(row.id))continue;
   seen.add(row.id);
   active.push(...(row.commitments||[]));
  }
  for(const item of r.commitments){
   const same=active.filter(a=>a.resource===item.resource&&a.from<item.until&&a.until>item.from);
   if(same.some(a=>a.capacity!==item.capacity||a.unit!==item.unit||a.field!==item.field))throw error('同一资源的容量、类型或单位冲突',409);
   const points=[item.from,...same.map(a=>a.from).filter(t=>t>item.from)];
   if(points.some(t=>same.reduce((n,a)=>n+(a.from<=t&&t<a.until?a.amount:0),item.amount)>item.capacity))
    throw error('该时段资源已被其他决定占用，请核对可用余额',409);
  }
 }
 function appendWithin(r,outgoing=[]){
  checkCommitments(r);
  r.at=new Date().toISOString();r.build=build;r.hash=digest(r);
  db.prepare('INSERT INTO log(id,rev,body) VALUES(?,?,?)').run(r.id,r.rev,JSON.stringify(r));
  if(outgoing.length&&!channel)throw error('跨部门通信尚未配置',409);
  for(const event of outgoing)channel.enqueue(event);
  return r;
 }
 function applyEvent(event){
  if(event.type==='reservation'){
   const p=event.payload;
   if(Date.parse(p.expires)>Date.parse(event.expires))throw error('预留期限超过协作期限',409);
   ledger.reserveWithin({id:event.from+':'+event.id,resource:p.resource,unit:p.unit,amount:p.amount,start:p.start,end:p.end,expires:p.expires});
   return;
  }
  if(event.type==='reservation_action'){
   const p=event.payload,original=db.prepare('SELECT body FROM inbox WHERE sender=? AND id=?').get(event.from,p.reservationId);
   if(!original)throw error('原资源申请不存在',404);
   const request=JSON.parse(original.body);
   if(request.type!=='reservation'||request.task!==event.task||!['used','released'].includes(p.operation))throw error('资源操作与原申请不匹配',409);
   ledger.transitionWithin(event.from+':'+p.reservationId,p.operation);return;
  }
  const old=latest(event.task),wf=old.workflow;
  if(!wf||old.outcome||wf.status!=='待确认'||wf.planVersion!==event.planVersion||!wf.required.includes(event.payload.role))throw error('回执对应方案已变化',409);
  const sent=list(event.task).some(r=>r.dispatch?.to===event.from&&r.workflow?.planVersion===event.planVersion);
  if(!sent)throw error('未找到发往该部门的有效任务',409);
  const note=event.payload.note;
  if(typeof note!=='string'||!note.trim()||note.length>500)throw error('回执说明无效');
  const {hash,...prior}=old,next={...prior,rev:old.rev+1,previous:hash};delete next.dispatch;
  const receipt={role:event.payload.role,status:event.payload.status,note:note.trim(),at:new Date().toISOString(),department:event.from};
  next.workflow=structuredClone(wf);next.workflow.confirmations[receipt.role]={...receipt,planVersion:wf.planVersion};
  next.event='回执';next.receipts=[receipt];appendWithin(next);
 }
 function onAcknowledged(event,result){
  const old=latest(event.task),wf=old.workflow;
  const reservationId=event.type==='reservation'?event.id:event.payload.reservationId;
  const entry=wf?.reservations?.find(r=>r.requestId===reservationId&&r.to===event.to);
  if(!entry)throw error('资源确认已失效，需人工对账',409);
  if(event.type==='reservation'&&result.accepted&&['stale','release_pending','released'].includes(entry.status))return;
  if(event.type==='reservation'&&result.accepted&&(entry.status!=='pending'||wf.status!=='待确认'||wf.planVersion!==event.planVersion||Date.parse(entry.expires)<=Date.now()))throw error('资源确认已失效，需人工对账',409);
  if(event.type==='reservation_action'&&entry.status!==(event.payload.operation==='used'?'use_pending':'release_pending'))throw error('资源操作状态不符',409);
  const {hash,...prior}=old,next={...prior,rev:old.rev+1,previous:hash};delete next.dispatch;
  next.workflow=structuredClone(wf);
  const item=next.workflow.reservations.find(r=>r.requestId===reservationId);
  if(!result.accepted){
   if(event.type==='reservation'&&item.status==='release_pending')item.reservationRejected=true;
   else if(event.type==='reservation_action'&&event.payload.operation==='released'&&item.reservationRejected)item.status='released';
   else item.status='rejected';
   item.reason=result.reason||'权属方未接受申请';
  }else item.status=event.type==='reservation'?'confirmed':event.payload.operation;
  item.confirmedAt=new Date().toISOString();
  next.event='资源确认';next.receipts=[];appendWithin(next);
 }
 function append(r,outgoing=[]){
  db.exec('BEGIN IMMEDIATE');
  try{
  appendWithin(r,outgoing);
  db.exec('COMMIT');
  }
  catch(e){db.exec('ROLLBACK');if(e.message.includes('UNIQUE'))throw error('版本已变化，请刷新记录',409);throw e}
  return r;
 }
 return {append,latest,list,channel,ledger,close:()=>db.close()};
}
module.exports={connect,error};
