'use strict';
const $=id=>document.getElementById(id);
const fmt=EsuranceEngine.fmt;
const {noData,noResult}=EsuranceEngine.states;
const profiles=EsuranceProfiles;
let catalog=profiles.catalog;
const modeNames=['gov','biz'];
const drafts=[['','',''],['','','']];
const inputs=['org','dept','today'];
let mode=0;
let requestNumber=0;
let activeRequest=null;
function values(){return inputs.map(id=>$(id).value.trim())}
function setInputs(items){inputs.forEach((id,index)=>$(id).value=items[index]);updateHint()}
function updateHint(){
 $('status').textContent='';
}
function cancelRequest(){
 requestNumber++;
 activeRequest?.abort();
 activeRequest=null;
 $('report').removeAttribute('aria-busy');
}
function edit(){
 $('samples').hidden=!catalog.length;
 document.body.classList.remove('viewing');
 cancelRequest();
 $('report').hidden=true;$('entry').hidden=false;$('question').hidden=false;
 for(const button of $('samples').querySelectorAll('button'))button.setAttribute('aria-pressed','false');
 updateHint();
}
function switchMode(next){
 drafts[mode]=inputs.map(id=>$(id).value);mode=next;cancelRequest();
 document.body.classList.toggle('company',mode===1);
 const bulk=$('bulk-analysis');
 if(bulk){bulk.hidden=location.protocol==='file:';bulk.href='/analysis?mode='+modeNames[mode]}
 $('gov').setAttribute('aria-pressed',mode===0);$('biz').setAttribute('aria-pressed',mode===1);
 $('question').textContent=mode?'你想核对哪项经营安排？':'你想核对哪项工作安排？';
 $('submit').textContent='分析我的输入　→';
 $('orgLabel').textContent=mode?'行业或企业（选填）':'单位（选填）';
 $('deptLabel').textContent=mode?'产品、服务或职责（选填）':'部门或职责（选填）';
 $('org').placeholder=mode?'例如，家具制造、餐饮、物流':'例如，教育局、财政局、生态环境局';
 $('dept').placeholder=mode?'例如，排产采购、门店运营、运力调度':'例如，招生统筹、预算管理、水质监测';
 $('today').placeholder=mode?'例如，订单 1700 套，8 周后交货，周产能 200 套。也可以直接粘贴表格。':'例如，每周新增 130 件，每周可办 100 件，积压 20 件，未来 2 周。也可以直接粘贴表格。';
 $('supported').textContent=mode?'可核算订单与产能、零件缺口、备餐和补货。订单请写明数量、交期和每周产能。':'可核算办件积压、学位和桌椅缺口。算积压请写明每周新增、每周可办、已有积压及周期。';
 renderSamples();
 setInputs(drafts[mode]);edit();
}
function renderSamples(){
 $('samples').hidden=!catalog.length;
 const label=document.createElement('span');label.textContent='查看示例';label.className='demo-label';
 $('samples').replaceChildren(label);
 for(const item of catalog.filter(entry=>entry.role===modeNames[mode])){
  const button=document.createElement('button');
  button.type='button';button.textContent=item.label;button.dataset.caseId=item.id;
  button.setAttribute('aria-pressed','false');
  button.onclick=()=>openCase(item.id);
  $('samples').append(button);
 }
}
async function caseRequest(id,signal){
 if(location.protocol==='file:')return profiles.getCase(id);
 const response=await fetch('/api/cases/'+encodeURIComponent(id),{signal});
 if(!response.ok)throw new Error('服务暂时无法返回分析结果');
 return response.json();
}
async function openCase(id){
 const meta=catalog.find(item=>item.id===id&&item.role===modeNames[mode]);
 if(!meta)return;
 cancelRequest();
 const token=requestNumber;
 activeRequest=new AbortController();
 $('report').hidden=true;$('entry').hidden=false;$('question').hidden=false;
 $('caseQuestion').textContent='';
 $('status').textContent='正在打开示例…';
 try{
  const result=await caseRequest(id,activeRequest.signal);
  if(token!==requestNumber)return;
  show(result,meta.org,meta.dept,true);
  for(const option of $('samples').querySelectorAll('button'))option.setAttribute('aria-pressed',String(option.dataset.caseId===id));
 }catch(error){
  if(error.name!=='AbortError'&&token===requestNumber){
   edit();
   $('status').textContent='示例加载失败，你的输入已保留。';
  }
 }finally{
  if(token===requestNumber)activeRequest=null;
 }
}
function renderCharts(id,charts=[]){
 const target=$(id);
 target.replaceChildren();
 for(const chart of charts){
  if(chart.type==='lines'){
   target.append(EsuranceCharts.graph(chart));
   continue;
  }
  const rows=chart.rows.filter(([,value])=>Number.isFinite(value)&&value>=0);
  if(!rows.length)continue;
  const max=chart.max??Math.max(1,chart.threshold??0,...rows.map(([,value])=>value));
  const figure=document.createElement('figure');
  figure.className='data-chart';
  const title=document.createElement('figcaption');
  title.textContent=chart.title;
  figure.append(title);
  if(chart.threshold!==undefined){
   const key=document.createElement('span');
   key.className='chart-threshold-key';
   key.textContent='虚线 · 判断门槛 '+fmt(chart.threshold)+' '+chart.unit;
   figure.append(key);
  }
  const list=document.createElement('ul');
  list.className='chart-rows';
  for(const [label,value,tone] of rows){
   const row=document.createElement('li');
   row.className='chart-row';
   const name=document.createElement('span');
   name.className='chart-name';
   name.textContent=label;
   const amount=document.createElement('strong');
   amount.className='chart-value';
   amount.textContent=fmt(value)+(chart.unit==='%'?'%':chart.unit?' '+chart.unit:'');
   const track=document.createElement('div');
   track.className='chart-track';
   track.setAttribute('aria-hidden','true');
   const fill=document.createElement('span');
   fill.className='chart-fill'+(tone==='muted'?' muted':tone==='risk'?' risk':'');
   fill.style.width=Math.min(100,100*value/max)+'%';
   track.append(fill);
   if(chart.threshold!==undefined){
    const line=document.createElement('span');
    line.className='chart-threshold';
    line.style.left=(100*chart.threshold/max)+'%';
    track.append(line);
   }
   row.append(name,amount,track);
   list.append(row);
  }
  figure.append(list);
  const footer=document.createElement('div');
  footer.className='chart-footer';
  const start=document.createElement('span'),end=document.createElement('span');
  start.textContent='0';
  end.textContent=fmt(max)+(chart.unit==='%'?'%':chart.unit?' '+chart.unit:'');
  footer.append(start,end);
  figure.append(footer);
  if(chart.note){
   const note=document.createElement('div');
   note.className='chart-note';
   note.textContent=chart.note;
   figure.append(note);
  }
  target.append(figure);
 }
 target.hidden=target.childElementCount===0;
}

function renderDecision(r){
 const summary=$('decisionSummary');
 summary.replaceChildren();summary.hidden=!r.summary;
 for(const [label,body] of r.summary||[]){
  const cell=document.createElement('div'),heading=document.createElement('b'),detail=document.createElement('p');
  heading.textContent=label;detail.textContent=body;cell.append(heading,detail);summary.append(cell);
 }
 const timeline=$('decisionTimeline');
 timeline.replaceChildren();
 timeline.hidden=!r.timeline;
 for(const [time,title,body] of r.timeline||[]){
  const item=document.createElement('li');
  for(const [tag,text] of [['strong',time],['b',title],['p',body]]){
   const element=document.createElement(tag);element.textContent=text;item.append(element);
  }
  timeline.append(item);
 }
 const panel=$('costPanel');
 panel.hidden=!r.cost;
 $('costMetrics').replaceChildren();$('costDirections').replaceChildren();
 $('coordinationNote').hidden=!r.coordination?.length;
 if(!r.cost)return;
 $('costHeadline').textContent=r.cost.title;
 $('costScope').textContent=r.cost.scope;
 for(const [value,label] of r.cost.metrics||[]){
  const cell=document.createElement('div'),number=document.createElement('strong'),name=document.createElement('span');
  number.textContent=value;name.textContent=label;cell.append(number,name);$('costMetrics').append(cell);
 }
 for(const [direction,title,body] of r.cost.directions||[]){
  const row=document.createElement('li'),label=document.createElement('b'),detail=document.createElement('span');
  label.textContent=direction+' · '+title;detail.textContent=body;row.append(label,detail);$('costDirections').append(row);
 }
 $('costNote').textContent=r.cost.note||'';
}

function fillResultList(id,items){
 const list=$(id);
 list.replaceChildren();
 for(const body of items){
  const item=document.createElement('li');
  item.textContent=body;
  list.append(item);
 }
}
function show(r,org,dept,demo=false){
 if(!r.origin||demo!==(r.origin==='sample')||(!demo&&(r.caseId||r.profile||r.visual)))throw Error('结果来源与请求不匹配');
 $('samples').hidden=!demo;
 $('origin').textContent=demo?'示例 · 未使用你的输入':({
  incomplete:'需要补充或核对信息',table:'你的表格',input:'按你的输入计算',reference:'历史记录对照',replay:'历史回放'
 })[r.origin]||'本次查询';
 document.body.classList.add('viewing');
 $('report').classList.toggle('visual',!!r.visual);
 $('standardReport').hidden=!!r.visual;
 $('visualReport').hidden=!r.visual;
 $('methodDetails').replaceChildren();
 $('visualReport').replaceChildren();
 if(r.visual)EsuranceCharts.render(r);
 $('entry').hidden=true;$('question').hidden=true;$('report').hidden=false;
 $('context').textContent=[org,dept].filter(Boolean).join(' · ');
 const government=mode===0;
 const replayed=r.kind==='replay';
 const calculated=r.kind==='calculation';
 const comparison=r.kind==='comparison';
 const unavailable=r.incomplete||r.state===noData||r.state===noResult;
 const answered=!unavailable&&(replayed||calculated||comparison);
 const canAct=answered&&(!comparison||r.showAdvice)&&r.steps?.length>0;
 const hasCoordination=canAct&&(government||r.profile)&&r.coordination?.length>0;
 const outcome=$('outcome');
 const label=$('warningLabel');
 $('report').classList.toggle('government',government);
 $('caseMeta').hidden=!r.profile;
 $('caseQuestion').textContent=r.meta?.question||'';
 $('caseSnapshot').textContent=r.snapshot||'';
 $('historyPanel').hidden=!r.profile;
 $('forecastPanel').hidden=!r.profile;
 $('forecastLabel').textContent=r.forecastLabel||'未来动态';
 $('forecastMethod').textContent=r.forecastMethod||'';
 renderCharts('historyCharts',r.historyCharts);
 renderCharts('forecastCharts',r.forecastCharts);
 $('report').classList.toggle('demo',demo);
 $('edit').textContent=demo?'返回我的输入':'修改输入';
 $('report').classList.toggle('has-answer',answered);
 $('headline').before(outcome);
 outcome.hidden=answered&&!replayed;
 outcome.textContent=answered?(replayed?r.state:''):(r.state===noResult?noResult:noData);
 label.hidden=!answered;
 label.textContent='';
 if(answered){
  if(replayed)label.textContent=government&&r.risk?'预警 · 历史判断回放':'历史判断回放';
  else if(comparison)label.textContent=r.label||'相似日实测分布';
  else label.textContent=government&&r.risk?'预警 · 按输入试算的缺口':'按输入核算';
 }
 $('headline').textContent=r.title;
 $('explain').textContent=r.desc;
 $('nextAction').hidden=!(canAct&&(government||r.profile));
 $('coordination').hidden=!hasCoordination;
 $('actionLabel').textContent=replayed?'当时可采取的动作':comparison?'建议动作':'动作';
 $('coordinationLabel').textContent=replayed?'当时可协调的部门':'部门协调';
 $('actions').hidden=!(canAct&&!government&&!r.profile);
 $('basisLabel').textContent=answered?'判断依据与来源':r.dining?'平台查到的历史背景':'已有记录与适用范围';
 $('evidence').open=false;
 renderDecision(r);
 renderCharts('resultCharts',answered?r.resultCharts:[]);
 if(r.profile)$('forecastMethod').after($('decisionTimeline'));else $('decisionSummary').after($('decisionTimeline'));
 renderCharts('basisCharts',r.visual?[...r.historyCharts,...(r.forecastCharts||[]),...(r.basisCharts||[])]:r.basisCharts);
 $('actions').replaceChildren();
 fillResultList('actionList',canAct&&(government||r.profile)?r.steps.map(([when,body])=>when+'：'+body):[]);
 fillResultList('coordinationList',hasCoordination?r.coordination:[]);
 for(const item of $('coordinationList').children){
  const text=item.textContent;
  const separator=text.indexOf(' → ');
  if(separator<0)continue;
  const role=document.createElement('b'),body=document.createElement('span');
  role.textContent=text.slice(0,separator);
  body.textContent=text.slice(separator+3);
  item.replaceChildren(role,body);
 }
 if(canAct&&!government&&!r.profile){
  for(const [name,body] of r.steps){
   const p=document.createElement('p'),b=document.createElement('b'),span=document.createElement('span');
   b.textContent=name;span.textContent=body;p.append(b,span);$('actions').append(p);
  }
 }
 const addRecords=$('addRecords');
 addRecords.hidden=demo||!r.template;
 addRecords.onclick=r.template?()=>{
  edit();
  const input=$('today');
  if(!input.value.includes('□')){
   const prior=input.value.trim();
   input.value=prior+'\n'+r.template;
  }
  input.focus();
  const slot=input.value.indexOf('□');
  input.setSelectionRange(slot,slot+1);
  updateHint()
 }:null;
 $('basis').replaceChildren();
 for(const line of r.facts){const p=document.createElement('p');p.textContent=line;$('basis').append(p)}
 $('source').replaceChildren();
 for(const [label,path] of r.files||[]){
  const link=document.createElement('a');link.href=path;link.textContent=label;link.target='_blank';$('source').append(link)
 }
 $('evidence').hidden=!r.facts.length&&!r.source&&!r.files?.length&&!r.basisCharts?.length;
 const status=$('status');
 if(r.visual||!answered)status.textContent='';
 else if(replayed)status.textContent='历史回放 · 准确率仅适用于对应批次和判断时点';
 else if(comparison)status.textContent=r.scope||'历史观察 · 仅汇总实际测量值';
 else status.textContent='本次为条件试算，预测准确率尚未验证。';
 window.scrollTo(0,0)
}

$('entry').onsubmit=async event=>{
 event.preventDefault();
 const [org,dept,text]=values();
 cancelRequest();
 if(!text){
  $('status').textContent='请填写具体情况或粘贴数据。公开代码不附带历史案例数据。';
  $('today').focus();return;
 }
 $('status').textContent='正在核对你提供的信息…';
 const token=requestNumber;activeRequest=new AbortController();
 const body={role:modeNames[mode],org,dept,text};
 try{
  let result;
  if(location.protocol==='file:')result=profiles.analyze(mode,org,dept,text);
  else{
   const response=await fetch('/api/analyze',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:activeRequest.signal});
   if(!response.ok)throw new Error(response.status===409?'校验不一致':'分析未完成');
   result=await response.json();
  }
  if(token!==requestNumber)return;
  show(result,org||(mode?'企业查询':'政务查询'),dept);
 }catch(error){
  if(error.name!=='AbortError'&&token===requestNumber)$('status').textContent=error.message==='校验不一致'?'计算结果不一致，已停止输出。请核对原始输入。':'分析未完成，你的输入已保留，请重试。';
 }finally{if(token===requestNumber)activeRequest=null}
};
$('entry').oninput=()=>{cancelRequest();updateHint()};
$('gov').onclick=()=>switchMode(0);$('biz').onclick=()=>switchMode(1);
$('edit').onclick=()=>{edit();$('today').focus()};
$('runtime').textContent=location.protocol==='file:'?'本地演示 · 离线可用':'本地分析服务';
switchMode(0);

if(location.protocol!=='file:'){
 fetch('/api/cases').then(response=>response.json()).then(payload=>{
  if(payload.version!=='code-only-v2'||!payload.cases.every(item=>item.id&&item.label&&item.role))return;
  catalog=payload.cases;
  if(!activeRequest&&$('report').hidden)renderSamples();
 }).catch(()=>{}); // Packaged labels remain available if the catalog request fails.
}
