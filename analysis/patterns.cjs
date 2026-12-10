'use strict';

const {DAY, hash, number, clock} = require('./data.cjs');
const fs = require('node:fs');
const PROTOCOL = 'calendar-daily-'+hash([fs.readFileSync(__filename,'utf8'),
  fs.readFileSync(require.resolve('./data.cjs'),'utf8')]).slice(0,12);
const dateKey = time => new Date(time).toISOString().slice(0,10);
const dayShift = (day,n) => dateKey(Date.parse(day+'T00:00:00Z')+n*DAY);
const average = values => values.reduce((a,b)=>a+b,0)/values.length;
const median = values => {
  const sorted = [...values].sort((a,b)=>a-b), i = Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[i] : (sorted[i-1]+sorted[i])/2;
};

function project(store, job, snapshot, maps, runner) {
  const query = store.db.prepare(`SELECT s.seq,s.id,s.schema,s.header,s.source,s.created,
    f.received,f.name,f.url,r.n,r.digest,r.cells FROM snapshots s
    JOIN sources f ON f.space=? AND f.id=s.source JOIN raw_rows r ON r.snapshot=s.id
    WHERE s.dataset=? AND s.seq<=? ORDER BY s.seq,r.n`);
  const configs = new Map();
  const chosen = new Map();
  const quality = {inputRows:0, missingKey:0, invalidTime:0, conflicts:0, duplicates:0, superseded:0,
    invalidOutcome:0, invalidVersion:0, invalidMetric:0, effectiveRows:0};
  const available = new Map(), sources = new Map();
  for (const row of query.iterate(job.space,job.dataset,snapshot.seq)) {
    quality.inputRows++;
    if (quality.inputRows%10_000===0) store.progress(job.id,runner,{stage:'project',processedRows:quality.inputRows});
    if (!sources.has(row.id)) {
      sources.set(row.id,{snapshotId:row.id,sourceId:row.source,name:row.name,url:row.url,receivedAt:row.received});
      available.set(row.id,Math.max(Date.parse(row.created),Date.parse(row.received)));
    }
    let config = configs.get(row.schema);
    if (!config) {
      const header = JSON.parse(row.header), {version,rule} = maps.find(m=>m.schema===row.schema);
      const idx = name => header.indexOf(name);
      config = {header, version,rule,clock:clock(rule.timeZone), key:idx(rule.key),time:idx(rule.time),
        revision:idx(rule.version),object:idx(rule.object),outcome:idx(rule.outcome),
        metrics:rule.metrics.map(m=>({...m,index:idx(m.column)}))};
      configs.set(row.schema,config);
    }
    const cells = JSON.parse(row.cells);
    const key = config.key<0 ? row.digest:cells[config.key].trim();
    if (!key) { quality.missingKey++; continue; }
    const t = config.clock.parse(cells[config.time]);
    if (!t || t.at>available.get(row.id)) { quality.invalidTime++; continue; }
    const revision = config.revision<0 ? null : config.clock.parse(cells[config.revision]);
    if (config.revision>=0 && cells[config.revision] && (!revision || revision.at<t.at || revision.at>available.get(row.id))) {
      quality.invalidVersion++;
      continue;
    }
    const id = row.schema+':'+key;
    const candidate = {row,cells,t,revision,config,available:available.get(row.id)};
    const previous = chosen.get(id);
    if (previous) {
      if (previous.row.digest===row.digest) { quality.duplicates++; continue; }
      if (revision && previous.revision && revision.at<previous.revision.at) { quality.superseded++; continue; }
      if ((!revision && previous.row.seq===row.seq) || (revision && previous.revision && revision.at===previous.revision.at)) {
        if (previous.row.seq===row.seq) {
          previous.conflict = true;
          continue;
        }
        // An explicitly later received source can correct an unchanged business version timestamp.
        // The new snapshot time is retained and cannot be backdated.
      }
      quality.superseded++;
    }
    chosen.set(id,candidate);
  }
  const series = new Map(), objCounts = new Map();
  for (const x of chosen.values()) {
    if (x.conflict) { quality.conflicts++; continue; }
    const object = x.config.object<0 ? '' : x.cells[x.config.object].trim();
    if (object) objCounts.set(object,(objCounts.get(object)||0)+1);
  }
  const groups = new Set([...objCounts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,12).map(e=>e[0]));
  function add(x,object,metric,value) {
    const id = hash([x.row.schema,object,metric.column,metric.operation,metric.unit]).slice(0,24);
    let s = series.get(id);
    if (!s) {
      s = {id,object:object===null?'全部':object,scopeKey:object,label:metric.label,unit:metric.unit,operation:metric.operation,schemaId:x.row.schema,
        column:metric.column,timeZone:x.config.rule.timeZone,clock:x.config.clock,points:new Map()};
      series.set(id,s);
    }
    let p = s.points.get(x.t.day);
    if (!p) {
      p = {day:x.t.day,sum:0,n:0,available:0,observed:0,evidence:[],snapshots:new Set()};
      s.points.set(x.t.day,p);
    }
    p.n++;
    p.sum+=value;
    p.available=Math.max(p.available,x.available);
    p.observed=Math.max(p.observed,x.t.at);
    p.snapshots.add(x.row.id);
    if (p.evidence.length<3) p.evidence.push({snapshotId:x.row.id, record:x.row.n, digest:x.row.digest});
  }
  let completed = 0;
  for (const x of chosen.values()) {
    if (++completed%10_000===0) store.progress(job.id,runner,{stage:'aggregate',processedRows:completed,totalRows:chosen.size});
    if (x.conflict) continue;
    quality.effectiveRows++;
    const v = x.config;
    const rawObject = v.object<0 ? '' : x.cells[v.object].trim();
    const scopes = groups.has(rawObject) ? [null,rawObject] : [null];
    const measure = [];
    if (v.rule.count) measure.push([{column:null,label:'记录数',unit:'条',operation:'sum'},1]);
    if (v.outcome>=0 && x.cells[v.outcome]) {
      const done = v.clock.parse(x.cells[v.outcome]);
      const elapsed = done && done.precise && x.t.precise && done.at>=x.t.at &&
        done.at<=x.available ? (done.at-x.t.at)/3_600_000 : null;
      if (elapsed===null) quality.invalidOutcome++;
      else measure.push([{column:v.rule.outcome,label:'记录关闭耗时',unit:'小时',operation:'average'},elapsed]);
    }
    for (const m of v.metrics) {
      const value = number(x.cells[m.index]);
      if (value!==null) measure.push([{...m,label:m.column},value]);
      else if (x.cells[m.index]) quality.invalidMetric++;
    }
    for (const object of scopes) for (const [metric,value] of measure) add(x,object,metric,value);
  }
  for (const s of series.values()) {
    for (const p of s.points.values()) p.value=s.operation==='average'?p.sum/p.n:p.sum;
  }
  return {series:[...series.values()],quality,sources:[...sources.values()], omittedObjects:objCounts.size-groups.size};
}

function windowOf(points) {
  return {first:points[0]?.day||null, last:points.at(-1)?.day||null, days:points.length,
    rows:points.reduce((a,b)=>a+b.n,0), availableAt:points.length?new Date(Math.max(...points.map(p=>p.available))).toISOString():null};
}
const sortPoints = s => [...s.points.values()].sort((a,b)=>a.day.localeCompare(b.day));
function outputPoint(p) {
  return {day:p.day,value:p.value,n:p.n,availableAt:new Date(p.available).toISOString(),
    observedAt:new Date(p.observed).toISOString(),evidence:p.evidence,sourceSnapshots:[...p.snapshots]};
}
function windowSignals(s,last) {
  const base = Array.from({length:28},(_,i)=>s.points.get(dayShift(last.day,i-27)));
  if (base.some(p=>!p)) return [];
  const out = [], earlier = base.slice(0,14), later = base.slice(14);
  const before = average(earlier.map(p=>p.value)), after=average(later.map(p=>p.value));
  const direction = Math.sign(after-before);
  const consistent = [0,1].every(i=>Math.sign(average(later.slice(i*7,i*7+7).map(p=>p.value))-
    average(earlier.slice(i*7,i*7+7).map(p=>p.value)))===direction);
  if (direction && consistent && Math.abs(after-before)>=Math.max(Math.abs(before)*.1,1e-9)) {
    out.push({kind:'trend',status:'historical',label:direction>0?'近期水平上升':'近期水平下降',points:base,
      method:'前后各 14 个连续自然日的日均值，两组相同星期各自方向一致，变动至少 10%',
      values:{before,after,delta:after-before}});
  }
  const history=base.slice(0,-1).filter(p=>(Date.parse(last.day)-Date.parse(p.day))%(7*DAY)===0).map(p=>p.value);
  const center=median(history), spread=median(history.map(v=>Math.abs(v-center)));
  if (Math.abs(last.value-center)>Math.max(3*1.4826*spread,Math.abs(center)*.15,1e-9)) {
    out.push({kind:'change',status:'historical',label:'当日读数偏离同星期基线',points:base,
      method:'当日读数与前三个同星期日中位数比较，阈值取三倍稳健离差与基线 15% 的较大者',
      values:{value:last.value,expected:center,delta:last.value-center}});
  }
  return out;
}

function trendAndChange(s) {
  const points=sortPoints(s);
  const found=points.slice(27).flatMap(p=>windowSignals(s,p));
  return ['trend','change'].flatMap(kind=>{
    const matches=found.filter(entry=>entry.kind===kind);
    if (!matches.length) return [];
    const recent=matches.at(-1);
    return [{...recent,windowCount:matches.length,evaluatedDays:points.length-27}];
  });
}

function fit(rows) {
  const xbar = average(rows.map(r=>r.x)), ybar = average(rows.map(r=>r.weekResidual));
  const dx = rows.reduce((sum,r)=>sum+(r.x-xbar)**2,0);
  if (!dx) return null;
  const slope=rows.reduce((sum,r)=>sum+(r.x-xbar)*(r.weekResidual-ybar),0)/dx;
  return {xbar,ybar,slope};
}
function evaluate(model, rows) {
  let previous=0, weekly=0, proposed=0;
  for (const r of rows) {
    previous+=Math.abs(r.y-r.prev);
    weekly+=Math.abs(r.weekResidual);
    proposed+=Math.abs(r.weekResidual-model.ybar-model.slope*(r.x-model.xbar));
  }
  return {n:rows.length, previous:previous/rows.length, weekly:weekly/rows.length, proposed:proposed/rows.length};
}
function paired(s,x,lag) {
  const out = [];
  for (const p of sortPoints(s)) {
    const prev=s.points.get(dayShift(p.day,-1)), week=s.points.get(dayShift(p.day,-7));
    const feature=x.points.get(dayShift(p.day,-lag));
    if (!prev||!week||!feature) continue;
    const origin=s.clock.parse(p.day+'T09:00:00')?.at;
    if (!origin) continue;
    out.push({y:p.value,prev:prev.value,weekResidual:p.value-week.value, x:feature.value, p, prevPoint:prev,
      weekPoint:week,feature, origin});
  }
  return out;
}
function leads(s,peers,holdoutFrom) {
  const dates=sortPoints(s);
  if (dates.length<36) return null;
  const cutoff=holdoutFrom||dates[Math.floor(dates.length*.65)].day;
  const fitOrigin = s.clock.parse(cutoff+'T09:00:00')?.at;
  if (!fitOrigin) return null;
  const known = r=>Math.max(r.feature.available,r.prevPoint.available,r.weekPoint.available)<=r.origin;
  const splitKnown = train => train.filter(r=>known(r)&&r.p.available<=fitOrigin);
  function rank(strict) {
    const options=[];
    for (const x of peers) {
      if (x.id===s.id || x.timeZone!==s.timeZone) continue;
      for (const lag of [1,2,3]) {
        const rows=paired(s,x,lag), pre=rows.filter(r=>r.p.day<cutoff);
        const train=strict?splitKnown(pre):pre;
        if (train.length<24) continue;
        const end=Math.floor(train.length*.7);
        const calibration=train.slice(end);
        const first=calibration[0].origin;
        const fitRows=train.slice(0,end).filter(r=>!strict||r.p.available<=first);
        if(fitRows.length<14)continue;
        const preliminary=fit(fitRows);
        if (!preliminary) continue;
        const metric=evaluate(preliminary,calibration);
        options.push({x,lag,rows,train,rank:metric.proposed-Math.min(metric.previous,metric.weekly)});
      }
    }
    return options.sort((a,b)=>a.rank-b.rank||a.x.id.localeCompare(b.x.id)||a.lag-b.lag)[0];
  }
  function score(best,strict) {
    if (!best) return null;
    const held=best.rows.filter(r=>r.p.day>=cutoff && (!strict||known(r)));
    const model=fit(best.train);
    if (!model||held.length<12) return null;
    const metrics=evaluate(model,held);
    const mid=Math.floor(held.length/2);
    const beats=rows=>{
      const m=evaluate(model,rows);
      return m.proposed<Math.min(m.previous,m.weekly);
    };
    return {best,held,model,metrics,passed:beats(held.slice(0,mid))&&beats(held.slice(mid))};
  }
  const timed=score(rank(true),true);
  const diagnostic=timed || score(rank(false),false);
  if (!diagnostic) return null;
  const {best,held,model,metrics,passed}=diagnostic;
  if (!passed && !timed) return null;
  const observations=held.map(r=>({at:new Date(r.origin).toISOString(),featureAvailableAt:
    new Date(Math.max(r.feature.available,r.prevPoint.available,r.weekPoint.available)).toISOString(),
    actual:r.y,proposed:r.y-r.weekResidual+model.ybar+model.slope*(r.x-model.xbar),
    previous:r.prev,weekly:r.y-r.weekResidual}));
  return {kind:'lead',status:timed&&passed?'validated':passed?'candidate':'not_confirmed',
    label:best.x.label+' · 滞后 '+best.lag+' 天', feature:best.x.id,
    points:held.map(r=>r.p), relatedPoints:held.map(r=>r.feature), model, lag:best.lag,
    training:{...windowOf(best.train.map(r=>r.p)),cutoff,knownBeforeOrigin:!!timed},
    method:'仅在训练段选择变量和滞后。以周同期预测为底，拟合日误差；留出段两半与前值及同星期日逐点比较。',
    values:{...metrics,commonAvailableRows:observations.filter((r,i)=>held[i].origin>=Date.parse(r.featureAvailableAt)).length},
    validation:timed?.passed?observations:[]};
}

function analyze(store,job,snapshot,maps,holdoutFrom,runner) {
  const {series,quality,sources,omittedObjects}=project(store,job,snapshot,maps,runner);
  const patterns=[], metrics=[];
  const lists=new Map();
  const completeSeries=series.map(s=>({...s,points:new Map([...s.points].filter(([day])=>
    s.clock.parse(dayShift(day,1)+'T00:00:00')?.at<=Date.parse(snapshot.created)))}));
  for (const s of completeSeries) {
    const peers=lists.get(s.scopeKey)||[];
    peers.push(s);lists.set(s.scopeKey,peers);
  }
  const intervalStarts = series.flatMap(s=>sortPoints(s).slice(0,1).map(p=>p.day));
  const intervalEnds = series.flatMap(s=>sortPoints(s).slice(-1).map(p=>p.day));
  for (const [i,s] of series.entries()) {
    if (i%3===0) store.progress(job.id,runner,{stage:'scan',processedRows:i,totalRows:series.length});
    const points=sortPoints(s);
    const checked=completeSeries[i], complete=sortPoints(checked);
    const lead=leads(checked,lists.get(s.scopeKey),holdoutFrom);
    const found=[...trendAndChange(checked),lead].filter(Boolean);
    for (const entry of found) {
      const {points,relatedPoints=[],...rest}=entry;
      patterns.push({...rest,id:hash([s.id,entry.kind,entry.feature,points[0]?.day,points.at(-1)?.day,
        entry.training?.cutoff,entry.values,entry.model]).slice(0,24), metricId:s.id, metric:s.label, object:s.object,
      unit:s.unit,window:windowOf(points),evidence:[...points.slice(-3).flatMap(p=>p.evidence.slice(0,1)),
        ...relatedPoints.slice(-2).flatMap(p=>p.evidence.slice(0,1))],
      chart:points.slice(-28).map(p=>({day:p.day,value:p.value}))});
    }
    metrics.push({id:s.id,label:s.label,unit:s.unit,object:s.object,timeZone:s.timeZone,column:s.column,
      schemaId:s.schemaId,operation:s.operation,coverage:windowOf(points),latest:complete.length?outputPoint(complete.at(-1)):null,
      points:complete.slice(-366).map(outputPoint)});
  }
  return {protocolVersion:PROTOCOL,holdoutFrom,quality,sources,
    scopeNote:'结果适用于本次导入的记录。按更新时间取得的增量可能包含旧工单，所见记录量不能直接作为机构全量。',
    analysisWindow:{first:intervalStarts.sort()[0]||null,last:intervalEnds.sort().at(-1)||null},
    omittedObjects,metrics,patterns, status:metrics.length===0?'no_data':patterns.length?'discovered':'no_result'};
}
module.exports = {analyze, dayShift, PROTOCOL};
