'use strict';
// Domain adapters supply vocabulary and ownership. The solver never reads evidence files.
const {graph}=require('./graph.cjs');
const definitions=[
 ['gov-education','教育｜学位调配','学位调配','学位','校内增配','跨校调剂','可用课位资源','教育局 学校 建设方 人事部门 财政局',[240,160,100,0,80,120,180,1,40,100,300,450,120000]],
 ['gov-finance','财政｜预算优化','桌椅配置','套','修复','外购','维修配件','财政局 教育局 建设方 学校 人事部门',[700,820,200,0,400,500,1500,2,240,500,60,210,160000]],
 ['gov-environment','生态环境｜水质复核','水样复检','份','站内检验','委托检验','检验耗材','监测岗 站点运维 水务部门 属地监测站',[60,80,0,0,45,55,200,2,20,25,70,105,12000]],
 ['biz-manufacturing','制造｜排产与采购','成品交付','台','自产','外购','配套零件','生产计划 销售 仓储 采购 质量部门 财务',[500,700,150,50,300,500,1500,2,100,300,80,125,105000]],
 ['biz-dining','餐饮｜备货与排班','门店备货','份','自制','跨店调入','原材料','区域运营 店长与前厅 后厨 采购与配送',[340,260,60,20,240,220,900,2,60,80,14,19,9000]],
 ['biz-logistics','物流｜运力与成本','运力安排','车次','自有运力','外部承运','可用工时','运输调度 客户 承运商 仓储 财务与采购',[35,46,3,0,28,32,480,8,8,15,460,620,40000]]
];
const keys='early late stock reserve earlyCap lateCap parts per earlyBuy lateBuy makeCost buyCost budget'.split(' ');
function catalog(profiles){
 const scenarios={},cases=[];
 for(const [id,label,title,unit,make,buy,parts,roles,sample] of definitions){
  const contacts=profiles?.getCase(id)?.visual.contacts||roles.split(' ').map(role=>[role,'核对本岗位负责的约束并登记依据。']);

  scenarios[id]=[title,unit,make,buy,parts];
  const nodes=graph(id,scenarios[id]);
  cases.push({id,label,contacts,sample,nodes});
 }
 return {keys,scenarios,cases};
}
module.exports={keys,catalog};
