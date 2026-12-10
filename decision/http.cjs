'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {error}=require('./store.cjs');
const assets={'index.html':'text/html','work.css':'text/css','work.js':'text/javascript'};
const version=crypto.createHash('sha256');
for(const name of [...Object.keys(assets),'access.cjs','api.cjs','domains.cjs','store.cjs','optimizer.cjs','native.cjs','graph.cjs','http.cjs','solve.py','resources.cjs','exchange.cjs','policy.cjs','transport.cjs']){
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
function router(port,profiles,channelConfig=null){
 if(channelConfig&&(!process.env.ESURANCE_PRINCIPALS||!channelConfig.space))throw Error('部门通信需要身份配置与指定数据空间');
 const authorize=require('./access.cjs').access(),services=new Map();
 const service=who=>{
  if(!services.has(who.space))services.set(who.space,require('./api.cjs')(profiles,build,who.roles===null?null:who.space,who.space===channelConfig?.space?channelConfig:null));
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
   if(['resource/register','resource/return','resource/consume','resource/active'].includes(action)){
    const get=action==='resource/active';
    if(req.method!==(get?'GET':'POST')||(!get&&(req.headers.origin!=='http://'+req.headers.host||req.headers['content-type']?.split(';')[0]!=='application/json')))throw error('请求方法或来源不符',403);
    const who=authorize(req);
    if(!channelConfig||who.space!==channelConfig.space||(!get&&!who.write)||!who.roles?.includes('资源管理'))throw error('无权管理资源',403);
    const ledger=service(who).ledger;
    if(get)return send(200,ledger.active());
    const body=await read(req);
    return send(200,action==='resource/register'?ledger.register(body):ledger.finishUsed(body.id,who.digest,body.evidence,action==='resource/return'?'returned':'consumed'));
   }
   if(action==='exchange/receive'){
    if(req.method!=='POST'||req.headers['content-type']?.split(';')[0]!=='application/json')throw error('请求方法或格式不符',405);
    if(!channelConfig)throw error('跨部门通信尚未配置',404);
    const channel=service({space:channelConfig.space,roles:[]}).channel;
    return send(200,channel.receipt(await read(req)));
   }
   if(['exchange/info','exchange/inbox','exchange/pump','exchange/respond'].includes(action)){
    const getRequest=['exchange/inbox','exchange/info'].includes(action);
    if(req.method!==(getRequest?'GET':'POST'))throw error('请求方法不符',405);
    if(!getRequest&&(req.headers.origin!=='http://'+req.headers.host||req.headers['content-type']?.split(';')[0]!=='application/json'))throw error('仅允许同源 JSON 请求',403);
    const who=authorize(req);
    if(!channelConfig||who.space!==channelConfig.space||!(who.roles?.includes('派发')||(action==='exchange/info'&&who.roles?.includes('资源管理')))||(!getRequest&&!who.write))throw error('无权访问部门消息',403);
    const channel=service(who).channel;
    if(action==='exchange/info'){
     const rules=channelConfig.rules.filter(r=>r.from===channelConfig.department&&!r.revoked&&Date.parse(r.until)>Date.now()).map(r=>({to:r.to,type:r.type,purpose:r.purpose,fields:r.fields,roles:r.roles||[]}));
     return send(200,{department:channelConfig.department,roles:who.roles,write:who.write,rules});
    }
    if(action==='exchange/inbox')return send(200,channel.inbox());
    const request=await read(req);
    if(action==='exchange/respond'){
     if(!who.roles.includes(request.role))throw error('身份与回执岗位不匹配',403);
     const task=channel.task(request.from,request.taskEventId);
     if(typeof request.note!=='string'||!request.note.trim()||request.note.length>500)throw error('回执说明无效');
     const event={id:request.requestId,to:task.from,task:task.task,sequence:request.sequence,purpose:task.purpose,type:'receipt',planVersion:task.planVersion,expires:task.expires,payload:{role:request.role,status:request.status,note:request.note.trim()}};
     channel.send(event);return send(200,{id:event.id});
    }
    const result=await require('./transport.cjs').drain(channel,async(to,message)=>{
     const address=channelConfig.endpoints?.[to];
     if(typeof address!=='string')throw error('目标通道未配置');
     const target=new URL(address);
     if(target.username||target.password||target.search||target.hash||target.pathname!=='/'||!(target.protocol==='https:'||(target.protocol==='http:'&&['127.0.0.1','localhost'].includes(target.hostname))))throw error('目标通道地址无效');
     const response=await fetch(new URL('/api/decision/exchange/receive',target),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(message),redirect:'error',signal:AbortSignal.timeout(5000)});
     if(!response.ok)throw error('目标部门未接收消息');
     return response.json();
    });
    return send(200,result);
   }
   const get=['history','catalog'].includes(action);
   if(!get&&!['preview','create','receipt','dispatch','reserve','resource-action','approve','execute','outcome'].includes(action))throw error('接口不存在',404);
   if(req.method!==(get?'GET':'POST'))throw error('请求方法不符',405);
   if(!get&&(req.headers.origin!=='http://'+req.headers.host||req.headers['content-type']?.split(';')[0]!=='application/json'))throw error('仅允许同源 JSON 请求',403);
   const who=authorize(req),body=get?null:await read(req);
   if(!get&&action!=='preview'&&!who.write)throw error('当前身份只读',403);
   if(action==='receipt'&&who.roles&&!who.roles.includes(body?.role))throw error('身份与回执岗位不匹配',403);
   return send(200,await service(who)(action,body,who.roles===null?null:{id:who.digest,roles:who.roles}));
  }catch(e){
   if(!e.status)console.error('Decision service:',e.code||e.name);
   return send(e.status||500,{error:e.status?e.message:'本机服务异常'});
  }
 };
}
module.exports={router,build};
