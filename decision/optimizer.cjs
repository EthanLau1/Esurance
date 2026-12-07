'use strict';
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const {execFile}=require('node:child_process');
const {error}=require('./store.cjs');
const {keys}=require('./domains.cjs');
const native=require('./native.cjs');
const fs=require('node:fs');
const python=process.env.ESURANCE_PYTHON||path.join(root,'.venv/bin/python');
const engine=process.env.ESURANCE_ENGINE||'auto';
if(!['auto','native','ortools'].includes(engine))throw Error('Unknown ESURANCE_ENGINE');
let running=0;
async function solve(p){
 if(!p||keys.some(k=>!Number.isSafeInteger(p[k])||p[k]<(k==='per'||k.endsWith('Cost')?1:0)||p[k]>(k==='budget'?1e12:1e7)))throw error('请核对数量和单价，必须为范围内的整数');
 const builtin=()=>native.compare(p).map(v=>({...v,engine:'内置整数求解'}));
 if(engine==='native'||(engine==='auto'&&!fs.existsSync(python)))return builtin();
 if(running>=3)throw error('求解队列已满，请稍后重试',429);
 running++;
 try{
  return await new Promise((resolve,reject)=>{
   const child=execFile(python,[path.join(__dirname,'solve.py')],{timeout:engine==='ortools'?60000:4000},(e,out)=>{
    if(e){
     if(engine==='auto')return resolve(builtin());
     return reject(error('OR-Tools 未就绪，请核对本机运行环境',503));
    }
    try{
     const result=JSON.parse(out),reference=builtin();
     const score=v=>[v.earlyGap,v.gap,v.reserveGap,v.cost,...v.buy,...v.make,v.stock,v.remainingParts];
     if(result.length!==3||result.some((v,i)=>v.mode!==reference[i].mode||JSON.stringify(score(v))!==JSON.stringify(score(reference[i]))))
       return reject(error('两个求解器结果不一致，暂停封存',409));
     resolve(result.map(v=>({...v,engine:'OR-Tools · 双引擎核对'})));
    }catch{reject(error('求解器结果异常',502))}
   });
   child.stdin.on('error',()=>{}); child.stdin.end(JSON.stringify(p));
  });
 }finally{running--}
}
module.exports={solve};
