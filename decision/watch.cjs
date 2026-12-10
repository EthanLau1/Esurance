'use strict';
const {discover}=require('./discovery.cjs');
const {error}=require('./store.cjs');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),path=require('node:path');
// Local subscriptions with durable state. Data ingestion remains explicit.
function monitor(build,filename=':memory:'){
 if(filename!==':memory:')fs.mkdirSync(path.dirname(filename),{recursive:true,mode:0o700});
 const db=new DatabaseSync(filename);
 db.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS jobs (space TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(space,id))");
 return function update(space,body,now=Date.now()){
  const {id,revision,initial,changes,periods=[]}=body||{};
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,48}$/.test(id))throw error('监测标识无效');
  db.exec('BEGIN IMMEDIATE');
  try{
  const row=db.prepare('SELECT body FROM jobs WHERE space=? AND id=?').get(space,id),old=row?JSON.parse(row.body):null;
  if(revision!==(old?.revision||0))throw error('监测版本已变化',409);
  if(body.stop===true){db.prepare('DELETE FROM jobs WHERE space=? AND id=?').run(space,id);db.exec('COMMIT');return {stopped:true}}
  if(!old&&db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n>=32)throw error('本地监测任务已满',429);
  if(old&&initial||!old&&!initial)throw error('请首次提交完整快照，此后只追加变化');
  const input=structuredClone(old?.input||initial);
  if(!Array.isArray(periods)||!Array.isArray(input?.periods)||!Array.isArray(input.series)||!Array.isArray(changes||[]))throw error('监测格式无效');
  input.periods.push(...periods);
  for(const change of changes||[]){
   const m=input.series.find(x=>x.name===change?.name);
   if(!m||!Array.isArray(m.rows))throw error('未知的监测指标');
   m.rows.push({...change.row,ingested:new Date(now).toISOString()});
  }
  if(Buffer.byteLength(JSON.stringify(input))>524288)throw error('监测快照过大',413);
  const report=discover(input,build,now);
  const alerts=[];
  for(const r of report.results){
   const last=r.sealed?.at(-1);
   if(!last||Date.parse(last.event)<=now||last.i!==input.periods.length-1)continue;
   const threshold=r.rules.policy?.threshold;
   if(threshold===undefined||last.predictions.combined<threshold)continue;
   alerts.push({name:r.name,scope:r.scope,threshold,predicted:last.predictions.combined,event:last.event,
    generatedAt:new Date(now).toISOString(),remainingMs:last.deadline?Date.parse(last.deadline)-now:null,seal:last.seal,validated:false});
  }
  const fresh=alerts.filter(a=>!old?.alerts.some(b=>a.name===b.name&&a.event===b.event&&a.predicted===b.predicted));
  db.prepare('INSERT INTO jobs VALUES(?,?,?,?) ON CONFLICT(space,id) DO UPDATE SET revision=excluded.revision,body=excluded.body').run(space,id,revision+1,JSON.stringify({revision:revision+1,input,alerts}));
  db.exec('COMMIT');return {revision:revision+1,alerts:fresh,report};
  }catch(e){db.exec('ROLLBACK');throw e}
 };
}
module.exports={monitor};
