'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite'),{error}=require('./store.cjs'),{authorize}=require('./policy.cjs');
function exchange(dir,{department,privateKey,peers,rules,database,applyEvent,onAcknowledged}){
 if(!/^[a-z0-9_-]{1,48}$/.test(department)||!privateKey||!peers||!Array.isArray(rules))throw Error('部门通信配置无效');
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const db=database||new DatabaseSync(path.join(dir,'exchange.sqlite'));
 db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY, task TEXT NOT NULL, recipient TEXT NOT NULL, sequence INTEGER NOT NULL, body TEXT NOT NULL, signature TEXT NOT NULL, state TEXT NOT NULL, UNIQUE(task,recipient,sequence));
 CREATE TABLE IF NOT EXISTS inbox(sender TEXT NOT NULL,id TEXT NOT NULL,task TEXT NOT NULL,sequence INTEGER NOT NULL,body TEXT NOT NULL,signature TEXT NOT NULL, PRIMARY KEY(sender,id), UNIQUE(sender,task,sequence));`);
 if(!db.prepare('PRAGMA table_info(inbox)').all().some(c=>c.name==='result'))db.exec("ALTER TABLE inbox ADD COLUMN result TEXT NOT NULL DEFAULT '{\"accepted\":true}'");
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}};
 function enqueue(input,now=Date.now()){
  const {id,to,task,purpose,type,payload,expires,planVersion}=input;
  if(![id,to,task,purpose,type].every(x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(x)))throw error('事件信息无效');
  const old=db.prepare('SELECT * FROM outbox WHERE id=?').get(id);
  const previous=db.prepare('SELECT MAX(sequence) AS n FROM outbox WHERE task=? AND recipient=?').get(task,to).n||0;
  const sequence=input.sequence??(old?old.sequence:previous+1);
  if(![id,to,task,purpose,type].every(x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(x))||!Number.isSafeInteger(sequence)||sequence<1||!Number.isSafeInteger(planVersion)||planVersion<1||!Number.isFinite(Date.parse(expires))||Date.parse(expires)<=now||!peers[to])throw error('事件信息无效');
  const event={id,from:department,to,task,sequence,purpose,type,planVersion,expires,payload};authorize(rules,event,now);
  const body=JSON.stringify(event),signature=crypto.sign(null,Buffer.from(body),privateKey).toString('base64');
   if(old){if(old.body!==body)throw error('事件编号与内容冲突',409);return {body:old.body,signature:old.signature}}
   if(sequence!==previous+1)throw error('事件序号不连续',409);
   db.prepare("INSERT INTO outbox VALUES(?,?,?,?,?,?,'pending')").run(id,task,to,sequence,body,signature);return {body,signature};
 }
 function send(input,now=Date.now()){return tx(()=>enqueue(input,now));}
 function receive(message,now=Date.now()){
  if(typeof message?.body!=='string'||Buffer.byteLength(message.body)>16384||typeof message.signature!=='string')throw error('消息无效');
  let event;try{event=JSON.parse(message.body)}catch{throw error('消息格式无效')}
  const fields=['id','from','to','task','sequence','purpose','type','planVersion','expires','payload'];
  if(!event||Array.isArray(event)||Object.keys(event).length!==fields.length||fields.some(k=>!Object.hasOwn(event,k))||event.to!==department||
   ![event.id,event.from,event.task,event.purpose,event.type].every(x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(x))||
   !Object.hasOwn(peers,event.from)||!Number.isSafeInteger(event.sequence)||event.sequence<1||!Number.isSafeInteger(event.planVersion)||event.planVersion<1||
   !Number.isFinite(Date.parse(event.expires))||Date.parse(event.expires)<=now)throw error('消息范围或期限无效',403);
  if(!crypto.verify(null,Buffer.from(message.body),peers[event.from],Buffer.from(message.signature,'base64')))throw error('消息签名无效',403);
  authorize(rules,event,now);
  return tx(()=>{const old=db.prepare('SELECT * FROM inbox WHERE sender=? AND id=?').get(event.from,event.id);
   if(old){if(old.body!==message.body||old.signature!==message.signature)throw error('重复消息内容冲突',409);return {duplicate:true,id:event.id,result:JSON.parse(old.result)}}
   const prev=db.prepare('SELECT MAX(sequence) AS n FROM inbox WHERE sender=? AND task=?').get(event.from,event.task).n||0;
   if(event.sequence!==prev+1)throw error('事件缺少前序版本',409);
   let result={accepted:true};
   if(['receipt','reservation','reservation_action'].includes(event.type)){
    if(typeof applyEvent!=='function')throw error('回执处理尚未配置',409);
    db.exec('SAVEPOINT apply_event');
    try{applyEvent(event);db.exec('RELEASE apply_event')}
    catch(e){db.exec('ROLLBACK TO apply_event');db.exec('RELEASE apply_event');if(![404,409].includes(e.status))throw e;result={accepted:false,reason:e.message}}
   }
   db.prepare('INSERT INTO inbox(sender,id,task,sequence,body,signature,result) VALUES(?,?,?,?,?,?,?)').run(event.from,event.id,event.task,event.sequence,message.body,message.signature,JSON.stringify(result));
   return {duplicate:false,id:event.id,result};});
 }
 function pending(now=Date.now()){
  return db.prepare("SELECT body,signature FROM outbox WHERE state='pending' ORDER BY rowid").all().filter(m=>{try{const e=JSON.parse(m.body);authorize(rules,e,now);return Date.parse(e.expires)>now}catch{return false}});
 }
 function inbox(now=Date.now()){
  return db.prepare('SELECT body FROM inbox ORDER BY rowid DESC').all().map(row=>JSON.parse(row.body)).filter(event=>{
   try{authorize(rules,event,now);return Date.parse(event.expires)>now}catch{return false}
  });
 }
 function task(sender,id){
  const row=db.prepare('SELECT body FROM inbox WHERE sender=? AND id=?').get(sender,id);
  if(!row)throw error('协作任务不存在',404);
  const event=JSON.parse(row.body);authorize(rules,event);
  if(event.type!=='task'||Date.parse(event.expires)<=Date.now())throw error('协作任务已失效',409);
  return event;
 }
 function receipt(message){
  const result=receive(message),event=JSON.parse(message.body);
  const body=JSON.stringify({id:event.id,from:department,to:event.from,digest:crypto.createHash('sha256').update(message.body).digest('hex'),result:result.result});
  return {body,signature:crypto.sign(null,Buffer.from(body),privateKey).toString('base64'),duplicate:result.duplicate};
 }
 function acknowledge(reply){
  if(typeof reply?.body!=='string'||typeof reply?.signature!=='string')throw error('回执无效',400);
  let ack;try{ack=JSON.parse(reply.body)}catch{throw error('回执无效')}
  if(!ack||ack.to!==department||typeof ack.from!=='string'||!Object.hasOwn(peers,ack.from)||typeof ack.id!=='string'||typeof ack.result?.accepted!=='boolean'||(ack.result.reason!==undefined&&(typeof ack.result.reason!=='string'||ack.result.reason.length>500))||!crypto.verify(null,Buffer.from(reply.body),peers[ack.from],Buffer.from(reply.signature,'base64')))throw error('回执签名无效',403);
  return tx(()=>{const entry=db.prepare('SELECT body,recipient,state FROM outbox WHERE id=?').get(ack.id);
   if(!entry||entry.recipient!==ack.from||ack.digest!==crypto.createHash('sha256').update(entry.body).digest('hex'))throw error('回执与消息不匹配',409);
   if(entry.state==='delivered')return false;
   const event=JSON.parse(entry.body);
   if(['reservation','reservation_action'].includes(event.type)){
    if(typeof onAcknowledged!=='function')throw error('资源确认处理尚未配置',409);
    onAcknowledged(event,ack.result);
   }
   db.prepare("UPDATE outbox SET state='delivered' WHERE id=?").run(ack.id);return true;});
 }
 return {send,enqueue,receive,receipt,pending,inbox,task,acknowledge,close:()=>{if(!database)db.close()}};
}
module.exports={exchange};
