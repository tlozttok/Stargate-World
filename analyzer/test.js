'use strict';
const fs=require('fs'),assert=require('node:assert/strict'),industry=require('./engine'),zlib=require('zlib');
const load=f=>zlib.gunzipSync(Buffer.from(fs.readFileSync(__dirname+'/'+f+'.html','utf8').match(/atob\('([^']+)/)[1],'base64'));
const bytes=load('游玩助手');assert(bytes.equals(load('产业分析器')));
const D=JSON.parse(bytes),E=industry(D);
if(D.quests){
 const cpu='igtceu:create_computation',id='minecraft:kjs/gtceu_create_computation';
 assert.equal(E.route(cpu,{}),id);
 assert.deepEqual(D.recipes[id].roles,['template','base','addition']);
 assert.deepEqual(D.recipes[id].a.map(x=>x.k[0]),['ikubejs:command_block_core','igtceu:high_performance_computation_array','ikubejs:suprachronal_mainframe_complex']);
 assert.equal(D.names[cpu][0],'创造计算机');
 assert.equal(D.text[cpu][0],'Creative Computer');
 assert(D.quests['30907D7231913ACB'].zh_cn.description.includes('64A MAX'));
 assert.equal(Object.keys(D.quests).length,2272);
 for(const r of Object.values(D.recipes).filter(x=>x.t==='minecraft:smithing'))assert.equal(r.a.length,3);
}
const fish='iexpatternprovider:fishbig',iron='igtceu:iron_plate';
const p=E.plan(fish,3,{depth:1,seconds:60});
assert.equal(p.energy.spent,2061584302080n*7200n*3n);
assert.equal(p.steps[0].machines,18n);
assert.equal(p.leaves.find(l=>l.k==='ikubejs:fishbig_frame').req,9n);
assert.equal(E.options(fish).length,2);
assert.equal(E.available(fish,{cap:'32'}).length,1);
assert.equal(E.available(fish,{cap:'32'})[0].split(':')[0],'avaritia');
assert.equal(E.plan(iron,64,{depth:3}).cycles.length,0);
const alt=E.options(fish).find(k=>k.startsWith('avaritia:'));
const q=E.plan(fish,2,{depth:1,routes:{[fish]:alt}});
assert.equal(q.leaves.find(l=>l.k==='igtlcore:compressed_pufferfish').req,64n);
assert.equal(q.energy.spent,0n);
const k='iminecraft:iron_ingot',b=E.plan(iron,64,{depth:1,stock:{[k]:'10'},routes:{[iron]:'gtceu:bender/bend_iron_to_plate'}});
assert.equal(b.leaves[0].req,54n);assert(b.equipment.has('#1'));
const fake={},names={};
const slot=(s,n=1)=>({n:String(n),k:[s]});
for(const [key,inputs,n] of [['A',['B','C'],1],['B',['D'],1],['C',['D'],1],['D',['F'],2],['F',['A'],1]]){
 names[key]=[key];fake[key]={a:inputs.map(s=>slot(s)),o:[slot(key,n)],t:'machine',eu:'4',d:10}
}
const mini=industry({names,recipes:fake}),dag=mini.plan('A',3,{depth:8,stock:{D:1}});
assert.equal(dag.steps.find(x=>x.k==='D').runs,3n);
assert.equal(dag.extras.get('D'),1n);assert.equal(dag.cycles.length,1);
assert.equal(mini.scan('A').loops[0].length,5);
let tests=0;
for(const [k,ids] of E.make){
 E.plan(k,2,{depth:3});
 for(const id of ids){
  E.plan(k,1,{depth:1,routes:{[k]:id}});tests++
 }
}
for(const root of [fish,iron,'igtceu:lv_machine_hull','fgtceu:sulfuric_acid']){
 const plan=E.plan(root,1,{depth:3}),g=E.scan(root);
 console.log(root,'default',plan.steps[0]?.id,'steps',plan.steps.length,'leaves',plan.leaves.length,'cycles',plan.cycles.length,'union',g.count,g.recipes,g.loops.length)
}
console.log('PASS',tests,'output/recipe pairs');
