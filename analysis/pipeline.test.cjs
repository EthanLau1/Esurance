'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DAY,csv,clock,columnId,hash}=require('./data.cjs');
const {open,iso}=require('./db.cjs');
const {analyze,dayShift}=require('./patterns.cjs');
const {putPolicy,evaluateDataset}=require('./alerts.cjs');

function temp(t) {
  const p=fs.mkdtempSync(path.join(os.tmpdir(),'esurance-pipeline-test-'));
  t.after(()=>fs.rmSync(p,{recursive:true,force:true}));
  return p;
}

test('解析 UTF-8 CSV 引号、换行及当地时区的缺失和重叠时刻',async t=>{
  const pathCsv=path.join(temp(t),'quotes.csv');
  fs.writeFileSync(pathCsv,'\uFEFF编号,说明\r\n1,"第一行\r\n第二行"\r\n2,"带,逗号和""引号"""');
  const rows=[];
  for await(const row of csv(pathCsv))rows.push(row);
  assert.deepEqual(rows,[['编号','说明'],['1','第一行\r\n第二行'],['2','带,逗号和"引号"']]);
  const la=clock('America/Los_Angeles');
  assert.equal(la.parse('2025-03-09T02:35:07'),null);
  assert.equal(la.parse('2025-11-02T01:35:07'),null);
  assert.equal(la.parse('2025-02-30T10:00:00'),null);
  assert.equal(iso(la.parse('2025-03-09T09:00:00').at),'2025-03-09T16:00:00.000Z');
});

test('同域领先候选使用真实日历，后到修订不进入更早的历史预测',t=>{
  const store=open(temp(t));t.after(()=>store.db.close());
  const {db}=store;
  const dataset='fixture',space='local';
  db.prepare('INSERT INTO datasets VALUES(?,?,?,?)').run(dataset,space,'合成时序',iso());
  const header=['ID','日期','温度','流量'],schema=columnId(header);
  const maps=[{schema,version:1,rule:{key:'ID',time:'日期',version:'',outcome:'',object:'',timeZone:'UTC',
    count:false,metrics:[{column:'温度',operation:'average',unit:'度'},{column:'流量',operation:'average',unit:'吨'}]}}];
  let seed=773;
  const x=Array.from({length:110},()=>{
    seed=(seed*16807)%2147483647;return Math.round(seed/2147483647*100);
  });
  const insert=(id,i,xValue,stamp)=>{
    const day=dayShift('2025-01-01',i),row=[String(i),day+'T08:00:00Z',String(xValue),String(2*(x[i-1]||0)+20)];
    const digest=hash([id,i]),cells=JSON.stringify(row);
    db.prepare('INSERT INTO sources VALUES(?,?,?,?,?,?)').run(space,digest,id+'.csv',cells.length,stamp,'');
    db.prepare(`INSERT INTO snapshots(id,dataset,source,schema,header,samples,created,accepted,rejected,duplicates)
      VALUES(?,?,?,?,?,?,?,1,0,0)`).run(id,dataset,digest,schema,JSON.stringify(header),'[]',stamp);
    db.prepare('INSERT INTO raw_rows VALUES(?,?,?,?)').run(id,1,hash(cells),cells);
  };
  for(let i=0;i<x.length;i++){
    if(i!==52)insert('day-'+i,i,x[i],dayShift('2025-01-01',i)+'T23:00:00Z');
  }
  const assess=snapshot=>analyze({...store,progress:()=>{}},{space,dataset},store.requireSnapshot(snapshot,dataset),maps,'2025-03-12','fixture-runner');
  const before=assess('day-109');
  const result=before.patterns.find(p=>p.metric==='流量' && p.kind==='lead');
  assert.equal(result?.status,'validated');
  assert.equal(result.lag,1);
  assert(result.values.proposed<Math.min(result.values.previous,result.values.weekly));
  assert(result.validation.every(r=>r.featureAvailableAt<=r.at));
  const amendedDay=78;
  insert('amended',amendedDay,999,dayShift('2025-01-01',115)+'T23:00:00Z');
  const after=assess('amended');
  const target=after.patterns.find(p=>p.metric==='流量'&&p.kind==='lead');
  const originDay=dayShift('2025-01-01',amendedDay+1);
  assert(target?.validation.length>0);
  assert(!target.validation.some(r=>r.at.startsWith(originDay)));
  assert.equal(before.quality.superseded,0);
  assert.equal(after.quality.superseded,1);
  assert(!before.metrics.find(m=>m.label==='温度').points.some(p=>p.day===dayShift('2025-01-01',52)));
});

test('工作台预警卡在行动截止前去重，过期和断报不补发，未获授权接收岗位被拒',t=>{
  const store=open(temp(t));t.after(()=>store.db.close());
  const {db}=store, space='local',dataset='fixture',day=dayShift(iso().slice(0,10),-1);
  const end=Date.parse(day+'T00:00:00Z')+DAY, observed=end-60*60_000, now=end+2*60_000;
  const report={metrics:[{id:'jobs',label:'工单',object:'全部',timeZone:'UTC',unit:'件',latest:{
    day,value:40,observedAt:iso(observed),availableAt:iso(end),evidence:[{snapshotId:'snapshot',record:1,digest:'fixture'}]}}],patterns:[]};
  db.prepare('INSERT INTO datasets VALUES(?,?,?,?)').run(dataset,space,'合成预警策略',iso());
  db.prepare(`INSERT INTO snapshots(id,dataset,source,schema,header,samples,created,accepted,rejected,duplicates)
    VALUES(?,?,?,?,?,?,?,1,0,0)`).run('snapshot',dataset,'source','schema','[]','[]',iso(end));
  db.prepare('INSERT INTO reports VALUES(?,?,?,?,?,?)').run('report',dataset,'snapshot',iso(end),'fixture',JSON.stringify(report));
  const policy={datasetId:dataset,reportId:'report',metricId:'jobs',threshold:40,kind:'observed',direction:'gte',mode:'active',
    recipientRole:'本地值班',confirmed:true,actionMinutes:20,maxAgeMinutes:25,expiresAt:iso(Math.max(now+DAY,Date.now()+DAY))};
  assert.throws(()=>putPolicy(store,space,'forbidden',{...policy,recipientRole:'不存在'}),/授权/);
  putPolicy(store,space,'active',policy);
  putPolicy(store,space,'expired',{...policy,actionMinutes:1});
  putPolicy(store,space,'missing',{...policy,maxAgeMinutes:1});
  putPolicy(store,space,'shadow',{...policy,mode:'shadow'});
  for(const interval of [0,1000,2000])store.transaction(()=>evaluateDataset(store,space,dataset,now+interval));
  const records=db.prepare('SELECT body FROM alerts').all().map(row=>JSON.parse(row.body));
  assert.equal(records.length,4);
  const first=id=>records.find(r=>r.policyId===id);
  assert.equal(first('active').issuedAt,iso(now));
  assert.equal(first('active').state,'active');
  assert.equal(first('expired').state,'expired');assert.equal(first('expired').issuedAt,null);
  assert.equal(first('missing').state,'data_missing');assert.equal(first('missing').issuedAt,null);
  assert.equal(first('shadow').state,'shadow');assert.equal(first('shadow').issuedAt,null);
});
