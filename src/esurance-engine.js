'use strict';
(function(){
const fmt=n=>Number(n.toFixed(2)).toLocaleString('zh-CN',{maximumFractionDigits:2});
const money=n=>'¥'+fmt(n);
const sum=a=>a.reduce((s,n)=>s+n,0);
function median(list){
 const sorted=list.slice().sort((a,b)=>a-b),mid=Math.floor(sorted.length/2);
 return (sorted[mid]+sorted[sorted.length-1-mid])/2
}
function missing(fields,why){
 return {state:noData,title:'还缺'+fields.join('、'),desc:why,steps:[['先补充','点击「修改输入」，补上'+fields.join('、')+'。']],facts:['仅采用本次明确填写的事实，未知数量保留为空。'],incomplete:true}
}
function clean(s){
 return s.replace(/(\d)，(?=\d)/g,'$1、').normalize('NFKC').replace(/(\d),(?=\d{3}(?:\D|$))/g,(v,n,pos,full)=>/分别|近\d+周|最近\d+周/.test(full.slice(0,pos).split(/[。；、]/).pop())?v:n).replace(/\s+/g,'').replace(/(\d+(?:\.\d+)?)万(?=[件套人元份袋台箱个单])/g,(_,n)=>String(+n*10000))
}
function number(s,pattern){
 const found=s.match(pattern);return found?Number(found[1]):null
}
function integer(s,keys){
 return number(s,new RegExp('(?:'+keys+')(?:为|有|是|剩余|还有|约|共|:|=|达到|可用|了|合计|只有|剩|大约)*([0-9]+)(?![0-9.])'))
}
function weeks(s){
 return number(s,/(?:还有|剩余|交期为?|周期为?|未来|接下来|距交付|距离交付|限期|需要|在)?(\d+)周(?:内|后|$|[。,.，]|交付|交货|到货|完成)/)??number(s,/(?:还有|剩余|交期为?|周期为?|未来|接下来)(\d+)周/)
}
function series(s,keys){
 const match=s.match(new RegExp('(?:'+keys+')(?:分别|为|是|:|有|了|共|约)*([0-9]+(?:[、,，/](?:[0-9]+)){2,51})'));
 return match?match[1].split(/[、,，/]/).map(Number):[]
}
function weeklyTrend(title,unit,span,label,at,note){
 if(!Number.isSafeInteger(span)||span<1||span>52)return [];
 const weeks=Array.from({length:span+1},(_,i)=>i);
 const values=weeks.map(at);
 if(!values.every(Number.isFinite))return [];
 return [{type:'lines',title,unit,labels:weeks.map(i=>i?i+'周':'当前'),series:[[label,values]],note}];
}
function workload(s){
 const history=series(s,'新增|受理量|办件量|工单量|收件量|来件量|受理');
 const rate=integer(s,'每周新增|周均新增|每周受理量|周均受理');
 const capacity=integer(s,'每周可办结|每周可办|每周能办|每周可处理|每周处理|周处理能力|每周办结|每周能处理');
 const backlog=integer(s,'积压|待办|未办结|待处理');
 const horizon=/下(?:一)?季度|下季/.test(s)?13:number(s,/(?:未来|接下来|后续)(\d+)周/);
 const needs=[];
 if(history.length&&/每天|每日|逐日|近\d+天|近\d+日/.test(s))return missing(['按周汇总的新增记录'],'日新增量与周处理能力需要先统一统计周期。');
 if(!history.length&&rate===null)needs.push('近几周新增量或每周新增量');
 if(capacity===null)needs.push('每周可办件数');
 if(backlog===null)needs.push('当前积压量');
 if(!horizon||horizon>52)needs.push('预测周期（未来 1 至 52 周）');
 if(needs.length)return missing(needs,'要判断积压会扩大还是消退，需要用新增量与同期处理能力逐周相抵。');
 const avg=history.length?sum(history)/history.length:rate;
 const last=history.at(-1)??rate;
 const balance=(n,w=horizon)=>Math.max(0,backlog+Math.ceil(n*w)-capacity*w);
 const end=balance(avg),extra=Math.ceil(end/horizon),peak=history.length?balance(Math.max(...history)):end;
 return {kind:'calculation',risk:end>0,
 cost:{title:end?'先核分流或追加办理名额的成本':'先核现有人员能否按期消化待办',scope:'以本次输入的新增量、办理能力和积压试算。',directions:[['核算依据','办理缺口',end?'期末还差 '+end+' 件，每周需增加约 '+extra+' 个办理名额。请按实际工时、岗位和支援报价核算。':'按当前节奏期末可消化积压。减少排班前需核查高峰周。']],note:'按名额估算，尚无岗位工时和人力单价。'},

 resultCharts:[barChart('每周新增量与办理能力','件',[['预计新增',avg],['可办结',capacity,'muted']]),
 ...weeklyTrend('期末积压推演','件',horizon,'待办',w=>balance(avg,w),'按周均新增与办理能力不变试算')],
 basisCharts:[barChart(horizon+' 周后积压试算','件',[['当前积压',backlog,'muted'],['按平均水平估算',end],...(history.length?[['按最近一周延续',balance(last),'muted']]:[])])],
 title:end?'按当前节奏，'+horizon+' 周后可能积压 '+fmt(end)+' 件':'按当前节奏，期末可消化全部积压',
 desc:'每周预计新增 '+fmt(avg)+' 件，可办 '+capacity+' 件。'+(end?'要在期末清零，平均每周还需约 '+extra+' 个办理名额。':'请按周复核新增量，避免过早抽调人手。'),
 steps:[['本周安排',end?'按事项类别拆开预计积压的 '+end+' 件，先核对可分流的事项。':'先清理现有 '+backlog+' 件待办并检查到期日。'],
 ['留意',peak>end?'若之后每周都达到近期峰值，期末可能积压 '+fmt(peak)+' 件。':'每周新增超过 '+capacity+' 件时，重算支援量。']],
 coordination:[end?'排班负责人在下次排班前向承办科室核实各类事项每周能接手多少件。对方确认后再调整排班。':'承办科室反馈集中受理日期，由排班负责人核对高峰周可用人员。'],
 facts:[...(history.length?['对照 · 若接下来每周都按最近一周 '+last+' 件计算，期末积压 '+balance(last)+' 件。']:[]),'来自本次输入 · '+(history.length?'逐周新增 '+history.join('、')+' 件，采用算术平均。':'按固定周新增量推演。'),'期末积压 = 现有 '+backlog+' + 预计新增 '+Math.ceil(avg*horizon)+' − 可处理 '+capacity*horizon+'，最低为 0。按等工时估算，'+horizon+' 周内的实际节假日和峰值需另核。']}
}
function school(s){
 const classes=integer(s,'计划开设|计划开|开设|共开|启用|现有|开班数|拟开')??number(s,/(\d+)个?班(?:级)?[,。]/);
 const count=integer(s,'每班需|每班配|每班');
 const reuse=integer(s,'复用|可调入|可用桌椅|已有桌椅');
 const cap=integer(s,'每周可供|周产能|每周供货|每周能交');
 const span=weeks(s);
 if(!classes||!count||reuse===null||cap===null||!span)return missing(['总班数、每班套数、已核复用量、每周可供量和剩余周数中缺失的项'],'请写明开班总数和已核实的可复用总量，例如“计划开 60 个班，每班 40 套，复用 700 套，每周可供 200 套，还有 8 周”。');
 const need=Math.max(0,classes*count-reuse),gap=Math.max(0,need-cap*span);
 if(reuse>classes*count)return missing(['本次实际使用的复用数量'],'计入本次的复用套数超过桌椅总需求，请确认可用库存和实际使用量。');
 return {kind:'calculation',
 constraints:{need,weekly:cap,weeks:span,parts:null,per:null,gap},risk:gap>0,
 cost:{title:gap?'先比较跨校调拨与补供的增量费用':'按净采购量复核预算',scope:'来自本次已确认复用量及交期内供货能力的数量试算。',directions:[['核算依据','桌椅缺口',gap?'当前尚差 '+fmt(gap)+' 套。资产岗核调拨运输与检修，采购岗核新增报价，再比较方案。':'现有供货能力覆盖净需求，按已核清单检查重复采购。']],note:'缺运输、检修、采购单价及安装费用，当前无法给出节省金额。'},
 resultCharts:[barChart('交期内供需对比','套',[['需新供',need],['交期内可供',cap*span,'muted'],['数量缺口',gap,'risk']])],
 basisCharts:[barChart('桌椅总需求与复用量','套',[['总需求',classes*count],['已确认复用',reuse,'muted']])],
 title:gap?'按期差 '+fmt(gap)+' 套，先核实跨校调拨':'现有供货能力可覆盖 '+fmt(need)+' 套净需求',
 desc:classes+' 个班共需 '+fmt(classes*count)+' 套，扣除复用量，需新供 '+fmt(need)+' 套。'+span+' 周可供 '+fmt(cap*span)+' 套。',
 steps:[['下一步',gap?'先核实跨校调入量，只扣减已确认的数量，再按剩余缺口调整采购。':'按已确认的复用量复核采购预算。若复用量下降或验收日提前，重算缺口。']],
 coordination:[gap?'资产岗今天向邻校核实能否调出 '+gap+' 套，并确认规格和到校日期。':'资产岗与学校锁定可复用清单。',gap?'采购经办与供货方在排期锁定前核实每周能否增供 '+Math.ceil(gap/span)+' 套，建设方核对可分批进场的时间。':'采购经办与建设方核对教室交付、设备安装与验收日期。'],
 facts:['本次输入 · '+classes+' × '+count+' − '+reuse+' = '+(classes*count-reuse)+' 套，供货能力 '+cap+' × '+span+' 周。只核数量，尚需确认运输安装时间。']}
}
function factory(s){
 const qty=integer(s,'订单量|订单|接单|要交付|需交付|要交|要生产|需生产|计划生产|要做|要卖|订货')??number(s,/(\d+)(?:套|台|件|个)订单/);
 const capacity=integer(s,'每周产能|周产能|每周能做|每周能生产|每周可生产|每周可做|每周生产|每周可供|每周能产|每周产');
 const span=weeks(s);
 const per=number(s,/每(?:套|台|件|个)(?:要用|使用|耗用|需要|用|需|消耗|配|安装)?(\d+)(?:个|只|件|根|块|片|颗|套)/);
 const stock=integer(s,'(?:支架|零件|物料|原料|配件|部件)库存|库存(?:支架|零件|物料|配件)|可用支架|可用零件|现有支架|现有零件')??number(s,/库存(\d+)(?:件|个)(?:支架|零件|配件)/);
 const price=number(s,/(?:单价|进价|每件成本|每个成本|采购价)(?:为|是|:)?(\d+(?:\.\d+)?)/);
 const finishedInput=integer(s,'成品库存|现有成品|库存成品');
 const finished=finishedInput??0;
 const missingFields=[];
 if(qty===null)missingFields.push('订单量');
 if(capacity===null)missingFields.push('每周可用产能');
 if(!span)missingFields.push('距交付还有几周');
 if(missingFields.length)return missing(missingFields,'先核对订单与交期内的有效产能。要进一步计算采购量，请写明每套用几件零件、零件库存和单价。');
 const unit=s.match(/(?:订单量|订单|接单|要交付|需交付|需生产|要生产|要交|计划生产|要做)\D*\d+(套|件|个|台|箱|批)/)?.[1]||'件';
 const need=Math.max(0,qty-finished),gap=Math.max(0,need-capacity*span),spare=Math.max(0,capacity*span-need);
 const known=per>0&&stock!==null;
 const lack=known?Math.max(0,need*per-stock):null;
 const material=known?Math.floor(stock/per):Infinity;
 const possible=Math.min(qty,finished+Math.min(capacity*span,material));
 const parts=known?(lack?'缺 '+fmt(lack)+' 件零件'+(price!==null?'，按输入单价需 '+money(price*lack):'，单价待核'):'账面零件数量可覆盖这批生产'):'物料能否齐套待核';
 return {kind:'calculation',
 constraints:{need,weekly:capacity,weeks:span,parts:known?stock:null,per:known?per:null,gap:qty-possible},
 resultCharts:[barChart('订单与交期内可交量',unit,[['订单总量',qty],['最多可覆盖',possible,'muted'],['未覆盖',qty-possible,'risk']]),
 ...weeklyTrend('逐周交付推演',unit,span,'尚未覆盖',w=>Math.max(0,need-Math.min(capacity*w,material)),(finishedInput===null?'未计成品库存':'已扣成品库存')+' · '+(known?'按现有零件、不补货':'仅按产能，物料待核'))],
 basisCharts:[
  barChart('待生产量与产能',unit,[['待生产',need],['交期内产能',capacity*span,'muted']]),
  ...(known?[barChart('关键零件需求与库存','件',[['所需零件',need*per],['库存',stock,'muted'],['零件缺口',lack,'risk']],{note:price!==null?'按所填单价，缺口估算 '+money(price*lack)+'。':''})]:[])
 ],
 title:gap&&lack?'交期内还差 '+fmt(qty-possible)+unit+'，需要同时核对零件和产能':gap?'产能差 '+fmt(gap)+unit+'，每周需多排约 '+Math.ceil(gap/span)+unit:lack?'生产时间够，先核实 '+fmt(lack)+' 件零件到货':spare?'按当前订单测算，剩余产能 '+fmt(spare)+unit:'按当前订单测算，产能刚好用满',
 desc:span+' 周内，'+(known?'按现有零件与产能':'只按产能')+'最多覆盖订单中的 '+fmt(possible)+unit+'。'+parts+'。',
 steps:[['生产计划',gap?'请车间核实加班或外协能否补足 '+gap+unit+'，对比增产报价和延期成本。':'平均每周安排约 '+Math.ceil(need/span)+unit+'，最后一周按余量收尾。'],
 ['采购',known?(lack?'先扣除已确认按期到厂的合格在途量，再向供应商询价。若产能缺口尚未解决，按已锁定批次分批采购。':'核实零件是否已被其他订单占用，再决定是否追加。'):'补充每套使用几件、零件库存和单价，才能计算应买数量和金额。'],
 ['销售',possible<qty?'接新单前先与客户核实剩余 '+fmt(qty-possible)+unit+'的分批交付窗口。':known?'核对运输和验收安排后再承诺交期。':'先确认物料齐套日，再承诺交付。']],
 facts:['订单 '+qty+(finishedInput===null?'，未提供成品库存，按整单生产核算':'，扣减可用成品 '+finished)+'，待生产 '+need+'。'+span+' 周 × '+capacity+' = '+capacity*span+'。按每周有效产能不变估算。',known?'零件需求 '+need+' × '+per+' = '+need*per+' 件，可用 '+stock+' 件。'+(price!==null?'采购缺口 × '+price+' 元。':'')+'尚未计入损耗及在途。':'当前只据订单和产能估算。']}
}
function diningRecord(text){
 const sales=series(text,'散客人数|散客|晚市销量|历史销量|销量|卖出|售出|到店人数');
 const booked=integer(text,'确认预订|已预订|预订|预定|订座|订餐|已订|已接单|已下单');
 const ready=integer(text,'已备餐|已备料|已备|备了|现有|库存|可用原料|能做');
 const cost=number(text,/(?:每份成本|每份食材成本|单份成本|每份原料成本|单份食材成本|每份|单价)(?:为|是)?(\d+(?:\.\d+)?)元?/);
 const walkOnly=/散客(?:人数)?(?:分别|为|是|:|有|了|共|约)*\d+[、,，/]/.test(text);
 const estimate=sales.length>0&&(!walkOnly||booked!==null);
 const typical=estimate?Math.ceil(median(sales)):null;
 const demand=estimate?(walkOnly?typical+booked:Math.max(typical,booked??0)):booked;
 return {sales,booked,ready,cost,walkOnly,estimate,demand}
}
function restaurant(s){
 const {sales,booked,ready,cost,walkOnly,estimate,demand}=diningRecord(s);
 const fields=[];
 if(!sales.length)fields.push('近几次同类餐次销量分别为 □、□、□ 份');
 if(booked===null)fields.push('本餐已预订 □ 份');
 if(ready===null)fields.push('已备 □ 份');
 if(cost===null)fields.push('每份食材成本 □ 元');
 const template=fields.length?fields.join('，')+'。':null;
 if(demand===null||ready===null||s.includes('□')){
  const needed=[];
  if(!sales.length)needed.push('近几次同类晚市的实际销量');
  if(booked===null)needed.push('本餐确认的预订份数');
  if(ready===null)needed.push('现有食材能做多少份');
  if(!needed.length)needed.push('尚未填完的门店记录');
  return {state:noData,title:'备餐量待核实，先补本店记录',
   desc:'先看这款套餐的预订和备料。补齐'+needed.join('、')+'，就能算出还差多少份。',
   steps:[['先看收银单','找出至少 3 次相似晚市的套餐销量。节假日尽量选同类假期。'],
    ['再看后厨','把能用的原料折成套餐份数。知道每份食材成本后，还能算出追加备料要花多少钱。']],
   facts:['可直接粘贴本店记录。只有预订和已备份数时，可先算履行现有订单至少还差多少份。'],template}
 }
 const gap=demand-ready;
 const remaining=Math.max(0,ready-(booked??0));
 const quantity=Math.max(0,gap);
 const title=estimate?(gap>0?'按同类晚市估算，还差 '+gap+' 份':gap<0?'按同类晚市估算，可能多备 '+(-gap)+' 份':'现有备料刚好覆盖估算需求'):
  gap>0?'仅已确认的预订就还差 '+gap+' 份':'现有备料可覆盖已确认的预订';
 const desc=(estimate?'预计需要 ':'已确认预订 ')+demand+' 份，现有备料可做 '+ready+' 份。'+
  (cost===null?'补充每份食材成本后可核算金额。':gap>0?'补齐所需食材成本约 '+money(quantity*cost)+'。':estimate&&gap<0?'预计余量对应食材成本 '+money(-gap*cost)+'，实际损耗取决于能否留用。':'');
 const firm=Math.max(0,(booked??0)-ready);
 const steps=[['先做什么',booked===null?'先确认本餐已接的订单，避免把已预订套餐重复计入销量。':firm?'先为已确认的订单补齐 '+firm+' 份原料。':'先留出预订的 '+booked+' 份，剩余备料可做 '+remaining+' 份。'],
 ['何时追加',!estimate?'再查同类晚市的销量，估算散客需求。':quantity>firm?'另外 '+(quantity-firm)+' 份属于估算缺口。按实际下单速度和补料时间分批备。':'先消化现有备料，临近补货截止时间再核对新增订单。']];
 const facts=[estimate?'同类晚市'+(walkOnly?'散客量':'总销量')+'为 '+sales.join('、')+'，中位数 '+fmt(median(sales))+'。'+(walkOnly?'散客与预订相加。':'总销量已包含预订，取中位数与已确认订单中的较大值。'):'只核算已确认订单的备料缺口。'];
 if(/(?:预订|预定|订座|散客|到店人数)[^。]{0,20}人/.test(s))facts.push('人数按每人一份估算，拼桌或多人套餐请改填实际份数。');
 if(cost!==null)facts.push('每份食材成本 '+money(cost)+'。');
 return {kind:'calculation',title,desc,steps,facts,template,
  resultCharts:[barChart('本餐需求与备料','份',[[estimate?'估算需备':'已确认预订',demand],['现有备料可做',ready,'muted'],['需要补足',quantity,'risk']],{note:cost!==null&&quantity>0?'按所填成本估算，补齐需要 '+money(quantity*cost)+'。':''})],
  basisCharts:estimate?[barChart('所填同类餐次记录',/散客|到店人数/.test(s)?'人':'份',orderedRows(sales,'次'))]:[]
 }
}
function chainRestaurant(text){
 const names=['甲店','乙店'];
 const template=names.map(name=>name+'：已订 □ 份，库存 □ 份，可调出 □ 份。').join('\n');
 const rows=text.split(/[\n；;。]+/).map(line=>line.trim()).filter(line=>/^[^：:]{1,32}店[：:]/.test(line));
 const stores=rows.map(line=>{
  const [name,...parts]=line.split(/[：:]/);
  const data=clean(parts.join(':'));
  return {name,...diningRecord(data),offer:integer(data,'可调出|能调出')}
 });
 const incomplete=text.includes('□')||stores.length<2||new Set(stores.map(r=>r.name)).size!==stores.length||
  stores.some(r=>r.demand===null||r.ready===null||r.offer===null||r.offer>Math.max(0,r.ready-r.demand)||r.estimate);
 if(incomplete){
  return {state:noData,title:rows.length?'门店记录不完整或有冲突，暂时算不出调货量':'还缺各店的订单、库存和可调出份数',
   desc:'至少填两家店，每店一行，店名要区分。按同一款套餐填写已订份数、库存和可调出份数，可调出量应扣除本店已订餐。',
   steps:[['门店报数','各店扣除已订餐和本店要保留的散客用量，再报可调出份数。没有余量就填 0。'],
    ['总部调货','配送前确认各店用料规格、保质期和到店时间，再比较运费与就近补货成本。']],
   facts:['每店一行，店名后加冒号。至少填写两家门店，库存包含已为订单留出的原料。这里只核算已确认订单。'],template:rows.length&&!text.includes('□')?null:template}
 }
 const shortages=stores.map(r=>Math.max(0,r.demand-r.ready));
 const spare=stores.map(r=>Math.min(r.offer,Math.max(0,r.ready-r.demand)));
 const total=sum(shortages),available=sum(spare),transfer=Math.min(total,available);
 const facts=stores.map((r,i)=>r.name+'已订 '+r.demand+' 份，库存 '+r.ready+' 份，'+(shortages[i]?'缺 '+shortages[i]+' 份':'可调出 '+spare[i]+' 份')+'。');
 const steps=[];
 for(const [i,store] of stores.entries()){
  if(shortages[i])steps.push([store.name,'先补 '+shortages[i]+' 份才能覆盖已订餐。']);
  else if(spare[i]&&total)steps.push([store.name,'最多可调出 '+spare[i]+' 份，等总部确认接收门店和数量。']);
 }
 steps.push(['总部采购',total?'配送确认前按 '+total+' 份缺口询价。确认可按时调入后，扣掉实际调入量再下单。':'已订餐均可覆盖，按新增订单再核算。']);
 facts.push('各店可调出量以申报量和扣除已订餐后的库存余量中较小者为准。按相同原料、同一份量核算，运费与时效待确认。');
 return {kind:'calculation',
 resultCharts:[barChart('本餐各店合计缺口','份',[['现有缺口',total,'risk'],['最多可调入',transfer],['调货及时仍需外购',total-transfer,'muted']],{note:'可调量以各店回报为准，须确认实际到货时间。'})],
 basisCharts:stores.map((store,index)=>barChart(store.name+'报数','份',[['已订',store.demand],['库存',store.ready,'muted'],['可调出',spare[index]]],{max:Math.max(1,...stores.map(store=>Math.max(store.demand,store.ready)))})),
 title:total?'已订餐共缺 '+total+' 份，最多可跨店补 '+transfer+' 份':'各店现有库存均能覆盖已订餐',
  desc:total?(transfer?'若这 '+transfer+' 份都能按时调入，还需外购 '+(total-transfer)+' 份原料。':'各店都没有可调出的余量，仍缺 '+total+' 份原料。'):'当前只核对已订餐，散客需求需按店另算。',steps,facts}
}

function retail(s){
 const hist=series(s,'销量|销售量|售出|卖出|出货量');
 const stock=integer(s,'库存|现货'),incoming=integer(s,'确认在途|在途');
 const period=number(s,/(?:补货周期|到货周期|交期|交货期|到货需|补货需)(?:为|是)?(\d+)周/);
 const price=number(s,/(?:进价|单价|采购价)(?:为|是)?(\d+(?:\.\d+)?)/);
 const missingKeys=[];
 if(hist.length<3||!/(?:近|最近|过去)?(?:\d+|[一二三四五六七八九十几]+)?周(?:的|每周|每期|各周|实际|总)?(?:销量|销售量|售出|卖出|出货量)|(?:销量|销售量|售出|卖出|出货量)(?:按周|逐周)/.test(s))missingKeys.push('至少三周逐周销量');
 if(stock===null)missingKeys.push('现有库存');
 if(!period)missingKeys.push('补货周期（周）');
 if(missingKeys.length)return missing(missingKeys,'请用同一单位写明周销量、库存、补货周期。已确认在途量和进价可一起填写。');
 const timely=incoming!==null&&!/未确认|无法按时|不能按时|推迟|延迟|晚到|不确定/.test(s)&&/按时到|按期到|确认在途|确定到货/.test(s);
 const supply=stock+(timely?incoming:0);
 const typical=median(hist),demand=Math.ceil(typical*period);
 const gap=demand-supply;
 const unit=s.match(/(?:库存|现货)(?:为|有)?\d+(袋|件|箱|瓶|个|套|台|包|斤|吨|盒|份|本|公斤)/)?.[1]||'件';
 const peak=Math.max(0,Math.max(...hist)*period-supply);
 return {kind:'calculation',
 resultCharts:[barChart('补货周期内需求和库存',unit,[['预计需求',demand],['现货',stock],...(timely?[['含确认在途',supply,'muted']]:[]),['总量缺口',Math.max(0,gap),'risk']])],
 basisCharts:[barChart('所填逐周销量',unit,orderedRows(hist,'周'),{note:'周销量中位数 '+fmt(typical)+' '+unit+'。'})],
 title:gap>0?'到货前可能差 '+gap+unit+'，先核实提前补货':stock<demand?'总量依赖在途货物，先核实到货日':'按周销量中位数，现货可覆盖 '+period+' 周',
 desc:'按历史中位数预计售出 '+demand+unit+'，可用 '+supply+unit+'。'+(gap>0&&price!==null?'缺口按进价估算 '+money(gap*price)+'。':gap<0?'预计剩余 '+(-gap)+unit+'。':''),
 steps:[['采购',gap>0?'联系供应商确认能否在第 '+(Math.floor(stock/typical)+1)+' 周前分批到货。普通补货到得太晚时，先核实同城调货。':stock<demand?'现货可能在第 '+(Math.floor(stock/typical)+1)+' 周耗尽，请核实在途货物能否提前到店。':'先核实库存占用，按实际动销再下单。'],
 ['销售',peak?'若维持近期最高周销量，缺口为 '+peak+unit+'。承诺大单前先锁定供应。':stock<Math.max(...hist)*period?'高峰期能否覆盖取决于在途货物到店时间。':'现货能覆盖按近期最高周销量测算的需求。']],
 facts:['对照 · 按最近一周 '+hist.at(-1)+unit+' 延续，预计需 '+hist.at(-1)*period+unit+'。','历史周销量 '+hist.join('、')+'。周中位数 '+typical+' × '+period+' 周，向上取整。','现货 '+stock+'，计入已确认在途 '+(timely?incoming:0)+'。'+(price!==null?'每'+unit+'进价 '+price+' 元。':'')+'按历史销量延续估算，未扣已锁定订单。']}
}
const noResult='没有相关分析结果',noData='没有相关分析数据';
function admissions(i,s){
 if(!i&&/学位|招生人数|入学人数|潮汐学校/.test(s)){
  const pupils=[...s.matchAll(/(?:预计入学人数|预计入学|入学人数|报名人数)(?:为|有|:)?(\d+)人/g)];
  const seats=[...s.matchAll(/(?:可招生学位|可用学位|可提供学位)(?:为|有|:)?(\d+)(?:个|人|席)/g)];
  const record=s.split(/[。?!；;]/).find(line=>/预计入学|入学人数|报名人数/.test(line)&&/可招生学位|可用学位|可提供学位/.test(line));
  if(pupils.length===1&&seats.length===1&&record&&!(record.includes('初中')&&record.includes('高中'))){
   const years=new Set(record.match(/\d{4}年/g)||[]);
   if(years.size>1)return missing(['同一学年的入学人数与可招生学位数'],'两项数据涉及不同年份，请统一到同一学年。');
   const demand=Number(pupils[0][1]),capacity=Number(seats[0][1]),gap=demand-capacity;
   return {kind:'calculation',risk:gap>0,
    resultCharts:[barChart('同学年学位供需','个',[['需求（每人一席）',demand],['可招生学位',capacity,'muted'],['学位缺口',Math.max(0,gap),'risk']])],
    title:gap>0?'按所填人数还缺 '+fmt(gap)+' 个学位':gap===0?'所填学位与人数相等':'按所填人数还余 '+fmt(-gap)+' 个学位',
    desc:'按同一片区、学年和学段核算。预计入学 '+fmt(demand)+' 人，可招生学位 '+fmt(capacity)+' 个。',
    steps:[['核实',gap>0?'招生计划定稿前，核实周边学校还有多少可用学位。':'先核实报名人数与可招生名额的统计范围。']],
    coordination:['招生岗与学校核对可招生名额及师资安排。'],facts:['按本次输入计算单个学年的供需差额。跨学段转换时间需要逐年数据。']};
  }
 }
 return null;
}
function analyze(i,org,dept,text){
 let s=clean(text);
 const ledger=[],notes=[];
 if(/(?:预计入学人数|可招生学位|订单量|订单|计划开|每班)\d+(?:套|件|台|人|个|班)?(?:待确认|尚未确认|未确认|待核实)/.test(s))
  return missing(['已确认的需求量'],'请核实需求后再计算。');
 if(/预计入学人数|可招生学位/.test(s)){
  const scopes=[...s.matchAll(/(?:^|[,。;])([^,。;\d]{1,8}?[区县镇市])(?=预计入学人数|可招生学位)/g)].map(m=>m[1]);
  if(new Set(scopes).size>1||new Set(s.match(/20\d\d年/g)).size>1||new Set(s.match(/小学|初中|高中/g)).size>1)
   return missing(['同片区、同学年、同学段的需求与容量'],'请分开填写不同范围的学位供需。');
 }
 if(/周产能|每周可供|每周生产|每周能做|每班|每套用|每周可生产/.test(s)){
  const revisions=[...s.matchAll(/(?:每周产能|周产能|每周可供|每周生产|每周能做|每周可生产)(已调整为|调整为|已修订为|改为|为|是|:)?(\d+)(套|件|个|台|箱|批)?/g)];
  if(/(?:下周|下月|未来将|预计|计划将|拟将|明年|\d+月\d+日).{0,8}(?:产能|调整为|改为)|(?:产能|每周可供).{0,10}(?:待确认|未确认|拟调|将调整)/.test(s))
   return missing(['各期已确认产能'],'请分开填写当前和未来生效的产能与周数。');
  if(revisions.length>1&&revisions.slice(1).some(m=>!m[1]?.endsWith('为')||m[1]==='为'))
   return missing(['当前有效的周产能'],'多项产能缺少明确修订关系。');
  const unit=s.match(/(?:订单量|订单|接单|要交付|需交付|每班)(?:需|配|为|是|:)?\d+(套|件|个|台|箱|批)/)?.[1];
  const units=[unit,...revisions.map(m=>m[3]),...[...s.matchAll(/(?:现有成品|成品库存|复用|可调入|每)(?:为|是|:)?\d*([套台箱批])/g)].map(m=>m[1])].filter(Boolean);
  if(new Set(units).size>1)return missing(['统一计量单位或换算关系'],'订单、成品和生产能力的单位不一致。');
  for(const m of revisions.slice().reverse()){
   const current=m===revisions.at(-1);
   ledger.unshift({field:'weekly',value:+m[2],unit:m[3]||unit,status:current?'confirmed':'superseded',source:m[0]});
   s=s.slice(0,m.index)+(current?'周产能'+m[2]+(m[3]||''):'')+s.slice(m.index+m[0].length);
  }
  if(revisions.length>1)notes.push('按明确修订后的周产能 '+revisions.at(-1)[2]+' 计算，旧值不累加。');
  const part=s.match(/每(?:套|台|件|个)(?:用|需|使用|消耗|配)?\d+(?:件|个|只|根|块|片|颗)(支架|零件|物料|配件|部件|螺丝|电机)/)?.[1];
  const material=s.match(/(支架|零件|物料|配件|部件|螺丝|电机)库存/)?.[1];
  if(part&&material&&part!==material)return missing(['同一物料的用量与库存'],'每件用量和库存指向不同物料。');
  if(/(?:已|被)?(?:占用|冻结|锁定|预留)(?:了|为|:)?\d+\.\d+|\d+(?:件|套|台)(?:已|被)(?:占用|冻结|锁定)/.test(s))
   return missing(['已扣除占用的净可用量'],'占用数量的单位或归属需要核对。');
  const holds=[...s.matchAll(/(?:占用|冻结|锁定|预留)(?:了|为|:)?(\d+)(件|套|个|台)?/g)];
  const stocks=[...s.matchAll(/(支架库存|零件库存|物料库存|原料库存|配件库存|部件库存|库存支架|库存零件|可用支架|可用零件|现有支架|现有零件|成品库存|现有成品|库存成品|复用|可调入|可用桌椅|已有桌椅)(?:为|是|:|有)?(\d+)(件|套|个|台)?/g)];
  if(holds.length>1||holds.length&&(stocks.length!==1||/可用|已扣|不含|待确认|未确认/.test(s))||new Set(stocks.map(m=>/成品/.test(m[1])?'成品':/复用|调入|桌椅/.test(m[1])?'桌椅':'物料')).size!==stocks.length)
   return missing(['扣除占用及冻结后的净可用量'],'请确认占用范围、重叠和对应物料，避免重复扣减。');
  for(const m of stocks.reverse()){
   const pending=/(?:尚未确认|未核实|待确认|待核实|未确认|预计|拟)$/.test(s.slice(0,m.index))||/^(?:尚未确认|待确认|未确认|未核实|待核实|在途|未到货)/.test(s.slice(m.index+m[0].length));
   const held=Number(holds[0]?.[1]||0),net=pending?0:+m[2]-held;
   if(net<0||holds[0]?.[2]&&m[3]&&holds[0][2]!==m[3])return missing(['同单位的净库存'],'占用量与库存冲突。');
   ledger.push({field:m[1],value:+m[2],unit:m[3],held,net,status:pending?'pending':'confirmed',source:m[0]});
   if(pending||held){
    notes.push(m[1]+m[2]+(pending?' 尚未确认，本次按已确认量 0 计算。':' 扣除不可用量 '+held+'，净可用 '+net+'。'));
    s=s.slice(0,m.index).replace(/(?:未确认|待确认|尚未确认|未核实|预计|拟)$/,'')+m[1]+net+(m[3]||'')+s.slice(m.index+m[0].length).replace(/^(?:尚未确认|待确认|未确认|待核实|未核实)/,'');
   }
  }
 }
 const result=calculate(i,org,dept,text,s);
 for(const entry of ledger)Object.assign(entry,{scope:org,department:dept,event:null,available:null,ingested:null,revised:null});
 if(result.constraints&&Object.values(result.constraints).some(v=>v!==null&&!Number.isSafeInteger(v)))return missing(['可精确核算的整数数量'],'数量超出精确计算范围。');
 return {...result,inputs:ledger,facts:[...notes,...(result.facts||[])]};
}
function calculate(i,org,dept,text,s){
 const identity=org+dept;
 if(/(?:每周可供|周产能|每周产能|每周可办|可调出|已订|已备|库存|订单量|预计入学人数|可招生学位)[:为有]?[0-9]+[.][0-9]+(?:个|人|份|套|台|件)/.test(s))return missing(['整数数量'],'请核对份数、件数或人数，避免把小数截断后计算。');
 if(/[-−]\d|负数/.test(s.replace(/\d{4}-\d{1,2}-\d{1,2}/g,'')))return missing(['可核实的非负数量'],'请分开写明当前数量和变化方向。');
 if(/\d{13,}/.test(s.replace(/A\d{22}/gi,'')))return missing(['有效数量'],'数值超出当前可核算范围，请检查单位和输入。');
 if(/(?:未确认|待确认|尚未确认|未核实|预计可|拟)复用|复用\d+套(?:尚未|未|待)确认/.test(s))return missing(['已核实的复用数量'],'待确认的桌椅还不能计入可用量。');
 if(/订单(?:已)?取消|取消订单|预订(?:已)?取消|取消预订|已取消/.test(s))return missing(['取消后仍有效的数量'],'请按取消后的净订单或净预订量重新填写。');
 const supplied=admissions(i,s);if(supplied)return supplied;
 if(/(?:库存|订单|预订|已备|产能|每班|可调出|待办|积压|销量)(?:为|是|:)?(?:未知|待定|不详|未确认|待确认|不确定)/.test(s)){
  return missing(['已核实的业务数量'],'有关键数量尚未确认，请补齐后再计算。')
 }
 if(!i){
  if(/学位|招生人数|入学人数|潮汐学校/.test(s))return missing(['片区分学年、分学段的入学需求和可招生学位数'],'缺少对应片区的供需记录，暂时算不出增班时间。');
  if(/溶解氧|水质|监测站/.test(s+identity))return missing(['已授权的监测记录与分析模型'],'公开代码不附带监测样本，无法返回历史分析。');
  if(/课桌|桌椅|开班|每班/.test(s))return school(s+identity);
  if(/办件|积压|受理|新增|工单|待办|待处理/.test(s))return workload(s);
  return missing(['可量化的工作记录'],'可按周预测办件积压或核算学校桌椅缺口。当前情况缺少对应的可计算依据。')
 }
 if(/餐厅|餐饮|晚市|午市|堂食|备餐|散客|进店率|套餐/.test(s+identity)){
  const chain=/跨店|各店|连锁|几家店|多家店|门店调货|店间调货/.test(s+identity)||(text.match(/店[：:]/g)||[]).length>=2;
  return chain?chainRestaurant(text):restaurant(s);
 }
 if(/周产能|生产|每套用|每周可供|制造|工厂/.test(s+identity))return factory(s);
 if(/订单/.test(s)&&!/零售|补货|销量/.test(s+identity))return factory(s);
 if(/进价|销量|库存|零售|补货/.test(s+identity))return retail(s);
 return missing(['订单交期、历史销量或到店记录'],'可根据订单与物料核算交付，依据周销量判断补货，或用历史到店量估算备餐。')
}
function barChart(title,unit,rows,options={}){
 return {title,unit,rows,...options};
}
function orderedRows(values,label){
 return values.map((value,index)=>['第 '+(index+1)+' '+label,value]);
}
const engine={states:{noData,noResult},analyze,factory,restaurant,chainRestaurant,retail,workload,barChart,fmt,money};
if(typeof module!=='undefined'&&module.exports)module.exports=engine;
else globalThis.EsuranceEngine=engine;
})();
