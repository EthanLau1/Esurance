'use strict';
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {error}=require('./store.cjs');
// Instantiate only inside the resource-owning department; callers authenticate before invoking it.
function resources(dir,{database}={}){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const db=database||new DatabaseSync(path.join(dir,'resources.sqlite'));
 db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS resource (id TEXT PRIMARY KEY, unit TEXT NOT NULL, capacity INTEGER NOT NULL CHECK(capacity>=0));
 CREATE TABLE IF NOT EXISTS reservation (id TEXT PRIMARY KEY, resource TEXT NOT NULL, amount INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL, request TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS resource_audit (id INTEGER PRIMARY KEY, reservation TEXT NOT NULL, action TEXT NOT NULL, actor TEXT NOT NULL, evidence TEXT NOT NULL, at TEXT NOT NULL);`);
 if(!db.prepare('PRAGMA table_info(resource)').all().some(c=>c.name==='kind'))db.exec("ALTER TABLE resource ADD COLUMN kind TEXT NOT NULL DEFAULT 'unclassified'");
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}};
 function register({id,unit,capacity,kind}){
  if(typeof id!=='string'||!id.trim()||typeof unit!=='string'||!unit.trim()||!Number.isSafeInteger(capacity)||capacity<0||!['reusable','consumable'].includes(kind))throw error('资源参数无效');
  return tx(()=>{const old=db.prepare('SELECT * FROM resource WHERE id=?').get(id);
   if(old){if(old.unit!==unit||old.capacity!==capacity||old.kind!==kind)throw error('已有资源不可直接修改，请先完成对账',409);return old}
   db.prepare('INSERT INTO resource(id,unit,capacity,kind) VALUES(?,?,?,?)').run(id,unit,capacity,kind);return {id,unit,capacity,kind}});
 }
 function reserveWithin({id,resource,unit,amount,start,end,expires}){
  const now=Date.now(),from=Date.parse(start),until=Date.parse(end),expiry=Date.parse(expires);
  if(typeof id!=='string'||!id.trim()||typeof resource!=='string'||typeof unit!=='string'||!Number.isSafeInteger(amount)||amount<=0||![from,until,expiry].every(Number.isFinite)||from>=until||expiry<=now||expiry>until)throw error('预留参数无效');
  const request=JSON.stringify({resource,unit,amount,start:from,end:until,expires:expiry});
   const existing=db.prepare('SELECT * FROM reservation WHERE id=?').get(id);
   if(existing){if(existing.request!==request)throw error('重复编号内容不一致',409);return existing}
   const item=db.prepare('SELECT * FROM resource WHERE id=?').get(resource);
   if(!item||item.unit!==unit||!['reusable','consumable'].includes(item.kind))throw error('资源不存在、类型待核对或单位不符',409);
   const rows=item.kind==='consumable'?db.prepare("SELECT * FROM reservation WHERE resource=? AND (state='used' OR (state='reserved' AND expires>?))").all(resource,now):db.prepare("SELECT * FROM reservation WHERE resource=? AND (state='used' OR (state='reserved' AND expires>? AND start<? AND end>?))").all(resource,now,until,from);
   for(const t of [from,...rows.map(r=>r.start).filter(t=>t>from)])if(amount+rows.reduce((n,r)=>n+(item.kind==='consumable'||r.state==='used'||(r.start<=t&&t<r.end)?r.amount:0),0)>item.capacity)throw error('资源不足',409);
   db.prepare('INSERT INTO reservation VALUES(?,?,?,?,?,?,?,?)').run(id,resource,amount,from,until,expiry,'reserved',request);
   return db.prepare('SELECT * FROM reservation WHERE id=?').get(id);
 }
 function reserve(request){return tx(()=>reserveWithin(request));}
 function get(id){return db.prepare('SELECT * FROM reservation WHERE id=?').get(id)||null}
 function transitionWithin(id,state){
  if(!['used','released'].includes(state))throw error('状态无效');
  const r=db.prepare('SELECT * FROM reservation WHERE id=?').get(id);if(!r)throw error('承诺不存在',404);
   if(r.state===state)return r;
   if(r.state!=='reserved'||(state==='used'&&r.expires<=Date.now()))throw error('承诺状态无效或已过期',409);
   db.prepare('UPDATE reservation SET state=? WHERE id=?').run(state,id);return {...r,state};
 }
 function transition(id,state){return tx(()=>transitionWithin(id,state));}
 function finishUsed(id,actor,evidence,operation='returned'){
  if(typeof actor!=='string'||!actor||typeof evidence!=='string'||!evidence.trim()||evidence.length>500)throw error('请填写归还依据');
  return tx(()=>{const r=get(id);if(!r)throw error('承诺不存在',404);
   if(r.state!=='used')throw error('该资源不处于占用状态',409);
   const item=db.prepare('SELECT * FROM resource WHERE id=?').get(r.resource);
   if(!item||!((operation==='returned'&&item.kind==='reusable')||(operation==='consumed'&&item.kind==='consumable')))throw error('资源类型与处理方式不符',409);
   if(operation==='consumed')db.prepare('UPDATE resource SET capacity=capacity-? WHERE id=?').run(r.amount,r.resource);
   db.prepare('UPDATE reservation SET state=? WHERE id=?').run(operation,id);
   db.prepare('INSERT INTO resource_audit(reservation,action,actor,evidence,at) VALUES(?,?,?,?,?)').run(id,operation,actor,evidence.trim(),new Date().toISOString());
   return {...r,state:operation};
  });
 }
 function active(){return db.prepare("SELECT reservation.id,resource,amount,state,start,end,expires,kind FROM reservation JOIN resource ON resource.id=reservation.resource WHERE state IN ('reserved','used') ORDER BY start").all()}
 return {register,reserve,reserveWithin,get,transition,transitionWithin,finishUsed,active,close:()=>{if(!database)db.close()}};
}
module.exports={resources};
