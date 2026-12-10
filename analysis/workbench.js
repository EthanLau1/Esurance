'use strict';

const by=id=>document.getElementById(id);
const el=(tag,text,cls)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(cls)node.className=cls;
  return node;
};
const statusLabels={queued:'等待处理',running:'处理中',succeeded:'完成',failed:'失败'};
const resultLabels={historical:'历史观察',candidate:'历史候选',validated:'通过时间留出',not_confirmed:'未通过时间留出'};
const alertLabels={active:'工作台提醒',shadow:'试运行',waiting:'等待数据',data_missing:'数据断报或过期',
  suppressed:'证据或配置不足',expired:'已过处置期限',resolved:'已解除',withdrawn:'已撤回',superseded:'策略已更新'};
const runId=()=>crypto.randomUUID();
let token='', selected=null, report=null, selectedMetric=null, revision=0, latestDataset=null, tables=[], locked=false;
const jobs=new Map();
const initialQuery=new URLSearchParams(location.search);
const nowTheme=initialQuery.get('mode')==='biz'?'biz':'gov';
function theme(name){
  document.body.dataset.theme=name;
  document.querySelectorAll('button[data-theme]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.theme===name)));
}
theme(nowTheme);
document.querySelectorAll('button[data-theme]').forEach(b=>b.onclick=()=>theme(b.dataset.theme));

function notice(text,error=false){
  by('notice').textContent=text;
  by('notice').dataset.error=String(error);
}
async function api(resource,options={}){
  const {method='GET',body,raw=false,key}=options,headers={};
  if(token)headers.Authorization='Bearer '+token;
  if(key)headers['Idempotency-Key']=key;
  if(body!==undefined)headers['Content-Type']=raw?'text/csv':'application/json';
  const response=await fetch('/api/v1/'+resource,{method,headers,body:raw?body:body===undefined?undefined:JSON.stringify(body)});
  const result=await response.json();
  if(response.status===401){by('identity').hidden=false;by('identity').open=true;}
  if(!response.ok)throw Error(result.error||'操作失败');
  return result;
}
const get=resource=>api(resource);
const send=(resource,body,method='POST',key)=>api(resource,{method,body,key});
const textTime=t=>t?new Date(t).toLocaleString():'待确认';
const num=n=>typeof n==='number'?n.toLocaleString('zh-CN',{maximumFractionDigits:3}):'—';
function options(control,items,chosen){
  control.replaceChildren(...items.map(([value,label])=>{
    const option=el('option',label);option.value=value;option.selected=value===chosen;return option;
  }));
}
async function datasets(preferred=selected,render=true){
  const data=await get('datasets');
  const chosen=data.datasets.find(d=>d.id===preferred);
  options(by('datasets'),[['','新建数据集'],...data.datasets.map(d=>[d.id,d.name])],chosen?.id||'');
  if(render)await changeDataset(chosen||null);
  return chosen;
}
async function changeDataset(data){
  const rev=++revision;
  selected=data?.id||null;latestDataset=data;
  by('name-label').hidden=!!selected;
  by('dataset-name').required=!selected;
  by('dataset-count').hidden=!data?.snapshotId;
  by('dataset-count').textContent=data?.snapshotId?'最新批次 '+num(data.accepted)+' 条':'';
  by('mapping').hidden=!data?.snapshotId;
  by('analysis').hidden=!data?.snapshotId;
  by('monitor').hidden=!data?.snapshotId;
  by('feed').hidden=!selected;
  by('mapping').querySelector('#map-tables').replaceChildren();
  by('report-meta').textContent='';
  by('plot').replaceChildren(); by('patterns').replaceChildren(); by('alerts').replaceChildren();
  by('metric-label').hidden=true;by('more').hidden=true;by('policy').hidden=true;
  report=null;selectedMetric=null;tables=[];
  if(!selected)return;
  const feed=get('datasets/'+data.id+'/feed');
  const mapping=data.snapshotId?get('datasets/'+data.id+'/mapping?snapshotId='+data.snapshotId):Promise.resolve(null);
  const [f,m]=await Promise.all([feed,mapping]);
  if(rev!==revision)return;
  showFeed(f);
  if(m)showMapping(m);
  if(data.reportId)await showReport(data.reportId,1,rev);
  if(rev===revision && data.snapshotId)await alerts();
}
function showFeed(f){
  by('enable-feed').textContent=f.enabled?'停止读取':'开启读取';
  by('enable-feed').dataset.enabled=String(f.enabled);
  by('feed-dir').textContent=f.enabled?f.directory:'';
}
function field(label,control){
  const node=el('label');node.append(label,control);return node;
}
function targetTable(headers,rows){
  const wrap=el('div',undefined,'details-table'),table=el('table');
  const head=el('tr');for(const name of headers)head.append(el('th',name));
  const thead=el('thead');thead.append(head);table.append(thead);
  const tbody=el('tbody');
  for(const row of rows){const tr=el('tr');for(const value of row)tr.append(el('td',String(value??'')));tbody.append(tr);}
  table.append(tbody);wrap.append(table);return wrap;
}
function showMapping(result){
  tables=result.tables||[result];
  const ok=tables.every(t=>t.mappingStatus==='confirmed');
  by('map-status').textContent=ok?'已确认':'待确认';
  by('run').disabled=!ok || locked;
  by('map-tables').replaceChildren(...tables.map(mapEditor));
}
function mapEditor(table){
  const m=table.mapping, section=el('details',undefined,'mapping-block');
  section.open=table.mappingStatus!=='confirmed';
  const summary=el('summary', (table.header.slice(0,3).join('、'))+' · '+(table.mappingVersion?'映射 v'+table.mappingVersion:'待确认'));
  section.append(summary);
  const form=el('form'),fields=el('div',undefined,'fields'),inputs={};
  for(const [key,label] of [['key','事件主键'],['time','事件时间'],['version','业务修改时间'],['outcome','关闭时间'],['object','分析对象']]){
    const select=el('select');
    options(select,[['',key==='object'?'整表':key==='key'?'按整行识别重复':'请选择'],...table.header.map(x=>[x,x])],m[key]||'');
    select.required=key==='time';
    inputs[key]=select;fields.append(field(label,select));
  }
  if(m.objectSuggestion && !m.object)fields.append(el('p','可选对象列 · '+m.objectSuggestion,'quiet'));
  const tz=el('input');tz.value=m.timeZone||'';tz.placeholder='如 Asia/Shanghai';tz.required=true;
  fields.append(field('数据使用的 IANA 时区',tz));
  const count=el('input');count.type='checkbox';count.checked=m.count!==false;
  const flag=field('统计记录数',count);flag.className='toggle';fields.append(flag);
  const metricList=el('div');
  function insertMetric(item={}){
    const row=el('div',undefined,'metric-row');
    const column=el('select');column.setAttribute('aria-label','指标列');
    options(column,[['','请选择指标'],...table.header.map(n=>[n,n])],item.column);column.required=true;
    const operation=el('select');operation.setAttribute('aria-label','汇总方式');
    options(operation,[['average','日均值'],['sum','日合计']],item.operation||'average');
    const unit=el('input');unit.placeholder='单位';unit.setAttribute('aria-label','单位');unit.required=true;unit.value=item.unit||'';
    const remove=el('button','移除','outline');remove.type='button';remove.onclick=()=>row.remove();
    row.append(column,operation,unit,remove);metricList.append(row);
  }
  for(const item of m.metrics)insertMetric(item);
  const add=el('button','添加数值指标','outline');add.type='button';add.onclick=()=>insertMetric();
  const save=el('button','确认字段','action');save.type='submit';
  const bar=el('div',undefined,'bar');bar.append(add,save);
  const sample=el('details');sample.append(el('summary','查看原始字段样本'),targetTable(table.header,table.samples));
  form.append(fields,metricList,bar);
  form.onsubmit=async event=>{
    event.preventDefault();
    const datasetId=selected;
    try{
      const mapping=Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value]));
      mapping.timeZone=tz.value.trim();mapping.count=count.checked;
      mapping.metrics=[...metricList.children].map(row=>{
        const [column,operation,unit]=row.children;return {column:column.value,operation:operation.value,unit:unit.value};
      });
      await send('datasets/'+datasetId+'/mapping',{snapshotId:table.snapshotId,mappingVersion:table.mappingVersion,mapping},'PUT');
      if(selected===datasetId){
        const updated=await get('datasets/'+datasetId+'/mapping?snapshotId='+latestDataset.snapshotId);
        if(selected===datasetId)showMapping(updated);
        notice('字段已确认');
      }
    }catch(e){notice(e.message,true);}
  };
  section.append(form,sample);return section;
}

function evidenceBlock(items,datasetId){
  const box=el('div',undefined,'evidence'),output=el('pre');
  for(const entry of items){
    const button=el('button','查看原始记录 '+entry.record,'outline');button.type='button';
    button.onclick=async ()=>{
      try{
        const raw=await get('evidence?'+new URLSearchParams({datasetId,snapshotId:entry.snapshotId,record:entry.record}));
        output.textContent=raw.source.name+' · '+raw.source.sha256+'\n'+raw.header.map((k,i)=>k+'  '+raw.values[i]).join('\n');
        if(raw.source.url){
          let sourceUrl;
          try{sourceUrl=new URL(raw.source.url);}catch{}
          if(sourceUrl&&['https:','http:'].includes(sourceUrl.protocol)){
            const link=el('a','打开数据来源');link.href=sourceUrl.href;link.target='_blank';link.rel='noopener noreferrer';box.append(link);
          }
        }
      }catch(e){output.textContent=e.message;}
    };
    box.append(button);
  }
  box.append(output);return box;
}
function draw(metric){
  const plot=by('plot');plot.replaceChildren();
  if(!metric?.points?.length){plot.append(el('p','没有可绘制的完整期间','quiet'));return;}
  const points=metric.points.slice(-28);
  const consecutive=points.every((p,i)=>i===0||Date.parse(p.day)-Date.parse(points[i-1].day)===86400000);
  if(points.length>1&&consecutive&&points.every(p=>p.value>=0)){
    plot.append(EsuranceCharts.graph({type:'lines',title:metric.label+' · '+metric.object,unit:metric.unit,
      labels:points.map(p=>p.day.slice(5)),series:[[metric.label,points.map(p=>p.value)]]}));
  }else{
    const chart=el('div',undefined,'viz'),max=Math.max(1,...points.map(p=>Math.abs(p.value)));
    for(const p of points){
      const row=el('div',undefined,'chart-bar'),fill=el('i');
      fill.style.width=(Math.abs(p.value)/max*45)+'%';
      row.append(el('time',p.day),fill,el('span',num(p.value)+' '+metric.unit));chart.append(row);
    }
    plot.append(chart);
  }
}
function present(item,datasetId){
  const box=el('div',undefined,'result');
  box.append(el('span',resultLabels[item.status]||'历史观察','pill'),el('h3',item.metric+' · '+item.label),
    el('p',item.object+' · '+item.window.first+' 至 '+item.window.last+' · '+item.window.days+' 个观测日'),
    el('p',item.method,'quiet'));
  const titles={before:'此前日均',after:'近期日均',delta:'变化',value:'观测值',expected:'基线',
    n:'共同评分日',previous:'前值误差',weekly:'周同期误差',proposed:'候选误差',commonAvailableRows:'有时点证据的共同日'};
  box.append(el('p',Object.entries(item.values).map(([k,v])=>(titles[k]||k)+' '+num(v)).join(' · ')));
  if(item.windowCount)box.append(el('p','历史扫描命中 '+item.windowCount+' 个窗口，展示最近一次。','quiet'));
  if(item.chart?.length){
    const chart=el('button','查看该段图表','outline');chart.type='button';
    chart.onclick=()=>{draw({label:item.metric,object:item.object,unit:item.unit,points:item.chart});by('plot').scrollIntoView({block:'nearest'});};
    box.append(chart);
  }
  if(item.status==='candidate')box.append(el('p','原始数据可得时点尚不足以支持正式预警。','quiet'));
  if(item.evidence.length){
    const details=el('details');details.append(el('summary','查看判断依据'),evidenceBlock(item.evidence,datasetId));box.append(details);
  }
  return box;
}
async function showReport(id,page=1,rev=revision){
  const datasetId=selected;
  const query=new URLSearchParams({page:String(page)});
  if(selectedMetric)query.set('metric',selectedMetric);
  const data=await get('reports/'+id+'?'+query);
  if(rev!==revision||datasetId!==selected)return;
  report=data;
  if(page===1){
    const labels={no_data:'没有相关分析数据',no_result:'没有相关分析结果',discovered:'本次已完成规律扫描'};
    by('report-meta').textContent=(labels[data.status]||'本次扫描完成')+' · '+num(data.quality.effectiveRows)+' 条可用记录 · '+data.patternCount+' 项发现';
    if(data.scopeNote)by('report-meta').append(el('br'),data.scopeNote);
    const entries=data.metrics.map(m=>[m.id,m.object+' · '+m.label+'（'+m.unit+'）']);
    selectedMetric=data.chart?.id||null;
    options(by('metrics'),entries,selectedMetric);
    options(by('policy-metric'),entries,by('policy-metric').value||selectedMetric);
    by('metric-label').hidden=!entries.length;by('policy').hidden=!entries.length;
    draw(data.chart);by('patterns').replaceChildren();
  }
  by('patterns').append(...data.patterns.map(p=>present(p,datasetId)));
  by('more').hidden=data.patternCount<=page*30;
}
function jobsView(){
  by('jobs').replaceChildren(...[...jobs.values()].slice(-12).reverse().map(j=>{
    const row=el('div',undefined,'job bar');
    const type=j.kind==='analysis'?'规律分析':'数据导入';
    const stage={ingest:'已读取',project:'核对版本',aggregate:'按日汇总',scan:'扫描指标'}[j.progress?.stage];
    row.append(el('b',type+' · '+statusLabels[j.status]));
    if(stage)row.append(el('span',stage+' '+num(j.progress.processedRows)+(j.progress.totalRows?' / '+num(j.progress.totalRows):'') ,'quiet'));
    if(j.error)row.append(el('span',j.error.message,'quiet'));
    if(j.retryable){
      const retry=el('button','继续任务','outline');retry.onclick=async()=>{
        try{const next=await send('jobs/'+j.jobId+'/retry',{},'POST',runId());await watch(next);await datasets(j.datasetId);}
        catch(e){notice(e.message,true);}
      };row.append(retry);
    }
    return row;
  }));
}
async function watch(job){
  jobs.set(job.jobId,job);jobsView();
  if(job.status==='failed')throw Error(job.error?.message||'后台任务失败');
  if(job.status==='succeeded')return job.result;
  await new Promise(resolve=>setTimeout(resolve,700));
  return watch(await get('jobs/'+job.jobId));
}
async function alerts(){
  if(!selected)return;
  const datasetId=selected;
  const result=await get('alerts?datasetId='+datasetId);
  if(datasetId!==selected)return;
  const boxes=result.alerts.map(a=>{
    const node=el('div',undefined,'alert');node.dataset.state=a.state;
    node.append(el('span',alertLabels[a.state]||a.state,'pill'),el('h3',a.label||'预警检查'),
      el('p',a.reason),el('p',[a.recipientRole,'最晚处置 '+textTime(a.actionDeadlineAt),a.issuedAt?'发出 '+textTime(a.issuedAt):''].filter(Boolean).join(' · '),'quiet'));
    if(a.value!==null)node.append(el('p','判断值 '+num(a.value)+' · 阈值 '+num(a.threshold)+' '+a.unit));
    if(a.evidence?.length){const d=el('details');d.append(el('summary','查看证据'),evidenceBlock(a.evidence,datasetId));node.append(d);}
    return node;
  });
  by('alerts').replaceChildren(...(boxes.length?boxes:[el('p','暂无预警记录','quiet')]));
  by('policy-form').dataset.version=String(result.policies.find(p=>p.id==='ui-'+datasetId)?.policyVersion||0);
}
by('auth-form').onsubmit=async e=>{e.preventDefault();token=by('token').value;by('token').value='';
  try{await datasets();by('identity').open=false;notice('已连接工作区');}catch(err){notice(err.message,true);}
};
by('datasets').onchange=async e=>{try{await datasets(e.target.value);}catch(err){notice(err.message,true);}};
by('refresh').onclick=async()=>{try{await datasets();}catch(err){notice(err.message,true);}};
by('enable-feed').onclick=async()=>{try{showFeed(await send('datasets/'+selected+'/feed',{enabled:by('enable-feed').dataset.enabled!=='true'},'PUT'));}catch(err){notice(err.message,true);}};
by('upload').onsubmit=async e=>{
  e.preventDefault();
  if(locked)return;
  const button=e.submitter;
  const files=[...by('files').files],name=by('dataset-name').value.trim();
  const url=by('source-url').value;
  let datasetId=selected;locked=true;button.disabled=true;
  try{
    for(const file of files){
      notice('正在接收 '+file.name);
      const query=new URLSearchParams({name:file.name});if(url)query.set('source',url);
      const source=await api('sources?'+query,{method:'POST',body:file,raw:true});
      const task=await send('import-jobs',{datasetId,name,sourceRef:source.sourceRef,sha256:source.sha256},'POST',runId());
      datasetId=task.datasetId;
      await watch(task);
    }
    by('files').value='';
    notice('导入完成，请确认字段');
  }catch(err){notice(err.message,true);}
  finally{
    locked=false;button.disabled=false;
    if(datasetId){try{await datasets(datasetId);}catch(err){notice(err.message,true);}}
  }
};
by('run').onclick=async()=>{
  if(locked||!latestDataset||!tables.every(t=>t.mappingVersion))return;
  const datasetId=selected;
  const version=tables.find(t=>t.snapshotId===latestDataset.snapshotId)?.mappingVersion;
  const rev=revision;
  locked=true;by('run').disabled=true;
  try{
    notice('已提交后台分析');
    const task=await send('analysis-jobs',{datasetId,snapshotId:latestDataset.snapshotId,mappingVersion:version,holdoutFrom:by('holdout').value||null},'POST',runId());
    const out=await watch(task);
    if(selected===datasetId){await showReport(out.reportId,1,rev);await alerts();notice('扫描完成');}
  }catch(err){notice(err.message,true);}
  finally{locked=false;by('run').disabled=!tables.every(t=>t.mappingVersion);}
};
by('metrics').onchange=async e=>{selectedMetric=e.target.value;if(report)try{await showReport(report.reportId);}catch(err){notice(err.message,true);}};
by('more').onclick=async()=>{if(report)try{await showReport(report.reportId,report.page+1);}catch(err){notice(err.message,true);}};
by('refresh-alerts').onclick=()=>alerts().catch(e=>notice(e.message,true));
by('policy-mode').onchange=()=>{const active=by('policy-mode').value==='active';by('confirm-label').hidden=!active;by('confirmed').required=active;};
by('policy-form').onsubmit=async e=>{
  e.preventDefault();if(!selected||!report)return;
  try{
    await send('alert-policies/ui-'+selected,{datasetId:selected,reportId:report.reportId,metricId:by('policy-metric').value,
      threshold:Number(by('threshold').value),direction:by('direction').value,kind:by('policy-kind').value,
      actionMinutes:Number(by('action-minutes').value),maxAgeMinutes:Number(by('max-age').value),recipientRole:by('recipient').value.trim(),
      expiresAt:new Date(by('expires').value).toISOString(),mode:by('policy-mode').value,confirmed:by('confirmed').checked,
      policyVersion:Number(e.target.dataset.version||0)},'PUT');
    notice('策略已保存，后台将重新核对');
    await alerts();
  }catch(err){notice(err.message,true);}
};
datasets(initialQuery.get('dataset')).catch(e=>notice(e.message,true));
setInterval(async()=>{
  if(!selected||locked)return;
  try{
    const latest=(await get('datasets')).datasets.find(d=>d.id===selected);
    if(latest&&(latest.snapshotId!==latestDataset?.snapshotId||latest.reportId&&latest.reportId!==report?.reportId)){
      const editing=by('map-tables').contains(document.activeElement)||by('policy-form').contains(document.activeElement);
      if(!editing)await changeDataset(latest);
    }else if(!by('monitor').hidden)await alerts();
  }catch{}
},6000);
