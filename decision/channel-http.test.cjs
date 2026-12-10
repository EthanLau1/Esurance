'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'department-http-'));process.env.ESURANCE_LOCAL=root;
const tokenA='education-test-token-123456789',tokenB='finance-test-token-123456789';
const principal=(token,space)=>({digest:crypto.createHash('sha256').update(token).digest('hex'),space,roles:['派发','财政局','教育局','学校','建设方','人事部门','资源管理','审批','执行'],write:true});
process.env.ESURANCE_PRINCIPALS=JSON.stringify([principal(tokenA,'education'),principal(tokenB,'finance')]);
test('two nodes exchange an authorized task over HTTP and deduplicate retries',async t=>{
 let handleA,handleB;
 const aServer=http.createServer((req,res)=>handleA(req,res,new URL(req.url,'http://localhost').pathname));
 const bServer=http.createServer((req,res)=>handleB(req,res,new URL(req.url,'http://localhost').pathname));
 await Promise.all([new Promise((ok,bad)=>aServer.once('error',bad).listen(0,'127.0.0.1',ok)),new Promise((ok,bad)=>bServer.once('error',bad).listen(0,'127.0.0.1',ok))]);
 t.after(()=>{aServer.close();bServer.close()});
 const pa=aServer.address().port,pb=bServer.address().port,a=crypto.generateKeyPairSync('ed25519'),b=crypto.generateKeyPairSync('ed25519');
 const rules=[{from:'education',to:'finance',purpose:'planning',type:'task',fields:['gap','caseId'],until:'2099-01-01T00:00:00Z'},{from:'finance',to:'education',purpose:'planning',type:'receipt',fields:['role','status','note'],roles:['财政局'],until:'2099-01-01T00:00:00Z'},{from:'education',to:'finance',purpose:'planning',type:'reservation',fields:['resource','unit','amount','start','end','expires'],until:'2099-01-01T00:00:00Z'},{from:'education',to:'finance',purpose:'planning',type:'reservation_action',fields:['reservationId','operation'],until:'2099-01-01T00:00:00Z'}];
 const router=require('./http.cjs').router;
 handleA=router(pa,null,{space:'education',department:'education',privateKey:a.privateKey,peers:{finance:b.publicKey},rules,endpoints:{finance:'http://127.0.0.1:'+pb}});
 handleB=router(pb,null,{space:'finance',department:'finance',privateKey:b.privateKey,peers:{education:a.publicKey},rules,endpoints:{education:'http://127.0.0.1:'+pa}});
 async function call(port,token,action,body){
  const origin='http://127.0.0.1:'+port,options={headers:{authorization:'Bearer '+token}};
  if(body){options.method='POST';Object.assign(options.headers,{origin,'content-type':'application/json'});options.body=JSON.stringify(body)}
  const res=await fetch(origin+'/api/decision/'+action,options);const result=await res.json();assert.equal(res.status,200,JSON.stringify(result));return result;
 }
 const catalog=await call(pa,tokenA,'catalog'),c=catalog.cases[0],p=Object.fromEntries(catalog.keys.map((k,i)=>[k,c.sample[i]]));
 const r=await call(pa,tokenA,'create',{caseId:c.id,p,choice:'combined',source:'synthetic',owner:'test',title:'test',deadline:new Date(Date.now()+3600000).toISOString()});
 await call(pa,tokenA,'dispatch',{id:r.id,rev:1,requestId:'event1',to:'finance',purpose:'planning',fields:['caseId','gap']});
 const delivery=await call(pa,tokenA,'exchange/pump',{});assert.deepEqual(delivery.delivered,['event1']);
 const info=await call(pb,tokenB,'exchange/info');assert.equal(info.department,'finance');assert(info.rules.some(x=>x.type==='receipt'));
 const inbox=await call(pb,tokenB,'exchange/inbox');assert.equal(inbox.length,1);assert.equal(inbox[0].id,'event1');
 assert.deepEqual((await call(pa,tokenA,'exchange/pump',{})).delivered,[]);
 const response={from:'education',taskEventId:'event1',requestId:'response1',role:'财政局',status:'confirmed',note:'已核对预算'};
 await call(pb,tokenB,'exchange/respond',response);
 assert.deepEqual((await call(pb,tokenB,'exchange/pump',{})).delivered,['response1']);
 const history=await call(pa,tokenA,'history');
 assert.equal(history[0].workflow.confirmations['财政局'].status,'confirmed');
 assert.equal(history[0].workflow.confirmations['财政局'].department,'finance');
 assert.deepEqual((await call(pb,tokenB,'exchange/pump',{})).delivered,[]);
 await call(pb,tokenB,'resource/register',{id:'shared',unit:'套',capacity:p.stock,kind:'reusable'});
 let current=(await call(pa,tokenA,'history'))[0];
 await call(pa,tokenA,'reserve',{id:r.id,rev:current.rev,requestId:'reserve1',to:'finance',sequence:2,purpose:'planning',field:'stock',resource:'shared',unit:'套',start:new Date(Date.now()+300000).toISOString(),end:new Date(Date.now()+7200000).toISOString(),expires:new Date(Date.now()+1800000).toISOString()});
 assert.deepEqual((await call(pa,tokenA,'exchange/pump',{})).delivered,['reserve1']);
 current=(await call(pa,tokenA,'history'))[0];assert.equal(current.workflow.reservations[0].status,'confirmed');

 await call(pa,tokenA,'dispatch',{id:r.id,rev:current.rev,requestId:'event2',to:'finance',purpose:'planning',fields:['caseId','gap']});
 await call(pa,tokenA,'exchange/pump',{});
 await call(pb,tokenB,'exchange/respond',{...response,taskEventId:'event2',requestId:'response2',sequence:2});
 const latest=(await call(pa,tokenA,'history'))[0],owner=c.nodes.find(n=>n.fields.includes('stock')).role;
 await call(pa,tokenA,'receipt',{id:r.id,rev:latest.rev,role:owner,status:'confirmed',note:'方案有变',key:'stock',value:p.stock+1});
 const stale=await call(pb,tokenB,'exchange/pump',{});assert.deepEqual(stale.rejected.map(x=>x.id),['response2']);
 const changed=(await call(pa,tokenA,'history'))[0];assert.equal(changed.workflow.planVersion,2);
 assert.notEqual(changed.workflow.confirmations['财政局']?.department,'finance');
 assert.equal(changed.workflow.reservations[0].status,'stale');
 const other=await call(pa,tokenA,'create',{caseId:c.id,p,choice:'combined',source:'synthetic',owner:'test',title:'second',deadline:new Date(Date.now()+3600000).toISOString()});
 await call(pa,tokenA,'reserve',{id:other.id,rev:1,requestId:'reserve2',to:'finance',sequence:1,purpose:'planning',field:'stock',resource:'shared',unit:'套',start:new Date(Date.now()+300000).toISOString(),end:new Date(Date.now()+7200000).toISOString(),expires:new Date(Date.now()+1800000).toISOString()});
 const rejected=await call(pa,tokenA,'exchange/pump',{});assert(rejected.rejected.some(x=>x.id==='reserve2'));
 const second=(await call(pa,tokenA,'history')).find(x=>x.id===other.id);
 assert.equal(second.workflow.reservations[0].status,'rejected');
 const beforeCancel=(await call(pa,tokenA,'history')).find(x=>x.id===r.id);
 await call(pa,tokenA,'resource-action',{id:r.id,rev:beforeCancel.rev,requestId:'release1',reservationId:'reserve1',sequence:4,purpose:'planning',operation:'released'});
 const release=await call(pa,tokenA,'exchange/pump',{});assert(release.delivered.includes('release1'));
 const afterCancel=(await call(pa,tokenA,'history')).find(x=>x.id===r.id);assert.equal(afterCancel.workflow.reservations[0].status,'released');
 const latestOther=(await call(pa,tokenA,'history')).find(x=>x.id===other.id);
 await call(pa,tokenA,'reserve',{id:other.id,rev:latestOther.rev,requestId:'reserve3',to:'finance',sequence:2,purpose:'planning',field:'stock',resource:'shared',unit:'套',start:new Date(Date.now()+300000).toISOString(),end:new Date(Date.now()+7200000).toISOString(),expires:new Date(Date.now()+1800000).toISOString()});
 const retry=await call(pa,tokenA,'exchange/pump',{});assert(retry.delivered.includes('reserve3'));
 const afterRetry=(await call(pa,tokenA,'history')).find(x=>x.id===other.id);assert.equal(afterRetry.workflow.reservations[1].status,'confirmed');
 let ready=afterRetry;
 for(const [role] of c.contacts)ready=await call(pa,tokenA,'receipt',{id:other.id,rev:ready.rev,role,status:'confirmed',note:'已核对'});
 ready=await call(pa,tokenA,'approve',{id:other.id,rev:ready.rev,evidence:'批准记录'});
 const early=await fetch('http://127.0.0.1:'+pa+'/api/decision/execute',{method:'POST',headers:{authorization:'Bearer '+tokenA,origin:'http://127.0.0.1:'+pa,'content-type':'application/json'},body:JSON.stringify({id:other.id,rev:ready.rev,evidence:'执行记录'})});assert.equal(early.status,409);
 ready=await call(pa,tokenA,'resource-action',{id:other.id,rev:ready.rev,requestId:'use2',reservationId:'reserve3',sequence:3,purpose:'planning',operation:'used'});
 assert.deepEqual((await call(pa,tokenA,'exchange/pump',{})).delivered,['use2']);
 ready=(await call(pa,tokenA,'history')).find(x=>x.id===other.id);assert.equal(ready.workflow.reservations[1].status,'used');
 ready=await call(pa,tokenA,'execute',{id:other.id,rev:ready.rev,evidence:'执行记录'});assert.equal(ready.workflow.status,'已执行');





});
