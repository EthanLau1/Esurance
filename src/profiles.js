'use strict';
(function(){
function createProfiles(engine){
 const catalog=[];
 function getCase(){return {state:engine.states.noData,title:'没有相关分析数据',desc:'代码版本不附带案例数据。',facts:[]};}
 function analyze(mode,org,dept,text){
  const result=engine.analyze(mode,org,dept,text);
  return {facts:[],steps:[],coordination:[],...result};
 }
 return {catalog,getCase,analyze};
}
if(typeof module!=='undefined'&&module.exports)module.exports=createProfiles;
else globalThis.EsuranceProfiles=createProfiles(globalThis.EsuranceEngine);
})();
