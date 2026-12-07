'use strict';
const {execFile}=require('node:child_process');
const path=require('node:path');
const {error}=require('./store.cjs');
let running=0;
async function check(result){
 const model=result.constraints;
 if(!model||result.origin!=='input')return result;
 const {gap,...params}=model;
 const skip=()=>{
  if(process.env.ESURANCE_ENGINE==='ortools')throw error('独立求解暂不可用，严格模式已停止输出。',503);
  return ({...result,verification:'rule',facts:[...result.facts,'本次按输入公式计算，未完成独立求解复核。']});
 };
 if(process.env.ESURANCE_ENGINE==='native'||running>=3||
   Object.values(model).some(v=>v!==null&&(!Number.isSafeInteger(v)||v<0||v>1e9)))return skip();
 running++;
 try{
  const answer=await new Promise(resolve=>{
   const cp=execFile(process.env.ESURANCE_PYTHON||path.join(__dirname,'../.venv/bin/python'),[path.join(__dirname,'capacity.py')],{timeout:4000},(err,out)=>{
    if(err)return resolve(null);
    try{resolve(JSON.parse(out))}catch{resolve(null)}
   });
   cp.stdin.on('error',()=>{});cp.stdin.end(JSON.stringify(params));
  });
  if(!answer)return skip();
  if(answer.gap!==gap)throw error('两种计算的缺口不一致，已暂停输出。',409);
  return {...result,verification:'cp-sat',facts:[...result.facts,'同一组已填约束经 OR-Tools 独立求解，缺口与公式一致。此核对不验证输入真实性。']};
 }finally{running--}
}
module.exports={check};
