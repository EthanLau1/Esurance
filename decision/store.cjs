'use strict';
const fs=require('node:fs'), path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const error=(message,status=400)=>Object.assign(new Error(message),{status});
function connect(dir,build){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const db=new DatabaseSync(path.join(dir,'records.sqlite'));
 db.exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY, id TEXT, rev INTEGER, body TEXT, UNIQUE(id,rev));
 CREATE TRIGGER IF NOT EXISTS no_rewrite BEFORE UPDATE ON log BEGIN SELECT RAISE(ABORT,'append only'); END;
 CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON log BEGIN SELECT RAISE(ABORT,'append only'); END;`);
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
  if(!r.commitments?.length||r.outcome)return;
  const seen=new Set([r.id]),active=[];
  for(const row of list()){
   if(seen.has(row.id))continue;
   seen.add(row.id);
   if(!row.outcome)active.push(...(row.commitments||[]));
  }
  for(const item of r.commitments){
   const same=active.filter(a=>a.resource===item.resource&&a.from<item.until&&a.until>item.from);
   if(same.some(a=>a.capacity!==item.capacity||a.unit!==item.unit||a.field!==item.field))throw error('同一资源的容量、类型或单位冲突',409);
   const points=[item.from,...same.map(a=>a.from).filter(t=>t>item.from)];
   if(points.some(t=>same.reduce((n,a)=>n+(a.from<=t&&t<a.until?a.amount:0),item.amount)>item.capacity))
    throw error('该时段资源已被其他决定占用，请核对可用余额',409);
  }
 }
 function append(r){
  db.exec('BEGIN IMMEDIATE');
  try{
  checkCommitments(r);
  r.at=new Date().toISOString();r.build=build;r.hash=digest(r);
  db.prepare('INSERT INTO log(id,rev,body) VALUES(?,?,?)').run(r.id,r.rev,JSON.stringify(r));
  db.exec('COMMIT');
  }
  catch(e){db.exec('ROLLBACK');if(e.message.includes('UNIQUE'))throw error('版本已变化，请刷新记录',409);throw e}
  return r;
 }
 return {append,latest,list,close:()=>db.close()};
}
module.exports={connect,error};
