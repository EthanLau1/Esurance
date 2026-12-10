'use strict';

const {clock, hash, invalid} = require('./data.cjs');
const {dayShift} = require('./patterns.cjs');
const {iso} = require('./db.cjs');

const recipientDirectory = JSON.parse(process.env.ESURANCE_ALERT_RECIPIENTS || '{}');
const allowedRecipient = (space,role,now) => {
  if (space==='local' && role==='本地值班') return true;
  const entry = Object.hasOwn(recipientDirectory,space) && recipientDirectory[space];
  const expires = entry && Object.hasOwn(entry,role) && Date.parse(entry[role]);
  return Number.isFinite(expires) && expires>now;
};

function putPolicy(store,space,id,body) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw invalid('预警策略编号无效');
  store.requireDataset(space,body.datasetId);
  const {reportId,metricId,threshold,recipientRole,mode,kind,actionMinutes,maxAgeMinutes,
    expiresAt,direction,policyVersion=0,confirmed,leadMinutes=0} = body;
  const report=store.report(reportId,space);
  if (!report||report.dataset!==body.datasetId) throw invalid('请选择本机构的规律报告作为依据');
  const doc=JSON.parse(report.body);
  if (!doc.metrics.some(m=>m.id===metricId)) throw invalid('指标不属于报告');
  const expiry=Date.parse(expiresAt),now=Date.now();
  if (!['observed','forecast'].includes(kind)||!['shadow','active'].includes(mode)||
      !['gte','lte'].includes(direction)||!Number.isFinite(threshold)||
      !Number.isInteger(actionMinutes)||actionMinutes<1||actionMinutes>43_200||
      !Number.isInteger(maxAgeMinutes)||maxAgeMinutes<1||maxAgeMinutes>43_200||
      !Number.isInteger(leadMinutes)||leadMinutes<0||leadMinutes>43_200||
      !Number.isFinite(expiry)||expiry<=now||
      typeof recipientRole!=='string'||!recipientRole.trim()||recipientRole.length>80) {
    throw invalid('请填写有效的阈值、处置时限、数据时效、接收岗位与有效期');
  }
  if (kind==='forecast' && leadMinutes>=actionMinutes) throw invalid('最少预留时间必须小于行动窗口');
  if (mode==='active' && (confirmed!==true || !allowedRecipient(space,recipientRole,now))) {
    throw invalid('生效策略须经确认，且接收岗位须有有效授权',409,'RECIPIENT_NOT_AUTHORIZED');
  }
  return store.transaction(() => {
    const last=store.db.prepare('SELECT * FROM policies WHERE space=? AND id=? ORDER BY version DESC LIMIT 1').get(space,id);
    if (policyVersion!==(last?.version||0)||last&&last.dataset!==body.datasetId) {
      throw invalid('策略版本已变化',409,'POLICY_CONFLICT');
    }
    const next={metricId,threshold,recipientRole,mode,kind,actionMinutes,maxAgeMinutes,leadMinutes,direction,
      expiresAt:iso(expiry),confirmed:confirmed===true,reportId};
    store.db.prepare('INSERT INTO policies VALUES(?,?,?,?,?,?)').run(id,space,body.datasetId,policyVersion+1,JSON.stringify(next),iso(now));
    const previous=store.db.prepare('SELECT * FROM alerts WHERE space=? AND policy=? AND open=1').all(space,id);
    for (const a of previous) closeAlert(store,a,'superseded','策略已更新',now);
    return {id,datasetId:body.datasetId,policyVersion:policyVersion+1,...next};
  });
}

function policies(store,space,dataset) {
  return store.db.prepare(`SELECT * FROM policies AS p WHERE space=? AND dataset=? AND version=
    (SELECT MAX(version) FROM policies WHERE space=p.space AND id=p.id)`).all(space,dataset);
}

const hit = (value,p) => p.direction==='gte'?value>=p.threshold:value<=p.threshold;
function riskLoss(rows, p, field) {
  let fp=0,fn=0,tp=0;
  for (const row of rows) {
    const actual=hit(row.actual,p), predicted=hit(row[field],p);
    if (actual&&predicted)tp++;
    else if (actual)fn++;
    else if (predicted)fp++;
  }
  return {tp,fp,fn};
}
function forecast(doc,metric,p,created,now) {
  const candidate=doc.patterns.find(r=>r.metricId===metric.id && r.kind==='lead' && r.status==='validated' &&
    r.validation.length>=12 && Date.parse(r.validation[0].at)>=Date.parse(created));
  if (!candidate) return {reason:'该策略还没有确认后留出的预测证据'};
  const proposed=riskLoss(candidate.validation,p,'proposed');
  const comparison=['previous','weekly'].map(key=>riskLoss(candidate.validation,p,key));
  if (!proposed.tp || !comparison.some(b=>proposed.fp<=b.fp&&proposed.fn<=b.fn&&(proposed.fp<b.fp||proposed.fn<b.fn)) ||
      comparison.some(b=>b.fp<=proposed.fp&&b.fn<=proposed.fn&&(b.fp<proposed.fp||b.fn<proposed.fn))) {
    return {reason:'留出期的阈值判断未优于简单基线'};
  }
  const feature=doc.metrics.find(m=>m.id===candidate.feature);
  const zone=clock(metric.timeZone);
  const target=dayShift(metric.latest.day,1);
  const next=zone.parse(dayShift(target,1)+'T00:00:00')?.at;
  const needed=feature?.points.find(p=>p.day===dayShift(target,-candidate.lag));
  const week=metric.points.find(p=>p.day===dayShift(target,-7));
  if (!needed||!week||!next||next<=now) return {reason:'当前预测窗口缺少必要输入或已经结束'};
  const {xbar,ybar,slope}=candidate.model;
  const deadline=Math.min(next-p.leadMinutes*60_000,Date.parse(metric.latest.availableAt)+p.actionMinutes*60_000);
  return {value:week.value+ybar+slope*(needed.value-xbar), deadline,
    eventAt:next, patternId:candidate.id, quality:{n:candidate.validation.length,...proposed},
    freshness:Math.min(Date.parse(needed.observedAt),Date.parse(metric.latest.observedAt)),
    evidence:[...needed.evidence,...week.evidence]};
}

function closeAlert(store,row,state,reason,now) {
  const body={...JSON.parse(row.body),state,reason,updatedAt:iso(now),closedAt:iso(now)};
  store.db.prepare('UPDATE alerts SET state=?,updated=?,open=0,body=? WHERE id=?')
    .run(state,iso(now),JSON.stringify(body),row.id);
}

function evaluate(store,policy,report,now=Date.now()) {
  const p=JSON.parse(policy.body);
  const doc=report && JSON.parse(report.body);
  const metric=doc?.metrics.find(m=>m.id===p.metricId);
  const point=metric?.latest;
  let verdict = 'waiting', reason='等待有可核验记录的分析结果', risk = null;
  if (Date.parse(p.expiresAt)<=now) {
    verdict='suppressed';reason='预警策略已到期';
  } else if (p.mode==='active'&&!allowedRecipient(policy.space,p.recipientRole,now)) {
    verdict='suppressed';reason='接收岗位授权已到期';
  } else if (point) {
    const observed=Date.parse(point.observedAt), received=Date.parse(point.availableAt);
    const end=clock(metric.timeZone).parse(dayShift(point.day,1)+'T00:00:00')?.at;
    risk=p.kind==='forecast'?forecast(doc,metric,p,policy.created,now):
      {value:point.value,deadline:end+p.actionMinutes*60_000,eventAt:end,freshness:end,evidence:point.evidence};
    if (!Number.isFinite(observed)||!Number.isFinite(received)||received>now||!end) {
      verdict='data_missing';reason='读数或可见时间缺证';
    } else if (now-end>p.maxAgeMinutes*60_000||now-received>p.maxAgeMinutes*60_000||
               (Number.isFinite(risk.freshness)&&now-risk.freshness>p.maxAgeMinutes*60_000)) {
      verdict='data_missing';reason='最新有效观测已超过配置的数据时效';
    } else if (risk.reason || !Number.isFinite(risk.value) || !Number.isFinite(risk.deadline)) {
      verdict='suppressed';reason=risk.reason||'风险数值或行动截止缺证';
    } else if (!hit(risk.value,p)) {
      verdict='resolved';reason='最近的有效读数未达到阈值';
    } else if (risk.deadline<=now || (p.kind==='observed' && risk.deadline-now<p.leadMinutes*60_000)) {
      verdict='expired';reason='已超过可采取行动的截止时间';
    } else {
      verdict=p.mode==='active'?'active':'shadow';reason=p.kind==='observed'?'实测指标达到阈值':'留出证据支持的预测达到阈值';
    }
  }

  const prior=store.db.prepare('SELECT * FROM alerts WHERE space=? AND policy=? AND open=1 ORDER BY updated DESC LIMIT 1')
    .get(policy.space,policy.id);
  const continuing=verdict==='active'||verdict==='shadow';
  const priorBody=prior&&JSON.parse(prior.body);
  const keep=continuing && prior?.state===verdict && priorBody.policyVersion===policy.version;
  if (prior && !keep) closeAlert(store,prior,verdict==='resolved'?'resolved':'withdrawn',reason,now);
  if (verdict==='resolved') return;
  const eventKey=keep?prior.event_key:hash([policy.version,verdict,point?.day||null]);
  const previous=store.db.prepare('SELECT * FROM alerts WHERE space=? AND policy=? AND event_key=?')
    .get(policy.space,policy.id,eventKey);
  // A resolved warning is not reissued for the same observed day. A later event can open a new episode.
  if (continuing&&previous&&!previous.open) return;
  const stateBody={
    alertId:previous?.id||hash([policy.space,policy.id,eventKey]).slice(0,32),
    datasetId:policy.dataset, policyId:policy.id, policyVersion:policy.version,
    patternId:risk?.patternId||null, reportId:report?.id||null,reportVersion:report?.version||null,
    snapshotId:report?.snapshot||null,metric:p.metricId,label:metric?.label||'',object:metric?.object||'',
    observedAt:point?.observedAt||null, featureAvailableAt:point?.availableAt||null,
    eventAt:risk?.eventAt?iso(risk.eventAt):null,evaluatedAt:iso(now),
    actionDeadlineAt:risk?.deadline?iso(risk.deadline):null,
    issuedAt:verdict==='active'?(previous?JSON.parse(previous.body).issuedAt:iso(now)):null,
    recipientRole:p.recipientRole,state:verdict,reason, value:risk?.value??null,
    threshold:p.threshold,unit:metric?.unit||'',evidence:risk?.evidence||[],validation:risk?.quality||null
  };
  if (verdict==='active') {
    const first=previous&&JSON.parse(previous.body);
    stateBody.issuedEvidence=first?.issuedEvidence||{reportId:stateBody.reportId,reportVersion:stateBody.reportVersion,
      snapshotId:stateBody.snapshotId,evidence:stateBody.evidence,issuedAt:stateBody.issuedAt,
      actionDeadlineAt:stateBody.actionDeadlineAt,value:stateBody.value};
  }
  store.db.prepare(`INSERT INTO alerts VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(space,policy,event_key) DO UPDATE SET
    state=excluded.state,updated=excluded.updated,open=excluded.open,body=excluded.body`)
    .run(stateBody.alertId,policy.space,policy.dataset,policy.id,eventKey,p.recipientRole,verdict,
      iso(now),continuing?1:0,JSON.stringify(stateBody));
}

function evaluateDataset(store,space,dataset,now) {
  const report=store.db.prepare(`SELECT r.* FROM reports r JOIN snapshots s ON s.id=r.snapshot
    WHERE r.dataset=? ORDER BY s.seq DESC,r.created DESC,r.rowid DESC LIMIT 1`).get(dataset);
  for (const policy of policies(store,space,dataset)) evaluate(store,policy,report,now);
}

module.exports={putPolicy,evaluateDataset,policies};
