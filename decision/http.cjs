'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {error}=require('./store.cjs');
const assets={'index.html':'text/html','work.css':'text/css','work.js':'text/javascript'};
const version=crypto.createHash('sha256');
for(const name of [...Object.keys(assets),'access.cjs','api.cjs','domains.cjs','store.cjs','optimizer.cjs','native.cjs','graph.cjs','http.cjs','solve.py']){
 version.update(fs.readFileSync(path.join(__dirname,name)));
}
const build=version.digest('hex').slice(0,16);
async function read(req){
 req.setEncoding('utf8');let s='';
 for await(const text of req){
  s+=text;
  if(Buffer.byteLength(s)>16384)throw error('输入过长',413);
 }
 try{return JSON.parse(s)}catch{throw error('JSON 格式有误')}
}
function router(port,profiles){
 const authorize=require('./access.cjs').access(),services=new Map();
 const service=who=>{
  if(!services.has(who.space))services.set(who.space,require('./api.cjs')(profiles,build,who.roles===null?null:who.space));
  return services.get(who.space);
 };
 return async function handle(req,res,url){
  if(!url.startsWith('/decision/')&&!url.startsWith('/api/decision/'))return false;
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));return true};
  try{
   if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host))throw error('主机不匹配',403);
   if(url.startsWith('/decision/')){
    const file=url.slice(10);
    if(!Object.hasOwn(assets,file))throw error('文件不存在',404);
    if(!['GET','HEAD'].includes(req.method))throw error('请求方法不符',405);
    const body=fs.readFileSync(path.join(__dirname,file));
    res.writeHead(200,{'Content-Type':assets[file]+'; charset=utf-8'});res.end(req.method==='HEAD'?undefined:body);return true;
   }
   const action=url.slice('/api/decision/'.length);
   const get=['history','catalog'].includes(action);
   if(!get&&!['preview','create','receipt','outcome'].includes(action))throw error('接口不存在',404);
   if(req.method!==(get?'GET':'POST'))throw error('请求方法不符',405);
   if(!get&&(req.headers.origin!=='http://'+req.headers.host||req.headers['content-type']?.split(';')[0]!=='application/json'))throw error('仅允许同源 JSON 请求',403);
   const who=authorize(req),body=get?null:await read(req);
   if(!get&&action!=='preview'&&!who.write)throw error('当前身份只读',403);
   if(action==='receipt'&&who.roles&&!who.roles.includes(body?.role))throw error('身份与回执岗位不匹配',403);
   return send(200,await service(who)(action,body));
  }catch(e){
   if(!e.status)console.error('Decision service:',e.code||e.name);
   return send(e.status||500,{error:e.status?e.message:'本机服务异常'});
  }
 };
}
module.exports={router,build};
