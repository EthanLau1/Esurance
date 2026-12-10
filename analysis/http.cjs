'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {fork} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {open,iso} = require('./db.cjs');
const {register,MAX_FILE} = require('./source.cjs');
const {invalid,utcDay} = require('./data.cjs');
const {putPolicy,policies} = require('./alerts.cjs');

function expose(row) {
  const progress=JSON.parse(row.progress||'null');
  if (progress) delete progress.samples;
  return {jobId:row.id,datasetId:row.dataset,kind:row.kind,status:row.status,createdAt:row.created,
    updatedAt:row.updated,progress,result:JSON.parse(row.result||'null'),error:JSON.parse(row.error||'null'),retryable:!!row.retryable};
}

function workspace(root) {
  const store=open(root);
  const inbox=path.resolve(process.env.ESURANCE_IMPORT_DIR||path.join(root,'inbox'));
  fs.mkdirSync(inbox,{recursive:true,mode:0o700});
  let child=null,stopping=false,restart=null,runner=null;
  function start() {
    if (child||stopping) return;
    runner=randomUUID();
    const id=runner;
    child=fork(path.join(__dirname,'worker.cjs'),[root,id],{
      env:{...process.env,ESURANCE_IMPORT_DIR:inbox},stdio:['ignore','inherit','inherit','ipc']
    });
    child.on('error',err=>console.warn('Esurance 分析进程',err.code||'WORKER_ERROR'));
    child.once('exit',()=>{
      child=null;
      if (!stopping) {
        try { store.requeue(id); } catch (err) { console.warn('Esurance 等待恢复任务',err.code||'REQUEUE_WAIT'); }
        restart=setTimeout(start,700);
        restart.unref();
      }
    });
  }
  function stop() {
    stopping=true;
    clearTimeout(restart);
    if (child) child.kill('SIGTERM');
  }
  async function route(request,response,url,who,readBody,json) {
    const pathname=decodeURIComponent(url.pathname);
    const method=request.method;
    const prefix='/api/v1/';
    if (!pathname.startsWith(prefix)) return false;
    const name=pathname.slice(prefix.length);
    const space=who.space;
    const reply=(status,value)=>{json(response,status,value);return true;};
    const accepted=row=>{
      response.setHeader('Location',prefix+'jobs/'+row.id);
      response.setHeader('Retry-After','1');
      return reply(202,expose(row));
    };
    if (['POST','PUT'].includes(method)&&!who.write) throw invalid('当前身份只读',403,'READ_ONLY');
    if (method==='POST' && name==='sources') {
      if (!/^text\/csv(?:;|$)/i.test(request.headers['content-type']||'')) throw invalid('请提交 UTF-8 CSV',415);
      if (Number(request.headers['content-length'])>MAX_FILE) throw invalid('单个 CSV 文件最多 512 MiB',413,'FILE_TOO_LARGE');
      const value=await register(store,space,request,{name:url.searchParams.get('name'),url:url.searchParams.get('source')||'',
        expected:request.headers['x-source-sha256']||''});
      return reply(201,{sourceRef:value.id,sha256:value.id,name:value.name,bytes:value.bytes,receivedAt:value.received});
    }
    if (['POST','PUT'].includes(method)&&!/^application\/json(?:;|$)/i.test(request.headers['content-type']||'')) {
      throw invalid('需要 application/json',415);
    }
    const key=request.headers['idempotency-key'];
    if (method==='GET'&&name==='datasets') {
      const out=store.db.prepare(`SELECT d.id,d.name,d.created,f.dataset AS feed,s.id AS snapshotId,s.accepted,
        (SELECT r.id FROM reports r JOIN snapshots rs ON rs.id=r.snapshot WHERE r.dataset=d.id
         ORDER BY rs.seq DESC,r.created DESC,r.rowid DESC LIMIT 1) AS reportId,
        (SELECT m.version FROM mappings m WHERE m.dataset=d.id AND m.schema=s.schema ORDER BY m.version DESC LIMIT 1) AS mappingVersion
        FROM datasets d LEFT JOIN feeds f ON f.dataset=d.id LEFT JOIN snapshots s ON s.seq=
         (SELECT MAX(q.seq) FROM snapshots q WHERE q.dataset=d.id)
        WHERE d.space=? ORDER BY d.created DESC LIMIT 100`).all(space);
      return reply(200,{datasets:out});
    }
    if (method==='POST'&&name==='import-jobs') {
      const raw=await readBody(request);
      if (!raw||typeof raw!=='object'||Array.isArray(raw)) throw invalid('导入参数无效');
      const payload={datasetId:raw.datasetId||null,name:raw.name||'',sourceRef:raw.sourceRef};
      if (typeof payload.sourceRef!=='string' || raw.sha256!==payload.sourceRef) throw invalid('请提交已验证的文件指纹');
      return accepted(store.keyRequest(space,name,key,payload,()=>store.enqueueImport(space,payload)));
    }
    if (method==='POST'&&name==='analysis-jobs') {
      const raw=await readBody(request);
      if (!raw||typeof raw!=='object'||Array.isArray(raw)) throw invalid('分析参数无效');
      const {datasetId,snapshotId,mappingVersion,holdoutFrom=null}=raw;
      if (!Number.isInteger(mappingVersion)||mappingVersion<1) throw invalid('请先确认字段映射',409,'MAPPING_REQUIRED');
      if (holdoutFrom!==null&&!Number.isFinite(utcDay(holdoutFrom))) throw invalid('留出集起始日格式无效');
      return accepted(store.keyRequest(space,name,key,{datasetId,snapshotId,mappingVersion,holdoutFrom},()=>{
        const dataset=store.requireDataset(space,datasetId);
        const snap=store.requireSnapshot(snapshotId,dataset.id);
        return store.enqueueAnalysis(space,dataset.id,snap,{mappingVersion,holdoutFrom});
      }));
    }
    const mapping=name.match(/^datasets\/([a-f0-9-]+)\/mapping$/);
    if (mapping && ['GET','PUT'].includes(method)) {
      const dataset=store.requireDataset(space,mapping[1]);
      const raw=method==='PUT'?await readBody(request):null;
      const snapshot=store.requireSnapshot(raw?.snapshotId||url.searchParams.get('snapshotId'),dataset.id);
      if (method==='GET') {
        const schemas=store.db.prepare(`SELECT max(seq) AS seq FROM snapshots WHERE dataset=? AND seq<=? GROUP BY schema`).all(dataset.id,snapshot.seq);
        const tables=schemas.map(row=>store.mappingView(dataset.id,store.db.prepare('SELECT * FROM snapshots WHERE seq=?').get(row.seq)));
        return reply(200,{...store.mappingView(dataset.id,snapshot),tables});
      }
      return reply(200,store.saveMapping(dataset.id,snapshot,raw||{}));
    }
    const feed=name.match(/^datasets\/([a-f0-9-]+)\/feed$/);
    if (feed && ['GET','PUT'].includes(method)) {
      const dataset=store.requireDataset(space,feed[1]);
      const dir=path.join(inbox,space,dataset.id);
      if (method==='PUT') {
        const requested=await readBody(request);
        if (requested?.enabled===true) {
          fs.mkdirSync(dir,{recursive:true,mode:0o700});
          store.db.prepare('INSERT OR IGNORE INTO feeds(dataset,space,created) VALUES(?,?,?)').run(dataset.id,space,iso());
        } else if (requested?.enabled===false) store.db.prepare('DELETE FROM feeds WHERE dataset=?').run(dataset.id);
        else throw invalid('请指定是否持续读取增量');
      }
      return reply(200,{enabled:!!store.db.prepare('SELECT dataset FROM feeds WHERE dataset=?').get(dataset.id),directory:dir});
    }
    const job=name.match(/^jobs\/([a-f0-9-]+)(\/retry)?$/);
    if (job && ((method==='GET'&&!job[2])||(method==='POST'&&!!job[2]))) {
      const row=store.job(space,job[1]);
      if (!row) throw invalid('任务不存在',404,'JOB_NOT_FOUND');
      if (!job[2]) return reply(200,expose(row));
      await readBody(request);
      return accepted(store.keyRequest(space,name,key,{jobId:row.id},()=>{
        const current=store.job(space,row.id);
        if (current.status!=='failed'||!current.retryable) throw invalid('当前任务不可重试',409,'NOT_RETRYABLE');
        store.db.prepare("UPDATE jobs SET status='queued',error=NULL,updated=? WHERE id=?").run(iso(),row.id);
        return row.id;
      }));
    }
    const report=name.match(/^reports\/([a-f0-9-]+)$/);
    if (report && method==='GET') {
      const row=store.report(report[1],space);
      if (!row) throw invalid('报告不存在',404,'REPORT_NOT_FOUND');
      const doc=JSON.parse(row.body);
      const page=Number(url.searchParams.get('page')||1);
      if (!Number.isSafeInteger(page)||page<1||page>10000) throw invalid('报告页码无效');
      const {metrics,patterns,...summary}=doc, segment=patterns.slice((page-1)*30,page*30);
      const selected=url.searchParams.get('metric');
      const chart=metrics.find(m=>m.id===selected)||metrics[0];
      return reply(200,{...summary,reportVersion:row.version,patternCount:patterns.length,page,
        patterns:segment.map(({validation,...p})=>p),chart,
        metrics:metrics.map(({points,...metric})=>metric)});
    }
    if (method==='GET'&&name==='evidence') {
      const dataset=store.requireDataset(space,url.searchParams.get('datasetId'));
      const snapshot=store.requireSnapshot(url.searchParams.get('snapshotId'),dataset.id);
      const n=Number(url.searchParams.get('record'));
      if (!Number.isSafeInteger(n)||n<1) throw invalid('原始记录编号无效');
      const row=store.db.prepare('SELECT * FROM raw_rows WHERE snapshot=? AND n=?').get(snapshot.id,n);
      if (!row) throw invalid('原始记录不存在',404);
      const source=store.source(space,snapshot.source);
      return reply(200,{header:JSON.parse(snapshot.header),values:JSON.parse(row.cells),record:n,digest:row.digest,
        source:{name:source.name,url:source.url,sha256:source.id,receivedAt:source.received}});
    }
    const policy=name.match(/^alert-policies\/([a-zA-Z0-9_-]{1,64})$/);
    if (method==='PUT'&&policy) {
      if (who.roles!==null&&!who.roles.includes('alert_admin')) throw invalid('当前身份无权确认预警策略',403);
      const body=await readBody(request);
      if (!body||typeof body!=='object'||Array.isArray(body)) throw invalid('预警策略无效');
      return reply(200,putPolicy(store,space,policy[1],body));
    }
    if (method==='GET'&&name==='alerts') {
      const datasetId=url.searchParams.get('datasetId');
      if (datasetId) store.requireDataset(space,datasetId);
      const roles=who.roles;
      const filteredRoles=roles===null||roles.includes('alert_admin')?null:JSON.stringify(roles);
      const rows=store.db.prepare(`SELECT body FROM alerts WHERE space=? AND (? IS NULL OR dataset=?)
        AND (? IS NULL OR recipient IN (SELECT value FROM json_each(?)))
        ORDER BY updated DESC,rowid DESC LIMIT 100`).all(space,datasetId,datasetId,filteredRoles,filteredRoles);
      const rules=datasetId&&(roles===null||roles.includes('alert_admin'))?
        policies(store,space,datasetId).map(p=>({id:p.id,policyVersion:p.version,...JSON.parse(p.body)})):[];
      return reply(200,{alerts:rows.map(r=>JSON.parse(r.body)),policies:rules});
    }
    throw invalid('分析接口不存在',404,'API_NOT_FOUND');
  }
  return {route,start,stop};
}
module.exports={workspace};
