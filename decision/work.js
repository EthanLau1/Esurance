'use strict';
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>n==null?'—':n.toLocaleString('zh-CN',{maximumFractionDigits:3});
const date=s=>new Date(s).toLocaleString('zh-CN',{hour12:false});
const names={combined:'联合安排',internal:'仅用内部',stock:'仅用库存'};
let catalog,plans,choice='combined',timer,seq=0,historySeq=0;
const current=()=>$('scenario').value;
function labels(id){
 const [,unit,local,out,parts]=catalog.scenarios[id];
 return ['首期需求（'+unit+'）','次期新增需求','可用存量','期末保留目标','首期'+local+'上限','次期'+local+'上限',parts+'总量','每单位消耗','首期'+out+'上限','次期'+out+'上限',local+'单价（元）',out+'单价（元）','两期预算（元）'];
}
async function api(action,body){
 const res=await fetch('/api/decision/'+action,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
 const value=await res.json();
 if(!res.ok)throw Error(value.error||'请求失败');
 return value;
}
function warn(error){$('notice').hidden=!error;$('notice').textContent=error?.message||''}
function page(id){
 warn(null);
 for(const b of document.querySelectorAll('[data-page]')){
  const on=b.dataset.page===id;b.classList.toggle('active',on);$(b.dataset.page).hidden=!on;
 }
 if(id==='records')history().catch(warn);
 if(id==='system')systemView();
}
function setup(){
 const id=current(),c=catalog.cases.find(c=>c.id===id);
 const [title,unit]=catalog.scenarios[id];
 $('title').textContent=title;
 $('intro').textContent='两期资源安排 · 示例参数，未导入实际订单或部门台账';
 $('fields').innerHTML=labels(id).map((text,i)=>{
  const k=catalog.keys[i],min=k==='per'||k.endsWith('Cost')?1:0;
  return '<label>'+text+'<input required type="number" min="'+min+'" max="'+(k==='budget'?1e12:1e7)+'" name="'+k+'" value="'+c.sample[i]+'"></label>';
 }).join('');
 $('context').innerHTML='<div><b>约束说明</b>两期共享库存、预算和'+catalog.scenarios[id][4]+'。外部供给不消耗内部资源。三个方案为互斥选项。<details><summary>计算边界</summary>每次推演只覆盖一个对象。尚未接入跨批次库存预留、企业系统和审批权限。</details></div><div><b>责任岗位</b>'+c.contacts.map(x=>esc(x[0])).join(' · ')+'<details><summary>各岗位需要确认什么</summary>'+c.contacts.map(([role,task])=>'<p><b>'+esc(role)+'</b>'+esc(task)+'</p>').join('')+'</details></div>';
 choice='combined';recalc();
}
const inputs=()=>Object.fromEntries([...new FormData($('params'))].map(([key,v])=>[key,Number(v)]));
function recalc(){
 const run=++seq;
 clearTimeout(timer);warn(null);plans=null;$('seal').disabled=true;
 if(!$('params').checkValidity()){$('result').textContent='请填写完整的非负整数，单位消耗与单价须大于零。';return}
 $('result').textContent='正在计算…';
 timer=setTimeout(async()=>{
  try{const v=await api('preview',{p:inputs()});if(run===seq){plans=v;draw();$('seal').disabled=false}}
  catch(e){if(run===seq){warn(e);$('result').textContent='未取得方案，无法封存。'}}
 },220);
}
const sum=a=>a[0]+a[1];
function draw(){
 const [,unit,local,out,parts]=catalog.scenarios[current()];
 const p=inputs(),d=p.early+p.late,selected=plans.find(v=>v.mode===choice);
 const bars=plans.map(v=>{
  const stock=Math.min(p.stock,d),made=Math.min(sum(v.make),d-stock);
  const amounts=[stock,made,d-stock-made-v.gap,v.gap];
  return '<div class="barrow"><span>'+names[v.mode]+'</span><div class="bar">'+amounts.map((n,i)=>'<i class="c'+i+'" title="'+fmt(n)+'" style="width:'+n/Math.max(1,d)*100+'%">'+(n/Math.max(1,d)>.1?fmt(n):'')+'</i>').join('')+'</div><span>'+fmt(d-v.gap)+' '+unit+'</span></div>';
 }).join('');
 $('result').innerHTML='<div class="metric"><b>'+fmt(selected.gap)+'</b>'+unit+'<span>'+names[choice]+'的最终缺口<br><small>两期累计需求 '+fmt(d)+' '+unit+'，首期缺口 '+fmt(selected.earlyGap)+' '+unit+'</small></span></div>'+bars+
 '<div class="legend">'+['可用存量',local,out,'未满足'].map((s,i)=>'<span><i class="c'+i+'"></i>'+s+'</span>').join('')+'</div><div class="scroll"><table><thead><tr><th>选择方案</th><th>首期缺口</th><th>最终缺口</th><th>保留量不足</th><th>增量成本（元）</th></tr></thead><tbody>'+
 plans.map(v=>'<tr class="'+(v.mode===choice?'selected':'')+'"><td><label><input type="radio" name="choice" value="'+v.mode+'" '+(v.mode===choice?'checked':'')+'>'+names[v.mode]+'</label></td><td>'+fmt(v.earlyGap)+'</td><td>'+fmt(v.gap)+'</td><td>'+fmt(v.reserveGap)+'</td><td>'+fmt(v.cost)+'</td></tr>').join('')+'</tbody></table></div>'+
 '<p class="note">首期 / 次期　'+local+' '+selected.make.map(fmt).join(' / ')+'，'+out+' '+selected.buy.map(fmt).join(' / ')+'。期末剩余 '+fmt(selected.stock)+' '+unit+'，'+parts+'剩余 '+fmt(selected.remainingParts)+'。</p>'+
 '<small>'+esc(selected.engine)+' · 优先满足首期，再补齐两期需求和期末保留量，最后压低增量成本。允许延期补交。图按存量、内部、外部顺序分摊交付量。</small>';
}
function openSave(){
 const f=$('save').elements;
 f.title.value=$('title').textContent+' · 两期计划';f.source.value='示例假设，未核实实际业务数据';
 f.owner.value=catalog.cases.find(c=>c.id===current()).contacts[0][0];
 f.deadline.value='';$('problem').textContent='';
 $('chosen').textContent=names[choice]+' · 最终缺口 '+fmt(plans.find(x=>x.mode===choice).gap);
 $('modal').showModal();
}
async function save(e){
 e.preventDefault();const button=e.submitter;button.disabled=true;
 try{
  const body=Object.fromEntries(new FormData(e.target));
  await api('create',{...body,deadline:new Date(body.deadline).toISOString(),caseId:current(),choice,p:inputs()});
  $('modal').close();page('records');
 }catch(e){$('problem').textContent=e.message}finally{button.disabled=false}
}
function record(r,all){
 const c=catalog.cases.find(c=>c.id===r.caseId),v=r.plans.find(x=>x.mode===r.choice);
 const fields=labels(r.caseId);
 const versions=all.filter(x=>x.id===r.id);
 const lead=(Date.parse(r.deadline)-Date.parse(r.at))/3600000;
 const impact=r.receipts.at(-1)?.impact;
 const change=impact?'<p>变更涉及 '+impact.objects.map(esc).join('、')+'。缺口变化 '+fmt(impact.gap)+'，成本变化 ¥'+fmt(impact.cost)+'。建议复核岗位　'+impact.roles.map(esc).join('、')+'（未发送）</p>':'';
 const body='<h2>'+esc(r.title)+' · v'+r.rev+'</h2><p>'+esc(c.label)+'　'+esc(r.owner)+'　'+names[r.choice]+'　最终缺口 '+fmt(v.gap)+'　增量成本 ¥'+fmt(v.cost)+'</p>'+
 '<div>首次封存 '+date(r.opened)+'　截止 '+date(r.deadline)+'　'+(r.outcome?'已核验':(lead<0?'本版已过截止时间':'本版封存时距截止 '+lead.toFixed(1)+' 小时'))+'</div><div class="muted">输入来源 · '+esc(r.source)+'</div>'+
 '<details><summary>查看各版输入、回执和结果</summary>'+versions.map(x=>{
  const plan=x.plans.find(p=>p.mode===x.choice),receipt=x.receipts.at(-1);
  return '<p>v'+x.rev+'　'+date(x.at)+'　'+x.event+'　'+esc(plan.engine)+'　缺口 '+fmt(plan.gap)+'　¥'+fmt(plan.cost)+'<br>'+
  (x.event==='回执'?esc(receipt.role)+' · '+esc(receipt.note)+(receipt.key?'　'+fields[catalog.keys.indexOf(receipt.key)]+' '+receipt.before+' → '+receipt.after:'')+(receipt.impact?' · 待复核 '+receipt.impact.roles.map(esc).join('、'):'')+'<br>':'')+
  catalog.keys.map((k,i)=>fields[i]+' '+fmt(x.p[k])).join(' · ')+'<br>内部 '+plan.make.join(' / ')+'　外部 '+plan.buy.join(' / ')+'<br><small>SHA-256 '+esc(x.hash)+'</small></p>';
 }).join('')+'</details>';
 if(r.outcome?.scores){
  const s=r.outcome.scores;
  const explain=(name,x)=>name+(x?' v'+x.rev+' 误差 '+fmt(x.absoluteError)+(x.timely?'':'（已过截止）'):' 无可用记录');
  return body+'<p>实际未满足 '+fmt(r.outcome.actual)+'，'+[explain('首版',s.first),explain('截止前',s.beforeDeadline),explain('末版',s.latest)].join('，')+' · '+esc(r.outcome.note)+'</p>';
 }
 if(r.outcome)return body+'<p>实际未满足 '+fmt(r.outcome.actual)+'，与末版差值 '+fmt(r.outcome.actual-v.gap)+' · '+esc(r.outcome.note)+'</p>';
 return body+change+'<form class="recordForm" data-action="receipt"><select name="role" aria-label="回执岗位">'+c.contacts.map(([role])=>'<option>'+esc(role)+'</option>').join('')+'</select><select name="key" aria-label="修订字段"><option value="">仅记回执</option>'+catalog.keys.map((k,i)=>'<option value="'+k+'">'+fields[i]+'</option>').join('')+'</select><input name="value" aria-label="新值" type="number" min="0" placeholder="新值" hidden><input name="note" required maxlength="500" placeholder="核实内容和依据" aria-label="回执内容"><button class="primary">记录回执</button></form>'+
 '<details><summary>核验结果并结束此记录</summary><form class="recordForm" data-action="outcome"><input type="number" min="0" max="20000000" required name="actual" placeholder="实际最终缺口"><input name="note" required maxlength="500" placeholder="核验依据"><button class="primary">确认并结束</button></form></details>';
}
async function history(){
 const request=++historySeq,rows=await api('history');if(request!==historySeq)return;
 $('ledger').replaceChildren();const seen=new Set();
 if(!rows.length)$('ledger').textContent='暂无记录。请先在方案推演中封存一份方案。';
 for(const r of rows){
  if(seen.has(r.id))continue;seen.add(r.id);
  const el=document.createElement('article');el.innerHTML=record(r,rows);$('ledger').append(el);
  el.onchange=e=>{if(e.target.name==='key'){
   const f=e.target.form.elements;f.value.hidden=!f.key.value;f.value.required=!!f.key.value;f.value.value=r.p[f.key.value]??'';
  }};
  el.onsubmit=async e=>{
   e.preventDefault();const button=e.submitter;button.disabled=true;warn(null);
   const b=Object.fromEntries(new FormData(e.target));
   try{await api(e.target.dataset.action,{...b,id:r.id,rev:r.rev,value:Number(b.value),actual:Number(b.actual)});await history()}
   catch(e){warn(e);button.disabled=false}
  };
 }
}
function systemView(){
 const id=current(),c=catalog.cases.find(x=>x.id===id);
 const [title,unit,inside,outside,parts]=catalog.scenarios[id];
 const edges=c.nodes.filter(n=>n.fields.length).map(n=>[n.label,n.fields,n.next.map(k=>c.nodes.find(x=>x.key===k).label).join('、'),n.role]);
 const p=inputs(),fields=labels(id);
 $('relations').innerHTML='<h2>'+title+' · '+unit+'</h2><p>选择一个对象可返回对应约束。修改后，求解器将重算全部方案。</p>'+
 '<div class="scroll"><table><thead><tr><th>对象</th><th>当前约束</th><th>直接影响</th><th>参考岗位</th></tr></thead><tbody>'+
 edges.map(([name,keys,effect,role])=>'<tr><td>'+name+'</td><td>'+keys.map(k=>'<button class="quiet" data-field="'+k+'">'+fields[catalog.keys.indexOf(k)]+' '+fmt(p[k])+'</button>').join('<br>')+'</td><td>'+effect+'</td><td>'+esc(role)+'</td></tr>').join('')+
 '</tbody></table></div><h3>岗位与协作事项</h3>'+c.contacts.map(([role,task])=>'<p><b>'+esc(role)+'</b>　'+esc(task)+'</p>').join('');
}
async function init(){
 if(new URLSearchParams(location.search).has('standalone'))document.querySelector('header a').remove();
 catalog=await api('catalog');
 $('scenario').innerHTML=catalog.cases.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.label)+'</option>').join('');
 const id=new URLSearchParams(location.search).get('case');
 $('scenario').value=Object.hasOwn(catalog.scenarios,id)?id:'biz-manufacturing';
 $('scenario').onchange=setup;$('reset').onclick=setup;
 $('params').oninput=recalc;$('params').onsubmit=e=>e.preventDefault();
 $('result').onchange=e=>{choice=e.target.value;draw();$('result').querySelector('input:checked').focus()};
 $('relations').onclick=e=>{const k=e.target.dataset.field;if(k){page('plan');$('params').elements[k].focus()}};
 $('seal').onclick=openSave;$('cancel').onclick=()=>$('modal').close();$('save').onsubmit=save;
 $('refresh').onclick=()=>page('records');
 for(const b of document.querySelectorAll('[data-page]'))b.onclick=()=>page(b.dataset.page);
 setup();page('plan');
}
init().catch(warn);
