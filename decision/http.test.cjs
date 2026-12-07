'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Readable}=require('node:stream');
process.env.ESURANCE_LOCAL=fs.mkdtempSync(path.join(os.tmpdir(),'esurance-routes-'));
const route=require('./http.cjs').router(8790);
async function request(method,url,body='',override={}){
 const req=Readable.from([Buffer.from(body)]);
 Object.assign(req,{method,headers:{host:'127.0.0.1:8790',origin:'http://127.0.0.1:8790','content-type':'application/json',...override}});
 const res={setHeader(){},writeHead(status){this.status=status},end(body){this.body=body}};
 await route(req,res,url);
 return res;
}
test('private source, cross-origin writes, invalid body, wrong method and unknown route',async()=>{
 for(const [method,pathname,body,headers,status] of [
  ['GET','/decision/store.cjs','',{},404],['GET','/decision/../.local/records.sqlite','',{},404],
  ['POST','/api/decision/create','{}',{origin:'https://example.com'},403],
  ['GET','/api/decision/history','',{host:'example.com'},403],
  ['GET','/api/decision/preview','',{},405],['GET','/api/decision/unknown','',{},404],
  ['POST','/api/decision/create','{',{},400],['POST','/api/decision/create','字'.repeat(5500),{},413],
  ['GET','/decision/index.html','',{},200],['GET','/api/decision/catalog','',{},200]]){
  assert.equal((await request(method,pathname,body,headers)).status,status,pathname);
 }
});
test('accidental changes to persisted records are detected',()=>{
 const {connect}=require('./store.cjs');
 const {DatabaseSync}=require('node:sqlite');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'esurance-integrity-'));
 const store=connect(dir,'qa');
 store.append({id:'a',rev:1,note:'initial'});
 const db=new DatabaseSync(path.join(dir,'records.sqlite'));
 assert.throws(()=>db.exec("UPDATE log SET body='{}'"),/append only/);
 assert.throws(()=>db.exec("DELETE FROM log"),/append only/);
 db.exec("DROP TRIGGER no_rewrite; UPDATE log SET body=replace(body,'initial','changed')");
 assert.throws(()=>store.list(),/版本链/);db.close();store.close();
});
test('配置身份时拒绝伪造空间、越权岗位与只读写入',async()=>{
 const token='local-test-only-0123456789',crypto=require('node:crypto');
 const principal={space:'one',write:false,roles:['采购'],digest:crypto.createHash('sha256').update(token).digest('hex')};
 const authorize=require('./access.cjs').access(JSON.stringify([principal]));
 assert.throws(()=>authorize({headers:{},space:'one'}),e=>e.status===401);
 assert.equal(authorize({headers:{authorization:'Bearer '+token},space:'other'}).space,'one');
 const previous=process.env.ESURANCE_PRINCIPALS;
 try{
  process.env.ESURANCE_PRINCIPALS=JSON.stringify([principal]);
  const scoped=require('./http.cjs').router(8790);
  async function check(){
   const req=Readable.from(['{"role":"销售"}']);
   Object.assign(req,{method:'POST',headers:{authorization:'Bearer '+token,host:'127.0.0.1:8790',origin:'http://127.0.0.1:8790','content-type':'application/json'}});
   const res={setHeader(){},writeHead(status){this.status=status},end(){}};
   await scoped(req,res,'/api/decision/receipt');assert.equal(res.status,403);
  }
  await check();
 }finally{if(previous===undefined)delete process.env.ESURANCE_PRINCIPALS;else process.env.ESURANCE_PRINCIPALS=previous}
});
