'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {hash, invalid, validateMapping, suggest} = require('./data.cjs');
const {PROTOCOL} = require('./patterns.cjs');

const iso = (at=Date.now()) => new Date(at).toISOString();
const active = "'queued','running'";

function open(root) {
  fs.mkdirSync(root, {recursive:true, mode:0o700});
  const db = new DatabaseSync(path.join(root,'analysis.sqlite'));
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS datasets (
      id TEXT PRIMARY KEY, space TEXT NOT NULL, name TEXT NOT NULL, created TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dataset_space ON datasets(space,created);
    CREATE TABLE IF NOT EXISTS sources (
      space TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, bytes INTEGER NOT NULL,
      received TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY(space,id)
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, space TEXT NOT NULL, dataset TEXT NOT NULL, kind TEXT NOT NULL,
      payload TEXT NOT NULL, status TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL,
      runner TEXT, lease INTEGER NOT NULL DEFAULT 0, progress TEXT,
      result TEXT, error TEXT, retryable INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS job_queue ON jobs(status,created);
    CREATE TABLE IF NOT EXISTS requests (
      space TEXT NOT NULL, route TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL, job TEXT NOT NULL,
      PRIMARY KEY(space,route,key)
    );
    CREATE TABLE IF NOT EXISTS snapshots (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, dataset TEXT NOT NULL,
      source TEXT NOT NULL, schema TEXT NOT NULL, header TEXT NOT NULL, samples TEXT NOT NULL,
      created TEXT NOT NULL, accepted INTEGER NOT NULL, rejected INTEGER NOT NULL, duplicates INTEGER NOT NULL,
      UNIQUE(dataset,source)
    );
    CREATE INDEX IF NOT EXISTS snapshot_dataset ON snapshots(dataset,seq);
    CREATE TABLE IF NOT EXISTS raw_rows (
      snapshot TEXT NOT NULL, n INTEGER NOT NULL, digest TEXT NOT NULL, cells TEXT NOT NULL,
      PRIMARY KEY(snapshot,n), UNIQUE(snapshot,digest)
    );
    CREATE TABLE IF NOT EXISTS mappings (
      dataset TEXT NOT NULL, schema TEXT NOT NULL, version INTEGER NOT NULL,
      body TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(dataset,schema,version)
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY, dataset TEXT NOT NULL, snapshot TEXT NOT NULL,
      created TEXT NOT NULL, version TEXT NOT NULL, body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS report_dataset ON reports(dataset,created);
    CREATE TABLE IF NOT EXISTS policies (
      id TEXT NOT NULL, space TEXT NOT NULL, dataset TEXT NOT NULL, version INTEGER NOT NULL,
      body TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(space,id,version)
    );
    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY, space TEXT NOT NULL, dataset TEXT NOT NULL, policy TEXT NOT NULL,
      event_key TEXT NOT NULL, recipient TEXT NOT NULL, state TEXT NOT NULL, updated TEXT NOT NULL,
      open INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE(space,policy,event_key)
    );
    CREATE INDEX IF NOT EXISTS alert_space ON alerts(space,updated);
    CREATE TABLE IF NOT EXISTS feeds (
      dataset TEXT PRIMARY KEY, space TEXT NOT NULL, created TEXT NOT NULL, checked INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS feed_files (
      dataset TEXT NOT NULL, name TEXT NOT NULL, stamp TEXT NOT NULL, PRIMARY KEY(dataset,name)
    );
  `);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  const source = (space,id) => db.prepare('SELECT * FROM sources WHERE space=? AND id=?').get(space,id);
  const dataset = (space,id) => db.prepare('SELECT * FROM datasets WHERE space=? AND id=?').get(space,id);
  const snapshot = (id,datasetId) => db.prepare('SELECT * FROM snapshots WHERE id=? AND dataset=?').get(id,datasetId);
  const job = (space,id) => db.prepare('SELECT * FROM jobs WHERE space=? AND id=?').get(space,id);
  const report = (id,space) => db.prepare('SELECT r.* FROM reports r JOIN datasets d ON d.id=r.dataset WHERE r.id=? AND d.space=?').get(id,space);

  function requireDataset(space,id) {
    const found = dataset(space,id);
    if (!found) throw invalid('数据集不存在',404,'DATASET_NOT_FOUND');
    return found;
  }
  function requireSnapshot(id,datasetId) {
    const found = snapshot(id,datasetId);
    if (!found) throw invalid('快照不存在',404,'SNAPSHOT_NOT_FOUND');
    return found;
  }
  function addSource(space,id,name,bytes,url) {
    db.prepare('INSERT OR IGNORE INTO sources VALUES(?,?,?,?,?,?)').run(space,id,name,bytes,iso(),url);
    return source(space,id);
  }
  function enqueue(space,datasetId,kind,payload) {
    const id = randomUUID(), now = iso();
    db.prepare("INSERT INTO jobs(id,space,dataset,kind,payload,status,created,updated) VALUES(?,?,?,?,?,'queued',?,?)")
      .run(id,space,datasetId,kind,JSON.stringify(payload),now,now);
    return id;
  }
  function keyRequest(space,route,key,body,fn) {
    if (typeof key!=='string' || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw invalid('请求需要有效的 Idempotency-Key');
    return transaction(() => {
      const digest = hash(body);
      const found = db.prepare('SELECT * FROM requests WHERE space=? AND route=? AND key=?').get(space,route,key);
      if (found) {
        if (found.digest!==digest) throw invalid('同一请求编号的内容已变化',409,'IDEMPOTENCY_CONFLICT');
        return job(space,found.job);
      }
      const id = fn();
      db.prepare('INSERT INTO requests VALUES(?,?,?,?,?)').run(space,route,key,digest,id);
      return job(space,id);
    });
  }
  function enqueueImport(space,body) {
    const file = source(space,body.sourceRef);
    if (!file) throw invalid('未找到已接收的文件',404,'SOURCE_NOT_FOUND');
    let data = body.datasetId ? requireDataset(space,body.datasetId) : null;
    if (!data) {
      const name = typeof body.name==='string' && body.name.trim();
      if (!name || name.length>100) throw invalid('数据集名称最多 100 字');
      data = {id:randomUUID()};
      db.prepare('INSERT INTO datasets VALUES(?,?,?,?)').run(data.id,space,name,iso());
    }
    const existing = db.prepare(`SELECT id FROM jobs WHERE dataset=? AND kind='import'
      AND (status IN (${active}) OR status='succeeded') AND json_extract(payload,'$.source')=?
      ORDER BY created DESC LIMIT 1`).get(data.id,file.id);
    return existing?.id || enqueue(space,data.id,'import',{source:file.id, automatic:body.automatic===true});
  }
  function mapping(datasetId,schema,version) {
    return version === undefined ?
      db.prepare('SELECT * FROM mappings WHERE dataset=? AND schema=? ORDER BY version DESC LIMIT 1').get(datasetId,schema) :
      db.prepare('SELECT * FROM mappings WHERE dataset=? AND schema=? AND version=?').get(datasetId,schema,version);
  }
  function mappingView(datasetId,snap) {
    const header = JSON.parse(snap.header);
    const existing = mapping(datasetId,snap.schema);
    const examples = JSON.parse(snap.samples);
    return {schemaId:snap.schema, snapshotId:snap.id, header, samples:examples.slice(0,3),
      mappingVersion:existing?.version||0, mappingStatus:existing?'confirmed':'needs_mapping',
      mapping:existing?JSON.parse(existing.body):suggest(header,examples)};
  }
  function saveMapping(datasetId,snap,body) {
    const clean = validateMapping(JSON.parse(snap.header),body.mapping);
    return transaction(() => {
      const last = mapping(datasetId,snap.schema);
      if (body.mappingVersion!==(last?.version||0)) throw invalid('映射已更新，请重新打开',409,'MAPPING_CONFLICT');
      const priorZones = db.prepare(`SELECT json_extract(m.body,'$.timeZone') AS zone FROM mappings m
        WHERE m.dataset=? AND m.schema<>? AND m.version=(SELECT MAX(v.version) FROM mappings v
         WHERE v.dataset=m.dataset AND v.schema=m.schema)`).all(datasetId,snap.schema);
      if (priorZones.some(row=>row.zone!==clean.timeZone)) throw invalid('同一数据集请使用统一的日历时区');
      db.prepare('INSERT INTO mappings VALUES(?,?,?,?,?)').run(datasetId,snap.schema,(last?.version||0)+1,JSON.stringify(clean),iso());
      return mappingView(datasetId,snap);
    });
  }
  function captureMappings(datasetId,snap) {
    const tables = db.prepare('SELECT schema FROM snapshots WHERE dataset=? AND seq<=? GROUP BY schema ORDER BY schema').all(datasetId,snap.seq);
    return tables.map(({schema}) => {
      const rule = mapping(datasetId,schema);
      if (!rule) throw invalid('快照中的各张表均需确认字段映射',409,'MAPPING_REQUIRED');
      return {schema, version:rule.version, rule:JSON.parse(rule.body)};
    });
  }
  function enqueueAnalysis(space,datasetId,snap,body={}) {
    const rules = captureMappings(datasetId,snap);
    const current = rules.find(rule=>rule.schema===snap.schema);
    if (body.mappingVersion!==undefined && body.mappingVersion!==current.version) {
      throw invalid('映射已更新，请重新打开',409,'MAPPING_CONFLICT');
    }
    const recent = body.holdoutFrom === undefined && db.prepare(
      "SELECT json_extract(payload,'$.holdoutFrom') AS date FROM jobs WHERE dataset=? AND kind='analysis' AND status='succeeded' ORDER BY created DESC LIMIT 1"
    ).get(datasetId);
    const payload = {snapshot:snap.id,mappings:rules,holdoutFrom:body.holdoutFrom||recent?.date||null,protocolVersion:PROTOCOL};
    const existing = db.prepare(`SELECT id FROM jobs WHERE dataset=? AND kind='analysis'
      AND (status IN (${active}) OR status='succeeded') AND payload=? ORDER BY created DESC LIMIT 1`)
      .get(datasetId,JSON.stringify(payload));
    return existing?.id || enqueue(space,datasetId,'analysis',payload);
  }
  function own(id,runner) {
    const row = db.prepare("SELECT id FROM jobs WHERE id=? AND status='running' AND runner=?").get(id,runner);
    if (!row) throw invalid('任务已交由另一个进程',409,'LEASE_LOST');
  }
  function take(runner) {
    return transaction(() => {
      const now = Date.now();
      const row = db.prepare(`SELECT * FROM jobs
        WHERE status='queued' OR (status='running' AND lease<?)
        ORDER BY CASE kind WHEN 'import' THEN 0 ELSE 1 END,created,rowid LIMIT 1`).get(now);
      if (!row) return null;
      db.prepare("UPDATE jobs SET status='running',runner=?,lease=?,updated=?,error=NULL WHERE id=?")
        .run(runner,now+90_000,iso(now),row.id);
      return row;
    });
  }
  function progress(id,runner,value) {
    const outcome = db.prepare("UPDATE jobs SET progress=?,updated=?,lease=? WHERE id=? AND runner=? AND status='running'")
      .run(JSON.stringify(value),iso(),Date.now()+90_000,id,runner);
    if (!outcome.changes) throw invalid('任务已交由另一个进程',409,'LEASE_LOST');
  }
  function finish(id,runner,result) {
    own(id,runner);
    db.prepare("UPDATE jobs SET status='succeeded',result=?,updated=?,runner=NULL,lease=0 WHERE id=?")
      .run(JSON.stringify(result),iso(),id);
  }
  function fail(id,runner,error) {
    db.prepare("UPDATE jobs SET status='failed',error=?,retryable=?,updated=?,runner=NULL,lease=0 WHERE id=? AND runner=?")
      .run(JSON.stringify({code:error.code||'JOB_FAILED',message:error.status?error.message:'分析任务中断，请重试'}),
        error.status && error.status<500 ? 0:1,iso(),id,runner);
  }
  function requeue(runner) {
    db.prepare("UPDATE jobs SET status='queued',runner=NULL,lease=0 WHERE status='running' AND runner=?").run(runner);
  }
  return {db,root,transaction,source,dataset,snapshot,job,report,requireDataset,requireSnapshot,addSource,
    keyRequest,enqueueImport,mapping,mappingView,saveMapping,enqueueAnalysis,own,take,progress,finish,fail,requeue};
}
module.exports = {open, iso};
