'use strict';
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const engine=require('./src/esurance-engine.js');
const profiles=require('./src/profiles.js')(engine);
const port=Number(process.env.ESURANCE_PORT||8787);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('ESURANCE_PORT 需要为 1024—65535 的整数');
const files=new Map([
 ['/', 'Esurance行动工作台.html'],
 ...['Esurance行动工作台.html','dashboard.css','charts.js','esurance-engine.js','esurance-ui.js','profiles.js'].map(name=>['/'+name,name])
]);
const hash=crypto.createHash('sha256');
for(const name of new Set(files.values()))hash.update(fs.readFileSync(path.join(__dirname,'src',name)));
const build=hash.digest('hex').slice(0,16);
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'};
function json(response,status,payload,head=false){
 response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 response.end(head?undefined:JSON.stringify(payload));
}
async function body(request){
 const chunks=[];let bytes=0;
 for await(const chunk of request){
  bytes+=chunk.length;
  if(bytes>16384){const error=new Error('输入内容过长');error.status=413;throw error;}
  chunks.push(chunk);
 }
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
 catch{const error=new Error('需要有效 JSON 请求');error.status=400;throw error;}
}
function analyze(input){
 if(!input||typeof input!=='object'||!['gov','biz'].includes(input.role)){
  const error=new Error('请选择 gov 或 biz 方向');error.status=400;throw error;
 }
 for(const [field,limit] of [['org',80],['dept',80],['text',2000]]){
  if(typeof input[field]!=='string'||input[field].length>limit){const error=new Error(field+' 的类型或长度不正确');error.status=400;throw error;}
 }
 if(!input.text.trim()){const error=new Error('请填写需要核算的情况');error.status=400;throw error;}
 return profiles.analyze(input.role==='gov'?0:1,input.org,input.dept,input.text);
}
const server=http.createServer(async(request,response)=>{
 try{
  const url=new URL(request.url,'http://127.0.0.1:'+port);
  const pathname=decodeURIComponent(url.pathname),head=request.method==='HEAD';
  if((request.method==='GET'||head)&&pathname==='/api/health')return json(response,200,{status:'ok',version:'code-only-v1',build,cases:0,dataIncluded:false},head);
  if((request.method==='GET'||head)&&pathname==='/api/cases')return json(response,200,{version:'code-only-v1',cases:[]},head);
  if(request.method==='POST'&&pathname==='/api/analyze'){
   const origin=request.headers.origin;
   if(origin&&!['http://127.0.0.1:'+port,'http://localhost:'+port].includes(origin))return json(response,403,{error:'来源不匹配'});
   if(!request.headers['content-type']?.startsWith('application/json'))return json(response,415,{error:'需要 application/json'});
   return json(response,200,analyze(await body(request)));
  }
  if(request.method!=='GET'&&!head)return json(response,405,{error:'此请求方法不受支持'});
  const name=files.get(pathname);
  if(!name)return json(response,404,{error:'文件不存在'},head);
  response.writeHead(200,{'Content-Type':mime[path.extname(name)],'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  if(head)return response.end();
  const stream=fs.createReadStream(path.join(__dirname,'src',name));
  stream.on('error',()=>response.destroy());stream.pipe(response);
 }catch(error){json(response,error.status||400,{error:error.status?error.message:'请求无法解析'});}
});
server.on('error',error=>{console.error('本地服务启动失败',error.code||error.message);process.exitCode=1;});
server.listen(port,'127.0.0.1',()=>console.log('Esurance 本地服务 http://127.0.0.1:'+port));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>process.exit(0)));
