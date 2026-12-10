'use strict';
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const engine=require('./src/esurance-engine.js');
const data={version:'code-only-v2'};
const {discover}=require('./decision/discovery.cjs');
const {check}=require('./decision/check.cjs');
const profiles=require('./src/profiles.js')(engine);
const appDirectory=path.join(__dirname,'src');
const port=Number(process.env.ESURANCE_PORT||8787);
const localDirectory=process.env.ESURANCE_LOCAL||path.join(__dirname,'.local');
const buildHash=crypto.createHash('sha256');
for(const name of ['input-analysis.js','charts.js','dashboard.css','esurance-engine.js','profiles.js','esurance-ui.js','Esurance行动工作台.html']){
 buildHash.update(fs.readFileSync(path.join(appDirectory,name)));
}
for(const name of ['decision/watch.cjs','decision/discovery.cjs','decision/check.cjs','decision/capacity.py','server.cjs'])buildHash.update(fs.readFileSync(path.join(__dirname,name)));
for(const name of fs.readdirSync(path.join(__dirname,'analysis')).sort().filter(name=>/\.(?:cjs|js|html|css)$/.test(name)))buildHash.update(fs.readFileSync(path.join(__dirname,'analysis',name)));
buildHash.update(require('./decision/http.cjs').build);
const build=buildHash.digest('hex').slice(0,16);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('ESURANCE_PORT 需要为 1024—65535 的整数');
const sourceChecks=[];
const sampleReady=true;
const publicFiles=new Map();
function allowFile(href,filename){
 const urlPath=new URL(href,'http://localhost/').pathname;
 publicFiles.set(decodeURIComponent(urlPath),filename);
}
for(const filename of ['input-analysis.js','charts.js','dashboard.css','Esurance行动工作台.html','esurance-engine.js','esurance-ui.js','profiles.js']){
 allowFile(filename,path.join(appDirectory,filename));
}
publicFiles.set('/',path.join(appDirectory,'Esurance行动工作台.html'));
for(const name of ['index.html','workbench.js','workbench.css'])allowFile('/analysis/'+name,path.join(__dirname,'analysis',name));
publicFiles.set('/analysis',path.join(__dirname,'analysis','index.html'));
const mime={'.css':'text/css; charset=utf-8','.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.csv':'text/csv; charset=utf-8','.md':'text/plain; charset=utf-8','.pdf':'application/pdf'};
function json(response,status,payload,head=false){
 const body=JSON.stringify(payload);
 response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 response.end(head?undefined:body);
}
async function readBody(request){
 request.setEncoding('utf8');
 let body='';
 for await(const part of request){
  body+=part;
  if(Buffer.byteLength(body)>262144){
   const error=new Error('输入内容过长');error.status=413;throw error;
  }
 }
 try{return JSON.parse(body)}catch{
  const error=new Error('需要有效 JSON 请求');error.status=400;throw error;
 }
}
function analyze(body){
 if(!body||typeof body!=='object'||!['gov','biz'].includes(body.role)){
  const error=new Error('请选择 gov 或 biz 方向');error.status=400;throw error;
 }
 if(body.caseId!==undefined){
  const error=new Error('示例请从示例入口查看，自主分析只接受本次输入。');error.status=400;throw error;
 }
 for(const [field,limit] of [['org',80],['dept',80],['text',60000]]){
  if(typeof body[field]!=='string'||body[field].length>limit){
   const error=new Error(field+' 的类型或长度不正确');error.status=400;throw error;
  }
 }
 if(!body.text.trim()){
  const error=new Error('请先填写要分析的情况或粘贴表格');error.status=400;throw error;
 }
 return profiles.analyze(body.role==='gov'?0:1,body.org,body.dept,body.text);
}
const authorize=require('./decision/access.cjs').access();
const monitor=require('./decision/watch.cjs').monitor(build,path.join(localDirectory,'monitor.sqlite'));
const analysis=require('./analysis/http.cjs').workspace(path.resolve(localDirectory,'analysis'));
const channelConfig=process.env.ESURANCE_EXCHANGE_CONFIG?JSON.parse(fs.readFileSync(process.env.ESURANCE_EXCHANGE_CONFIG,'utf8')):null;
const decision=require('./decision/http.cjs').router(port,undefined,channelConfig);
const server=http.createServer(async(request,response)=>{
 try{
  if(!['127.0.0.1:'+port,'localhost:'+port].includes(request.headers.host))return json(response,403,{error:'主机不匹配'});
  const url=new URL(request.url,'http://127.0.0.1:'+port);
  const pathname=decodeURIComponent(url.pathname);
  const head=request.method==='HEAD';
  if(pathname.startsWith('/api/v1/')){
   const origin=request.headers.origin;
   if(origin&&!['http://127.0.0.1:'+port,'http://localhost:'+port].includes(origin))return json(response,403,{error:'来源不匹配'});
   return await analysis.route(request,response,url,authorize(request),readBody,json);
  }
  if(pathname==='/decision/index.html'&&url.searchParams.has('standalone')){
   response.writeHead(302,{Location:'/', 'Cache-Control':'no-store'});return response.end();
  }
  if(!sampleReady&&(pathname.startsWith('/api/cases')||pathname==='/api/decision/catalog'))return json(response,503,{error:'示例来源待重新核验'});
  if(await decision(request,response,pathname))return;
  if((request.method==='GET'||head)&&pathname==='/api/health'){
   return json(response,200,{status:sampleReady?'ok':'degraded',version:data.version,build,cases:profiles.catalog.length,dataIncluded:false,sourceChecks},head);
  }
  if((request.method==='GET'||head)&&pathname==='/api/cases'){
   return json(response,200,{version:data.version,cases:profiles.catalog},head);
  }
  if((request.method==='GET'||head)&&pathname.startsWith('/api/cases/')){
   const id=pathname.slice('/api/cases/'.length);
   if(!profiles.catalog.some(item=>item.id===id))return json(response,404,{error:'展示方向不存在'},head);
   return json(response,200,profiles.getCase(id),head);
  }
  if(request.method==='POST'&&['/api/analyze','/api/discover','/api/watch'].includes(pathname)){
   const origin=request.headers.origin;
   if(origin&&!['http://127.0.0.1:'+port,'http://localhost:'+port].includes(origin))return json(response,403,{error:'来源不匹配'});
   if(!request.headers['content-type']?.startsWith('application/json'))return json(response,415,{error:'需要 application/json'});
   const who=authorize(request);
   const body=await readBody(request);
   if(pathname==='/api/watch'){
    if(!who.write)return json(response,403,{error:'当前身份只读'});
    return json(response,200,monitor(who.space,body));
   }
   if(pathname==='/api/discover')return json(response,200,discover(body,build));
   const result=await check(analyze(body));
   if(!sampleReady&&['reference','replay'].includes(result.origin))return json(response,503,{error:'参考来源待核验'});
   return json(response,200,{...result,build});
  }
  if(request.method!=='GET'&&!head)return json(response,405,{error:'此请求方法不受支持'});
  const filename=publicFiles.get(pathname);
  if(!filename||!fs.existsSync(filename))return json(response,404,{error:'文件不存在'},head);
  response.writeHead(200,{'Content-Type':mime[path.extname(filename)]||'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  if(head)return response.end();
  const stream=fs.createReadStream(filename);
  stream.on('error',()=>response.destroy());
  stream.pipe(response);
 }catch(error){
  json(response,error.status||400,{error:error.status?error.message:'请求无法解析',...(error.status&&error.code?{code:error.code}:{})});
 }
});
server.on('error',error=>{
 console.error('本地服务启动失败',error.code||error.message);
 process.exitCode=1;
});
server.listen(port,'127.0.0.1',()=>{analysis.start();console.log('Esurance本地分析服务已启动 http://127.0.0.1:'+port)});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{analysis.stop();server.close(()=>process.exit(0))});
