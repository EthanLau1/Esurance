'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {setTimeout:sleep} = require('node:timers/promises');
const {open,iso} = require('./db.cjs');
const {csv,hash,columnId,invalid} = require('./data.cjs');
const {filename,register,verify} = require('./source.cjs');
const {analyze} = require('./patterns.cjs');
const {evaluateDataset,policies} = require('./alerts.cjs');

const CHUNK=5000;
const root=process.argv[2],runner=process.argv[3];
const store=open(root);
let stopped=false;
for (const event of ['SIGTERM','SIGINT','disconnect']) process.on(event,()=>{stopped=true;});

function snapshotResult(s, dataset, source, currentMapping) {
  return {datasetId:dataset,snapshotId:s.id,sourceVersion:source,
    acceptedRows:s.accepted,rejectedRows:s.rejected,duplicateRows:s.duplicates,
    mappingStatus:currentMapping?'confirmed':'needs_mapping'};
}

async function ingest(job,body) {
  const file=filename(root,job.space,body.source);
  const existing=store.db.prepare('SELECT * FROM snapshots WHERE dataset=? AND source=?').get(job.dataset,body.source);
  if (existing) {
    store.finish(job.id,runner,snapshotResult(existing,job.dataset,body.source,store.mapping(job.dataset,existing.schema)));
    return;
  }
  await verify(file,body.source);
  const resume=JSON.parse(job.progress||'null')||{};
  let accepted=resume.acceptedRows||0,rejected=resume.rejectedRows||0,duplicates=resume.duplicateRows||0;
  const samples=resume.samples||[];
  const insert=store.db.prepare('INSERT OR IGNORE INTO raw_rows VALUES(?,?,?,?)');
  let header, n=0, chunk=[], bad=0;
  function save() {
    store.transaction(() => {
      store.own(job.id,runner);
      for (const row of chunk) {
        if (insert.run(job.id,row.n,row.digest,row.json).changes) accepted++;
        else duplicates++;
      }
      rejected+=bad;
      store.progress(job.id,runner,{stage:'ingest',processedRows:n,acceptedRows:accepted,rejectedRows:rejected,duplicateRows:duplicates,samples});
    });
    chunk=[];
    bad=0;
  }
  for await (const row of csv(file)) {
    if (stopped) return;
    if (!header) {
      header=row.map(value=>value.trim());
      if (header.some(h=>!h||h.length>150)||new Set(header).size!==header.length) throw invalid('CSV 表头为空、过长或有重名');
      continue;
    }
    n++;
    if (n<=(resume.processedRows||0)) continue;
    if (row.length!==header.length) bad++;
    else {
      if (samples.length<60) samples.push(row.map(v=>v.slice(0,250)));
      const json=JSON.stringify(row);
      chunk.push({n,json,digest:hash(json)});
    }
    if (chunk.length+bad>=CHUNK) save();
  }
  if (!header) throw invalid('CSV 缺少表头');
  if (chunk.length||bad) save();
  const schema=columnId(header);
  store.transaction(() => {
    store.own(job.id,runner);
    store.db.prepare(`INSERT INTO snapshots(id,dataset,source,schema,header,samples,created,accepted,rejected,duplicates)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(job.id,job.dataset,body.source,schema,JSON.stringify(header),JSON.stringify(samples),iso(),accepted,rejected,duplicates);
    const s=store.requireSnapshot(job.id,job.dataset);
    const mapped=store.mapping(job.dataset,schema);
    const result=snapshotResult(s,job.dataset,body.source,mapped);
    if (mapped && (body.automatic || policies(store,job.space,job.dataset).length)) {
      try { result.analysisJobId=store.enqueueAnalysis(job.space,job.dataset,s); }
      catch (err) { if (err.code==='MAPPING_REQUIRED') result.mappingStatus='needs_mapping';else throw err; }
    }
    store.finish(job.id,runner,result);
  });
}

function discover(job,body) {
  const snap=store.requireSnapshot(body.snapshot,job.dataset);
  const result=analyze(store,job,snap,body.mappings,body.holdoutFrom,runner);
  const report={...result,reportId:job.id,datasetId:job.dataset,snapshotId:snap.id,
    datasetName:store.requireDataset(job.space,job.dataset).name,mappingVersions:body.mappings.map(({schema,version})=>({schema,version})),
    judgedAt:snap.created};
  const version=hash(report);
  store.transaction(() => {
    store.own(job.id,runner);
    store.db.prepare('INSERT INTO reports VALUES(?,?,?,?,?,?)').run(job.id,job.dataset,snap.id,iso(),version,JSON.stringify(report));
    evaluateDataset(store,job.space,job.dataset,Date.now());
    store.progress(job.id,runner,{stage:'scan',processedRows:report.metrics.length,totalRows:report.metrics.length});
    store.finish(job.id,runner,{reportId:job.id,datasetId:job.dataset,reportVersion:version,
      status:report.status,metrics:report.metrics.length,patterns:report.patterns.length});
  });
}

async function feedTick(now) {
  const feedRoot=process.env.ESURANCE_IMPORT_DIR;
  if (!feedRoot) return;
  const base=fs.realpathSync(feedRoot);
  for (const feed of store.db.prepare('SELECT * FROM feeds ORDER BY checked ASC LIMIT 64').all()) {
    const dir=path.join(base,feed.space,feed.dataset);
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    if (fs.realpathSync(dir)!==dir) continue;
    const pending=fs.readdirSync(dir,{withFileTypes:true})
      .filter(x=>x.isFile() && /\.csv$/i.test(x.name)).sort((a,b)=>a.name.localeCompare(b.name));
    let handled=0;
    for (const item of pending) {
      if (stopped||handled>=8) break;
      const file=path.join(dir,item.name);
      const st=fs.lstatSync(file);
      if (!st.isFile()) continue;
      const stamp=[st.size,st.mtimeMs,st.ino].join(':');
      if (store.db.prepare('SELECT stamp FROM feed_files WHERE dataset=? AND name=?').get(feed.dataset,item.name)?.stamp===stamp) continue;
      handled++;
      try {
        const src=await register(store,feed.space,fs.createReadStream(file,{flags:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW}),{name:item.name});
        const current=fs.lstatSync(file);
        if (!current.isFile()||[current.size,current.mtimeMs,current.ino].join(':')!==stamp) continue;
        store.transaction(() => {
          store.enqueueImport(feed.space,{datasetId:feed.dataset,sourceRef:src.id,automatic:true});
          store.db.prepare('INSERT OR REPLACE INTO feed_files VALUES(?,?,?)').run(feed.dataset,item.name,stamp);
        });
      } catch(err) {
        console.warn('Esurance 增量文件待重试',err.code||'INCREMENTAL_FAILED');
      }
    }
    store.db.prepare('UPDATE feeds SET checked=? WHERE dataset=?').run(now,feed.dataset);
  }
}
function alertsTick(now) {
  const rows=store.db.prepare('SELECT DISTINCT space,dataset FROM policies').all();
  for (const {space,dataset} of rows) store.transaction(()=>evaluateDataset(store,space,dataset,now));
}

async function run() {
  let nextFeed=0,nextAlerts=0;
  while (!stopped) {
    try {
      const now=Date.now();
      if (now>=nextFeed) {
        nextFeed=now+3000;
        try { await feedTick(now); } catch (err) { console.warn('Esurance 增量目录暂不可用',err.code||'FEED_UNAVAILABLE'); }
      }
      if (now>=nextAlerts) {
        nextAlerts=now+5000;
        alertsTick(now);
      }
      const job=store.take(runner);
      if (!job) { await sleep(300); continue; }
      try {
        const body=JSON.parse(job.payload);
        if (job.kind==='import') await ingest(job,body);
        else if (job.kind==='analysis') discover(job,body);
        else throw invalid('无法识别的任务');
      } catch (error) {
        store.fail(job.id,runner,error);
        console.warn('Esurance 后台任务',job.id,error.code||'JOB_FAILED',error.status?'':error.stack);
      }
    } catch (error) {
      console.warn('Esurance 后台进程重试',error.code||'WORKER_ERROR');
      await sleep(1000);
    }
  }
  store.requeue(runner);
  store.db.close();
  if (process.connected) process.disconnect();
}
run().catch(error=>{console.error(error);process.exitCode=1;});
