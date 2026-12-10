'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{spawn}=require('node:child_process');
async function freePort(){const s=http.createServer();await new Promise((ok,bad)=>s.once('error',bad).listen(0,'127.0.0.1',ok));const p=s.address().port;await new Promise(ok=>s.close(ok));return p}
const hash=t=>crypto.createHash('sha256').update(t).digest('hex');
const privatePem=k=>k.export({type:'pkcs8',format:'pem'}),publicPem=k=>k.export({type:'spki',format:'pem'});
test('three independent processes exchange tasks and receipts after a restart',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'esurance-three-'));
 const names=['education','finance','construction'],ports=[];for(const name of names)ports.push(await freePort());
 const pairs=names.map(()=>crypto.generateKeyPairSync('ed25519'));
 const token=names.map(n=>'synthetic-'+n+'-0123456789'),verify='synthetic-verifier-0123456789';
 const principals=[{space:'education',digest:hash(token[0]),write:true,roles:['派发','教育局','学校','人事部门','审批','执行']},
  {space:'education',digest:hash(verify),write:true,roles:['核验']},
  {space:'finance',digest:hash(token[1]),write:true,roles:['派发','财政局']},
  {space:'construction',digest:hash(token[2]),write:true,roles:['派发','建设方']}];
 const rule=(from,to,type,fields,roles)=>({from,to,purpose:'planning',type,fields,roles,until:'2099-01-01T00:00:00Z'});
 const rules=[rule('education','finance','task',['caseId','gap']),rule('education','construction','task',['caseId','gap']),
  rule('finance','education','receipt',['role','status','note'],['财政局']),rule('construction','education','receipt',['role','status','note'],['建设方'])];
 const configs=names.map((space,i)=>({space,department:space,privateKey:privatePem(pairs[i].privateKey),peers:Object.fromEntries(names.flatMap((n,j)=>i===j?[]:[[n,publicPem(pairs[j].publicKey)]])),endpoints:Object.fromEntries(names.flatMap((n,j)=>i===j?[]:[[n,'http://127.0.0.1:'+ports[j]]])),rules}));
 const processes=new Set();
 async function start(i){
  const dir=path.join(root,names[i]);fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'config.json');fs.writeFileSync(file,JSON.stringify(configs[i]),{mode:0o600});
  const p=spawn(process.execPath,['decision/start.cjs'],{cwd:path.join(__dirname,'..'),env:{...process.env,ESURANCE_PORT:String(ports[i]),ESURANCE_STANDALONE:'1',ESURANCE_LOCAL:dir,ESURANCE_PRINCIPALS:JSON.stringify(principals),ESURANCE_EXCHANGE_CONFIG:file},stdio:['ignore','pipe','pipe']});processes.add(p);
  let stdout='',stderr='';p.stderr.on('data',x=>stderr+=x);
  await new Promise((ok,bad)=>{const timer=setTimeout(()=>bad(Error('node startup timed out')),10000);p.stdout.on('data',x=>{stdout+=x;if(stdout.includes('Esurance http')){clearTimeout(timer);ok()}});p.once('exit',code=>{clearTimeout(timer);bad(Error('node exited '+code+' '+stderr))})});return p;
 }
 t.after(()=>{for(const p of processes)p.kill('SIGTERM')});
 const procs=[];for(let i=0;i<3;i++)procs.push(await start(i));
 async function call(i,auth,action,body){const origin='http://127.0.0.1:'+ports[i],options={headers:{authorization:'Bearer '+auth}};
  if(body){options.method='POST';Object.assign(options.headers,{origin,'content-type':'application/json'});options.body=JSON.stringify(body)}
  const res=await fetch(origin+'/api/decision/'+action,options),json=await res.json();assert.equal(res.status,200,JSON.stringify(json));return json}
 const catalog=await call(0,token[0],'catalog'),c=catalog.cases[0],p=Object.fromEntries(catalog.keys.map((k,i)=>[k,c.sample[i]]));
 let record=await call(0,token[0],'create',{caseId:c.id,p,choice:'combined',source:'合成测试',owner:'教育局',title:'三部门测试',deadline:new Date(Date.now()+3600000).toISOString()});
 for(const to of ['finance','construction'])record=await call(0,token[0],'dispatch',{id:record.id,rev:record.rev,requestId:'task-'+to,to,purpose:'planning',fields:['caseId','gap']});
 assert.equal((await call(0,token[0],'exchange/pump',{})).delivered.length,2);
 procs[1].kill('SIGTERM');await new Promise(ok=>procs[1].once('exit',ok));procs[1]=await start(1);
 for(const [i,role] of [[1,'财政局'],[2,'建设方']]){
  const tasks=await call(i,token[i],'exchange/inbox');assert.equal(tasks.length,1);
  await call(i,token[i],'exchange/respond',{from:'education',taskEventId:tasks[0].id,requestId:'reply-'+names[i],role,status:'confirmed',note:'合成测试已确认'});
  assert.equal((await call(i,token[i],'exchange/pump',{})).delivered.length,1);
 }
 record=(await call(0,token[0],'history'))[0];assert.equal(record.workflow.confirmations['财政局'].department,'finance');assert.equal(record.workflow.confirmations['建设方'].department,'construction');
 for(const role of ['教育局','学校','人事部门'])record=await call(0,token[0],'receipt',{id:record.id,rev:record.rev,role,status:'confirmed',note:'合成测试'});
 record=await call(0,token[0],'approve',{id:record.id,rev:record.rev,evidence:'测试批准'});
 record=await call(0,token[0],'execute',{id:record.id,rev:record.rev,evidence:'测试执行'});
 record=await call(0,verify,'outcome',{id:record.id,rev:record.rev,actual:0,note:'测试核验',evidence:'测试凭证'});
 assert.equal(record.workflow.status,'已核验');
});
