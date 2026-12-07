'use strict';
const EsuranceCharts=(()=>{
 const fmt=EsuranceEngine.fmt;
 const el=(tag,cls,text)=>{
  const n=document.createElement(tag);
  if(cls)n.className=cls;
  if(text!==undefined)n.textContent=text;
  return n;
 };
 function plot(c,mini=false){
  const line=c.type==='lines', labels=line?c.labels:c.rows.map(x=>x[0]);
  const series=line?c.series:[['数值',c.rows.map(x=>x[1])]];
  const values=series.flatMap(s=>s[1]);
  const max=c.unit==='%'?100:Math.max(...values,1)*1.1;
  const W=mini?130:420, H=mini?57:174, L=mini?6:line?43:12, R=mini?6:16, T=mini?5:22, B=mini?4:32;
  const width=W-L-R, height=H-T-B, y=v=>T+height*(1-v/max);
  const x=i=>L+(line?i/(labels.length-1):(i+.5)/labels.length)*width;
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 '+W+' '+H);
  svg.setAttribute('role','img');
  svg.setAttribute('aria-label',c.title+' '+labels.map((l,i)=>l+' '+series.map(([k,v])=>k+fmt(v[i])+c.unit).join(' ')).join('，'));
  function add(tag,attrs,txt,parent=svg){
   const n=document.createElementNS(ns,tag);
   for(const [key,value] of Object.entries(attrs))n.setAttribute(key,value);
   if(txt!==undefined)n.textContent=txt;
   parent.append(n);return n;
  }
  if(!mini){
   const step=max<2?max/2:Math.floor(max/2);
   for(const val of [0,step,step*2]){
    add('line',{x1:L,x2:W-R,y1:y(val),y2:y(val),stroke:'#e4ebeb','stroke-dasharray':val?'4 4':'none'});
    if(line)add('text',{x:L-8,y:y(val)+4,'text-anchor':'end'},fmt(val));
   }
   const ticks=Math.min(6,labels.length-1);
   for(let j=0;j<=ticks;j++){
    const i=ticks?Math.round(j*(labels.length-1)/ticks):0;
    add('text',{x:x(i),y:H-8,'text-anchor':'middle'},labels[i]);
   }
  }
  const colors=['var(--main)','#d07127'];
  if(line){
   series.forEach(([name,v],j)=>{
    const points=v.map((a,i)=>x(i)+','+y(a)).join(' ');
    if(!j)add('polygon',{points:L+','+y(0)+' '+points+' '+(W-R)+','+y(0),fill:'var(--main)',opacity:.075});
    add('polyline',{points,fill:'none',stroke:colors[j],'stroke-width':mini?2:3,'stroke-linejoin':'round','stroke-dasharray':j?'6 4':'none'});
    v.forEach((a,i)=>add('circle',{cx:x(i),cy:y(a),r:mini||labels.length>16?2:4,fill:colors[j],stroke:'white','stroke-width':1}));
   });
  }else{
   const w=Math.min(mini?24:66,width/labels.length*.55);
   c.rows.forEach(([k,v,tone],i)=>{
    const bar=add('rect',{x:x(i)-w/2,y:y(v),width:w,height:y(0)-y(v),rx:mini?3:5,fill:tone==='forecast'?'#d07127':'var(--main)',opacity:tone==='muted'?.48:1});
    add('title',{},k+' '+fmt(v)+c.unit,bar);
    if(!mini)add('text',{x:x(i),y:y(v)-8,'text-anchor':'middle',class:'value'},fmt(v)+(c.unit==='%'?'%':''));
   });
  }
  if(mini)return svg;
  const box=el('div','plot');box.append(svg);
  if(line){
   const read=el('div','readout');read.setAttribute('aria-live','polite');
   const marker=add('line',{y1:T,y2:y(0),stroke:'#9eafb4','stroke-dasharray':'3 3'});
   function select(i){
    marker.setAttribute('x1',x(i));marker.setAttribute('x2',x(i));
    read.replaceChildren(el('b','',labels[i]));
    series.forEach(([name,v],j)=>read.append(el('span','series s'+j,name+' '+fmt(v[i]))));
   }
   const half=width/(labels.length-1)/2;
   labels.forEach((l,i)=>{
    const target=add('rect',{x:Math.max(0,x(i)-half),y:0,width:Math.min(W,x(i)+half)-Math.max(0,x(i)-half),height:H,fill:'transparent',tabindex:0,role:'button','aria-label':l+' '+series.map(([k,v])=>k+fmt(v[i])).join(' ')});
    for(const event of ['pointerenter','focus','click'])target.addEventListener(event,()=>select(i));
   });
   select(series.length===2?series[1][1].indexOf(Math.max(...series[1][1])):labels.length-1);
   box.append(read);
  }
  return box;
 }
 function graph(c){
  const figure=el('figure','viz');
  const head=el('figcaption','',c.title);head.append(el('small','',c.unit||''));figure.append(head);
  if(c.type==='timeline'){
   const track=el('div','milestones');
   for(const [date,label] of c.rows){const point=el('div');point.append(el('strong','',date),el('i'),el('span','',label));track.append(point)}
   figure.append(track);
  }else if(c.type==='stack'){
   const track=el('div','stack'),key=el('div','key');
   c.rows.forEach(([k,v],i)=>{
    const part=el('i','tone'+i);part.style.width=v+'%';track.append(part);
    const item=el('span');item.append(el('i','tone'+i),k+' '+fmt(v)+'%');key.append(item);
   });figure.append(track,key);
  }else figure.append(plot(c));
  if(c.note)figure.append(el('small','caption',c.note));
  return figure;
 }
 function render(r){
  const v=r.visual,target=document.getElementById('visualReport');
  target.replaceChildren();
  const intro=el('div','intro');
  intro.append(el('span','tag',v.tag),el('h2','',v.title));
  const numbers=el('div','numbers');
  for(const [k,n,u] of v.metrics){
   const metric=el('div');metric.append(el('small','',k),el('strong','',n),el('span','',u));numbers.append(metric);
  }
  const grid=el('div','graphs');
  for(const [label,c] of [['过往数据',v.history],['未来动态',v.future]]){
   const area=el('section','pane');area.append(el('h3','',label),graph(c));grid.append(area);
  }
  const warning=el('div',r.caseId==='gov-environment'?'signal neutral':'signal');warning.append(el('b','','预警判断'),el('span','',v.alert));
  const work=el('div','work');
  for(const [label,rows,cls] of [['下一步动作',v.actions,'todo'],['协调部门',v.contacts,'owners']]){
   const area=el('section','pane '+cls);area.append(el('h3','',label));
   for(const [k,value] of rows){const row=el('div','task');row.append(el('b','',k),el('span','',value));area.append(row)}
   work.append(area);
  }
  const costs=el('section','pane costs');
  costs.append(el('h3','','成本影响'),el('b','down','可能降低 ↓  '+v.cost[0]),el('b','up','可能增加 ↑  '+v.cost[1]),el('small','',v.cost[2]));
  if(v.extra){if(r.caseId==='biz-dining')document.getElementById('methodDetails').append(graph(v.extra));else costs.append(graph(v.extra))}
  target.append(intro,numbers,warning,grid,work,costs);
  const method=document.getElementById('methodDetails');
  method.append(el('p','',r.snapshot),el('p','',r.forecastMethod),el('p','',r.cost.scope),el('p','',r.cost.note));
  for(const [label,rows] of [['行动说明',r.steps.map(([k,t])=>k+' · '+t)],['协作建议',r.coordination],['成本依据',[...(r.cost.metrics||[]).map(([n,k])=>k+' '+n),...r.cost.directions.map(d=>d.join(' · '))]]]){
   const block=el('div','method');block.append(el('b','',label));for(const row of rows)block.append(el('p','',row));method.append(block);
  }
 }
 return {render,graph};
})();
