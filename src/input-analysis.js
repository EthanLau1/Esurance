'use strict';
// Shared by Node and the offline page. This module has no access to the sample catalogue.
(function(){
 const number=n=>n.toLocaleString('zh-CN',{maximumFractionDigits:6});
 function invalid(message){
  return {kind:'missing',incomplete:true,state:'没有相关分析数据',title:'请核对粘贴的表格',desc:message,
   facts:['没有补零、猜测缺失项或调用展示案例。'],steps:[],origin:'incomplete'};
 }
 function dateKey(raw){
  const match=raw.match(/^(\d{4})[-/年](\d{1,2})(?:[-/月](\d{1,2})日?|月)?$/);
  if(!match)return null;
  const year=+match[1],month=+match[2],day=Number(match[3]??1);
  const time=Date.UTC(year,month-1,day);
  if(year<1000||month<1||month>12||day<1||new Date(time).getUTCDate()!==day)return null;
  const monthly=!match[3];
  return {kind:monthly?'月':'日',index:monthly?year*12+month:time/86400000,
   label:new Date(time).toISOString().slice(0,monthly?7:10)};
 }
 function parse(text){
  // Excel TSV and simple unquoted CSV. Reject ambiguous rows instead of guessing.
  const lines=text.trim().split(/\r?\n/);
  const start=/^(?:日期|月份|年月|时间|期间|月)\s*[,，\t]/;
  if(!lines.some(l=>start.test(l.trim()))&&!lines.some(l=>l.includes('\t'))&&
     !lines.some(l=>/^\d{4}[-/年]\d{1,2}.*[,，]/.test(l.trim())))return null;
  const tables=[],periods=new Map(),names=new Set();
  let current,kind;
  for(const [i,raw] of lines.entries()){
   if(!raw.trim())continue;
   const line=raw.trim(),pos='第 '+(i+1)+' 行';
   if(start.test(line)){
    const sep=line.includes('\t')?'\t':line.includes(',')?',':'，';
    const headers=line.split(sep).slice(1).map(v=>v.trim());
    if(tables.length>=6||names.size+headers.length>12)throw Error('一次最多比较 6 张表、12 个指标。');
    for(const name of headers){
     if(!name||name.length>50||names.has(name))throw Error(pos+'的指标名称为空、过长或重复，请为不同来源写明不同列名。');
     names.add(name);
    }
    current={sep,headers,rows:new Map()};tables.push(current);continue;
   }
   if(!current){
    
    throw Error('请保留表头。首列写“日期”或“月份”，其余列为数值指标。');
   }
   const cells=raw.split(current.sep).map(v=>v.trim());
   const key=dateKey(cells.shift());
   if(!key)throw Error(pos+'的时间无法识别，请用 2026-03 或 2026-03-15 这样的格式。');
   if(kind&&key.kind!==kind)throw Error('日数据和月数据无法直接对齐，请先统一周期。');
   kind=key.kind;
   if(current.rows.has(key.index))throw Error(pos+'与同表的 '+key.label+' 重复。请先按同一对象、同一时期汇总。');
   if(cells.length!==current.headers.length)throw Error(pos+'列数与表头不一致。请复制完整表格，或使用制表符分列。');
   const values=cells.map((v,j)=>{
    const pct=v.endsWith('%')||v.endsWith('％');
    const n=pct?v.slice(0,-1):v;
    if(!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,6})?$/.test(n))throw Error(pos+'的“'+current.headers[j]+'”需要数值。空白不能当作零，单位请放在表头。');
    const value=Number(n.replaceAll(',',''));
    if(Math.abs(value)>1e12)throw Error(pos+'数值过大，请换算单位。');
    return {value,pct};
   });
   current.rows.set(key.index,{line:i+1,values});periods.set(key.index,key.label);
  }
  if(!tables.length)throw Error('请粘贴含日期或月份表头的数据。');
  const ids=[...periods.keys()].filter(k=>tables.every(t=>t.rows.has(k))).sort((a,b)=>a-b);
  if(ids.length<2&&!tables.some((a,i)=>tables.slice(i+1).some(b=>[...a.rows.keys()].filter(k=>b.rows.has(k)).length>=2)))throw Error('至少需要两个共同日期或月份。请核对各表的时间范围。');
  const metrics=tables.flatMap((t,i)=>t.headers.map((name,j)=>{
   const flags=new Set([...t.rows.values()].map(r=>r.values[j].pct));
   if(flags.size!==1)throw Error('“'+name+'”混用了百分数和普通数值，请统一单位。');
   const pct=flags.has(true)||/[%％]/.test(name);
   const values=ids.map(k=>t.rows.get(k).values[j].value);
   const series=[...t.rows].sort(([a],[b])=>a-b).map(([index,r])=>({index,date:periods.get(index),value:r.values[j].value,line:r.line}));
   return {name,source:i+1,pct,values,series,lines:ids.map(k=>t.rows.get(k).line)};
  }));
  const shared=new Set(ids);
  const unmatched=tables.map(t=>[...t.rows.entries()].filter(([k])=>!shared.has(k)).map(([k,r])=>({period:periods.get(k),line:r.line})));
  return {kind,ids,dates:ids.map(k=>periods.get(k)),metrics,sourceCount:tables.length,unmatched,
   excluded:tables.map(t=>t.rows.size-ids.length),lastAvailable:periods.get(Math.max(...periods.keys()))};
 }
 function compare(t){
  const {ids,dates,metrics,sourceCount,excluded,lastAvailable}=t;
  const from=dates.at(-2),to=dates.at(-1);
  const changes=ids.length<2?[]:metrics.map(m=>{
   const a=m.values.at(-2),b=m.values.at(-1),diff=Number((b-a).toFixed(6));
   const direction=diff>0?'增加':diff<0?'减少':'持平';
   const unit=m.pct?'%':'';
   const delta=diff===0?'持平':direction+' '+number(Math.abs(diff))+(m.pct?' 个百分点':'');
   return {name:m.name,diff,description:number(a)+unit+' → '+number(b)+unit+'，'+delta};
  });
  const up=changes.filter(x=>x.diff>0),down=changes.filter(x=>x.diff<0);
  const divergent=up.length&&down.length;
  const links=[],signals=[];
  const maps=metrics.map(m=>new Map(m.series.map(r=>[r.index,r.value])));
  for(const [a,m] of metrics.entries()){
   const diffs=m.series.slice(1).flatMap((r,i)=>r.index===m.series[i].index+1?[r.value-m.series[i].value]:[]);
   if(diffs.length>=7&&m.series.at(-1).index===m.series.at(-2).index+1){
    const last=diffs.pop(),median=xs=>xs.sort((x,y)=>x-y)[Math.floor(xs.length/2)];
    const center=median(diffs),mad=median(diffs.map(x=>Math.abs(x-center)));
    if(Math.abs(last-center)>4*mad)signals.push({kind:'突变',metric:m.name,date:m.series.at(-1).date,delta:last,center});
   }
   for(let b=0;b<metrics.length;b++){
    if(a===b)continue;
    for(let lag=0;lag<=3;lag++){
     if(!lag&&b<a)continue;
     let same=0,opposite=0,flat=0;
     const aligned=m.series.filter(r=>maps[b].has(r.index+lag));
     for(const {index:k,value} of aligned){
      if(!maps[a].has(k-1)||!maps[b].has(k+lag-1))continue;
      const product=Math.sign(value-maps[a].get(k-1))*Math.sign(maps[b].get(k+lag)-maps[b].get(k+lag-1));
      if(product>0)same++;else if(product<0)opposite++;else flat++;
     }
     const pair={left:m.name,right:metrics[b].name,same,opposite,flat,lag,periods:aligned.length};
     if(!lag)links.push(pair);
     if(m.source!==metrics[b].source&&same+opposite>=6&&Math.max(same,opposite)>=.8*(same+opposite+flat))
      signals.push({...pair,kind:lag?'错期共变':'同步共变'});
    }
   }
  }
  const facts=['按时间排序，总览只用全表共同期间，指标配对另按各自交集统计。只比较同一指标在不同时点的变化，不合计不同单位。'];
  for(const [idx,unmatched] of t.unmatched.entries()){
   if(unmatched.length)facts.push('表 '+(idx+1)+' 未对齐的记录'+(unmatched.length>10?'（仅列前 10 条）':'')+'为 '+unmatched.slice(0,10).map(r=>r.period+'（第 '+r.line+' 行）').join('、')+'。');
  }
  if(changes.length)for(const [j,m] of metrics.entries())facts.push('表 '+m.source+' · '+m.name+'，原文第 '+m.lines.slice(-2).join('、')+' 行。'+changes[j].description+'。');
  if(links.length)facts.push('以下只统计相邻自然'+t.kind+'。任一指标不变就单列为持平，断档不计入次数。');
  for(const p of links)facts.push(p.left+' 与 '+p.right+' 同向 '+p.same+' 次，反向 '+p.opposite+' 次，至少一项持平 '+p.flat+' 次。');
  for(const x of signals.slice(0,6))facts.push(x.metric?x.metric+' 在 '+x.date+' 的变化偏离历史中位数，需核对原始记录。':x.left+' 与 '+x.right+' 相隔 '+x.lag+' 个自然'+t.kind+'，同向 '+x.same+' 次，反向 '+x.opposite+' 次。仅为候选，未经盲测。');
  const coverage=sourceCount+' 张表，'+dates.length+' 个共同期间。'+(excluded.some(Boolean)?'各表未进入全表共同期间的行数依次为 '+excluded.join('、')+'。':'');
  const note=lastAvailable!==to?'最新记录 '+lastAvailable+' 未在各表中同时出现。':'';
  const title=divergent?up[0].name+'上升，'+down[0].name+'下降':metrics.length===1?metrics[0].name+' '+changes[0].description:up.length+' 项上升，'+down.length+' 项下降，'+(changes.length-up.length-down.length)+' 项持平';
  return {kind:'comparison',origin:'table',label:'按你粘贴的表格计算',title:changes.length?title:'仅部分表有可比期间',
   desc:!changes.length?coverage+'以下只列两两对齐结果。':from+' 至 '+to+'，'+coverage+note+(ids.at(-1)-ids.at(-2)>1?'两个时点不连续，不能当作环比。':''),
   summary:!changes.length?links.filter(p=>p.periods>=2).map(p=>[p.left+' 与 '+p.right,p.periods+' 个共同期间']):changes.map(c=>[c.name,c.description]),facts,
   scope:'仅描述已提供的变化。未核实首次可得时间，不能据此判断因果或预测未来。',
   steps:[],analysis:{schema:2,signals,grade:'E0',periods:dates,sourceCount,excluded,unmatched:t.unmatched,metrics,changes,links}};
 }
 function analyze(engine,role,org,dept,text){
  let table;
  try{table=parse(text)}catch(e){return invalid(e.message)}
  if(table){
   const result=compare(table);
   result.evidence=evidence('candidate','仅本次输入，首次可得日未知');
   result.analysis.experiments=explore(table);
   for(const x of result.analysis.experiments){
    if(!x.metrics)continue;
    result.facts.push('按期间回放 '+x.name+'，用 '+x.features.map(f=>f.name+' 滞后 '+f.lag+' 期').join('、')+'。保留末段 '+x.verified+' 次核验，组合平均绝对误差 '+number(x.metrics.combined.mae)+'，最优对照 '+number(x.metrics.combined.mae+x.delta)+'。'+(x.delta>0&&x.stable?'两个分段均改善，仍需核对数据可得日。':'未证明稳定改善。')+'表号不能证明来源独立。');
   }
   result.analysis.replays=[];
   for(const m of table.metrics){
    const pairs=m.series.slice(1).flatMap((r,i)=>r.index===m.series[i].index+1?[[m.series[i].value,r.value]]:[]);
    if(pairs.length<6)continue;
    const metrics=score(pairs.map(v=>v[0]),pairs.map(v=>v[1]));
    result.analysis.replays.push({name:m.name,...metrics});
    result.facts.push(m.name+' 沿用前值的历史对照，共 '+metrics.n+' 对，平均绝对误差 '+number(metrics.mae)+'。未核实当时可得性。');
   }
   return result;
  }
  if(text.length>2000)return {...invalid('请将业务描述缩短到 2000 字以内。表格请保留日期或月份表头。'),title:'请精简描述或保留表头'};
  const result=engine.analyze(role,org,dept,text);
  const origin=result.incomplete||result.state===engine.states.noData||result.state===engine.states.noResult?'incomplete':
   result.kind==='calculation'?'input':result.kind==='replay'?'replay':'reference';
  return {...result,origin,evidence:evidence(origin==='input'?'conditional':origin==='reference'?'external':origin,org+' / '+dept)};
 }
 function evidence(method,scope,charts=[]){
  for(const c of charts)for(const row of c.rows||[]){
   if(!Number.isFinite(row[1]))throw Error('无法核验指标，请核对数值与分母。');
  }
  return {method,scope,version:2,validated:false};
 }
 function score(predicted,actual,policy){
  const n=actual.length;
  if(!n||predicted.length!==n||![...actual,...predicted].every(Number.isFinite))throw Error('预测与实测未配齐');
  let abs=0,squared=0,total=0,tp=0,fp=0,fn=0;
  for(let i=0;i<n;i++){
   const err=predicted[i]-actual[i];
   abs+=Math.abs(err);squared+=err*err;total+=Math.abs(actual[i]);
   if(policy){
    const alert=predicted[i]>=policy.threshold,event=actual[i]>=policy.threshold;
    if(alert&&event)tp++;else if(alert)fp++;else if(event)fn++;
   }
  }
  const out={n,mae:abs/n,rmse:Math.sqrt(squared/n),wape:total?abs/total:null};
  if(policy)Object.assign(out,{tp,fp,fn,precision:tp+fp?tp/(tp+fp):null,recall:tp+fn?tp/(tp+fn):null,
   f1:2*tp+fp+fn?2*tp/(2*tp+fp+fn):null,cost:fp*policy.falseAlarm+fn*policy.miss});
  return out;
 }
const mean=a=>a.reduce((s,n)=>s+n,0)/a.length;
function fit(rows,index,x){
 const avg=mean(rows.map(r=>r.x[index])),y=mean(rows.map(r=>r.y));
 let xx=0,xy=0;
 for(const row of rows){const dx=row.x[index]-avg;xx+=dx*dx;xy+=dx*(row.y-y)}
 return xx?y+(x-avg)*xy/xx:y;
}
function evaluate(target,columns,times,season,now,build,digest){
 const external=columns.filter(m=>m.scope===target.scope&&m.domain!==target.domain&&m.source!==target.source);
 const features=external.flatMap(m=>[1,2,3].map(lag=>({m,lag})));
 const candidates=[],sealed=[];
 const base={name:target.name,scope:target.scope,unit:target.unit,method:'candidate',validated:false,build};
 // Immutable feature snapshots. Training labels are read only as of the fitting cutoff.
 for(const [i,t] of times.entries()){
  const prev=target.get(i-1,t.at),seasonal=target.get(i-season,t.at);
  if(prev===null||seasonal===null)continue;
  candidates.push({i,prev,seasonal,x:features.map(({m,lag})=>m.get(i-lag,t.at))});
 }
 const split=Math.floor(times.length*.6);
 if(split<12||features.length<2)return {...base,reason:'训练期或独立来源不足'};
 const train=candidates.filter(r=>r.i<split).map(r=>({...r,y:target.get(r.i,times[split].at)})).filter(r=>r.y!==null);
 const ranked=features.map(({m,lag},j)=>{
  const rows=train.filter(r=>r.x[j]!==null);
  if(rows.length<10)return null;
  const k=Math.floor(rows.length*.7),test=rows.slice(k);
  const fitRows=rows.slice(0,k).map(r=>({...r,y:target.get(r.i,times[test[0].i].at)})).filter(r=>r.y!==null);
  if(fitRows.length<5)return null;
  return {name:m.name,source:m.source,domain:m.domain,lag,j,loss:mean(test.map(r=>Math.abs(r.y-fit(fitRows,j,r.x[j]))))};
 }).filter(Boolean).sort((a,b)=>a.loss-b.loss);
 const first=ranked[0],second=ranked.find(r=>r.source!==first.source&&r.domain!==first.domain);
 if(!second)return {...base,reason:'未找到两个独立领域及来源的可用特征'};
 const chosen=[first,second],rules={chosen,season,policy:target.policy,split,build,scope:target.scope,target:target.name};
 const models=chosen.map(({j})=>train.filter(r=>r.x[j]!==null));
 const hash=digest({rules,models:models.map((rows,k)=>rows.map(r=>[r.i,r.x[chosen[k].j],r.y]))});
 for(const row of candidates){
  if(row.i<split||chosen.some(f=>row.x[f.j]===null))continue;
  const {i,prev,seasonal}=row,t=times[i];
  const [one,two]=chosen.map(({j},k)=>fit(models[k],j,row.x[j]));
  const own=mean([prev,seasonal]);
  // The rolling challenger may only learn from labels visible before this origin.
  const past=candidates.filter(r=>r.i<i).map(r=>({...r,y:target.get(r.i,t.at)})).filter(r=>r.y!==null);
  const rolling=chosen.map(({j},k)=>{
   const rows=past.filter(r=>r.x[j]!==null);
   return fit(rows.length>=5?rows:models[k],j,row.x[j]);
  });
  const predictions={previous:prev,seasonal,own,one,two,rolling:mean(rolling),combined:(one+two)/2};
  if(!Object.values(predictions).every(Number.isFinite))throw Error('模型数值超出范围');
  const record=t.at===null?{i,period:t.period,leadHours:null,predictions}:{i,at:new Date(t.at).toISOString(),event:new Date(t.event).toISOString(),deadline:t.deadline===null?null:new Date(t.deadline).toISOString(),
   leadHours:t.deadline===null?null:(t.deadline-t.at)/3600000,predictions,model:hash};
  sealed.push({...record,seal:digest(record)});
 }
 // Reveal only after every forecast has been computed. Never select lags on this suffix.
 const revealed=sealed.map(r=>({...r,actual:target.get(r.i,now)})).filter(r=>r.actual!==null);
 const detail={...base,rules,hash,sealed,holdout:times.length-split,excluded:times.length-split-sealed.length,verified:revealed.length};
 if(!revealed.length)return {...detail,reason:'没有可揭盲的结果'};
 const actual=revealed.map(r=>r.actual),metrics={};
 for(const key of Object.keys(sealed[0].predictions))metrics[key]=score(revealed.map(r=>r.predictions[key]),actual,target.policy);
 const controls=['previous','seasonal','own','one','two'];
 const best=Math.min(...controls.map(k=>metrics[k].mae));
 const timing={};
 if(target.policy)for(const key of Object.keys(metrics)){
  const hits=revealed.filter(r=>r.leadHours>0&&r.predictions[key]>=target.policy.threshold&&r.actual>=target.policy.threshold);
  timing[key]={timelyHits:hits.length,meanLeadHours:hits.length?mean(hits.map(r=>r.leadHours)):null};
 }
 const simulated=target.policy?revealed.filter(r=>r.predictions.combined>=target.policy.threshold&&r.actual>=target.policy.threshold&&r.leadHours>0):[];
 // Circular shifts preserve the target distribution; this is a diagnostic, not a significance claim.
 const values=revealed.map(r=>r.predictions.combined);
 let beats=0;
 for(let k=1;k<actual.length;k++)if(score(values,actual.slice(k).concat(actual.slice(0,k))).mae<=metrics.combined.mae)beats++;
 const adjusted=Math.min(1,(beats+1)/actual.length*columns.length);
 const halves=[0,1].map(h=>revealed.slice(h*Math.floor(actual.length/2),h?undefined:Math.floor(actual.length/2)));
 const stable=halves.every(rows=>rows.length>=5&&['previous','seasonal','own','one','two'].every(key=>
  mean(rows.map(r=>Math.abs(r.predictions.combined-r.actual)))<mean(rows.map(r=>Math.abs(r.predictions[key]-r.actual)))));
 return {...detail,metrics,timing,maeImprovement:best-metrics.combined.mae,adjustedShiftRate:adjusted,stable,
  simulatedTimelyHits:simulated.length,simulatedLeadHours:simulated.length?mean(simulated.map(r=>r.leadHours)):null,
  reason:'历史模拟，仅按提交的时间和来源回放，未证明实际可得性与实际收益'};
}

 // Untimestamped paste: keep only exploratory scores. No synthetic release dates, seals or lead time.
 function explore(table){
  if(table.sourceCount<3)return [];
  const keys=table.metrics.flatMap(m=>m.series.map(r=>r.index)),end=Math.max(...keys);
  const start=Math.max(Math.min(...keys),end-255);
  if(end-start<19)return [];
  const season=table.kind==='月'?12:7;
  const times=Array.from({length:end-start+1},(_,i)=>({at:null,deadline:null,period:start+i}));
  const columns=table.metrics.map(m=>{
   const values=new Map(m.series.map(r=>[r.index,r.value]));
   return {name:m.name,source:m.source,domain:m.source,scope:null,unit:m.pct?'%':null,
    get:i=>i<0?null:values.get(start+i)??null};
  });
  return columns.map(t=>{
   const r=evaluate(t,columns,times,season,null,'explore',()=>null);
   return {name:r.name,grade:'E0',features:r.rules?.chosen,verified:r.verified,metrics:r.metrics,
    delta:r.maeImprovement,stable:r.stable,reason:r.metrics?'缺少可得时间，表号不证明来源独立':r.reason};
  });
 }
 const api={analyze,parse,compare,evidence,score,evaluate};
 if(typeof module!=='undefined'&&module.exports)module.exports=api;
 else globalThis.EsuranceInput=api;
})();
