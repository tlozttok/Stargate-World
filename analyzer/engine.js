'use strict';
function industry(D){
 const {names,recipes:R}=D, make=new Map(),use=new Map(), sets=new Map();
 const add=(map,k,v)=>{if(!map.has(k))map.set(k,[]);map.get(k).push(v)};
 const sorted=(k,id)=>{
  const r=R[id];
  return (yieldOf(k,id)?0:1e5)+(r.other?500:0)+(r.special||!r.a.length?2000:0)+
   (/recycl|disassembl|macerat|decompos|centrifug|unpack|deconstruction|nugget_from|package_/.test(id)?1000:0)+
   (r.t==='gtceu:bender'&&k.endsWith('_plate')?-25:0)+(r.t==='minecraft:smithing'&&!r.special&&r.a.length===3?-600:0)+
   (id.startsWith('proxy/minecraft:')&&id.includes('_ingot_from_smelting_raw_')?-65:0)+
   (r.a.some(s=>s.k.includes(k))?5000:0)+(r.o.length-1)*35+r.a.length*5+Math.log2(1+Number(r.eu||0));
 };
 const deterministic=s=>(s.p==null||s.p===s.m)&&!s.x&&s.k.length===1;
 const yieldOf=(k,id)=>R[id].o.reduce((n,s)=>n+(deterministic(s)&&s.k[0]===k?BigInt(s.n):0n),0n);
 for(const [id,r] of Object.entries(R)){
  for(const [map,slots] of [[make,r.o],[use,r.a]]){
   for(const k of new Set(slots.flatMap(s=>s.k)))add(map,k,id);
  }
 }
 function options(k){
  if(!sets.has(k))sets.set(k,(make.get(k)||[]).map(id=>[id,sorted(k,id)]).sort((a,b)=>a[1]-b[1]).map(p=>p[0]));
  return sets.get(k)
 }
 const pick=(s,id,i,state)=>s.k.includes(state.choice?.[id+'|'+i])?state.choice[id+'|'+i]:s.k[0];
 const catalyst=s=>s.p===0||s.c!=null||s.t?.some(t=>t.startsWith('forge:tools/'));
 function available(k,state){
  return state.cap?options(k).filter(id=>BigInt(R[id].eu||0)<=BigInt(state.cap)):options(k)
 }
 function route(k,state){
  const list=available(k,state);
  return list.includes(state.routes?.[k])?state.routes[k]:list[0]
 }
 function plan(root,amount,state){
  const depth=state.depth??1,limit=state.limit??350,period=BigInt(state.seconds||60)*20n;
  const stock=state.stock||{},steps=[],needs=new Map([[root,BigInt(amount)]]),energy={spent:0n,made:0n,ticks:0n,manual:0n,watts:0n};
  const nodes=new Map(), queue=[[root,0]],errors=new Set(),extras=new Map(),cycles=[],supplies=new Map(),equipment=new Map();
  const inc=(m,k,v)=>m.set(k,(m.get(k)||0n)+v);
  for(let j=0;j<queue.length;j++){
   const [k,level]=queue[j]; if(nodes.has(k))continue;
   const id=route(k,state), r=R[id], y=id?yieldOf(k,id):0n;
   const node={k,level,id,r,y,edges:[]};nodes.set(k,node);
   node.stop=level>=depth?'层级边界':state.buy?.[k]?'外购':!r?(options(k).length?'超出功率上限':'无已知配方'):!y?'产出不确定':
    r.special||!r.a.length?'特殊配方':nodes.size>limit?'节点上限':'';
   if(node.stop)continue;
   r.a.forEach((s,i)=>{
     const v=pick(s,id,i,state);
     const edge={s,i,v,tool:catalyst(s)};
     node.edges.push(edge);
     if(v&&!s.x&&!edge.tool)queue.push([v,level+1])
   })
  }
  const seen=new Set(),active=new Set(),order=[];
  function visit(k){
   if(seen.has(k))return;
   seen.add(k);active.add(k);
   const x=nodes.get(k);
   for(const e of x.edges){
    if(e.tool||e.s.x||!e.v)continue;
    if(active.has(e.v)){e.cycle=true;continue}
    visit(e.v)
   }
   active.delete(k);order.push(x);
  }
  visit(root);
  const leaves=[],get=(m,k)=>m.get(k)||0n;
  for(const node of order.reverse()){
   let {k,r,id,y,level,stop}=node;
   let want=get(needs,k);if(!want)continue;
   const have=BigInt(stock[k]||0), used=have>want?want:have, req=want-used;
   Object.assign(node,{want,req,used});
   if(used)supplies.set(k,used);
   if(!req)continue;
   if(stop){leaves.push(node);if(!['层级边界','外购'].includes(stop))errors.add(stop+' · '+names[k][0]);continue}
   const runs=(req+y-1n)/y,ticks=BigInt(r.d||0)*runs, machines=ticks?(ticks+period-1n)/period:0n;
   const eu=BigInt(r.eu||0),work=eu*ticks;
   Object.assign(node,{runs,ticks,machines,work});steps.push(node);
   energy.spent+=work;energy.made+=BigInt(r.gen||0)*ticks;energy.ticks+=ticks;energy.watts+=eu*machines;
   if(!ticks)energy.manual+=runs;
   if(y*runs>req)inc(extras,k,y*runs-req);
   for(const s of r.o)if(deterministic(s)&&s.k[0]!==k)inc(extras,s.k[0],BigInt(s.n)*runs);
   if(r.cond||r.compute)errors.add('有额外运行条件 · '+names[k][0]);
   const perMachine=new Map();
   for(const e of node.edges){
    let {v,s,i,tool}=e;
    const n=BigInt(s.n);
    e.qty=tool?n*(machines||1n):n*runs;
    if(e.cycle){cycles.push({from:k,to:v,n:e.qty});leaves.push({k:v,req:e.qty,level:level+1,stop:'循环切口'});continue}
    if(s.x||!v){
     if(s.c!=null){inc(perMachine,'#'+s.c,e.qty);continue}
     errors.add('需核对槽位 · '+names[k][0]+' #'+(i+1));
     leaves.push({k:v,req:e.qty,level:level+1,stop:'需核对',detail:s.x||s.t?.join(', ')||'未解析'});continue
    }
    if(tool){inc(perMachine,v,e.qty);continue}
    if(s.p!=null&&s.p!==s.m)errors.add('概率投入按全耗估算 · '+names[k][0]);
    inc(needs,v,e.qty)
   }
   for(const [v,n] of perMachine)inc(equipment,v,n)
  }
  return {steps,leaves,cycles,energy,equipment,errors:[...errors],extras,supplies,period}
 }
 // Iterative Kosaraju on the reachable union of candidate routes.
 function scan(root){
  const graph=new Map(),rev=new Map(),q=[root],reached=new Set(q),ids=new Set(),terminals=[],single=[];
  const refs=new Map();
  for(let j=0;j<q.length;j++){
   const k=q[j],next=new Set(),paths=make.get(k)||[];
   if(!paths.length)terminals.push(k);
   if(paths.length===1)single.push(k);
   for(const id of paths){
    ids.add(id);
    for(const s of R[id].a)if(!catalyst(s))for(const v of s.k)next.add(v)
   }
   graph.set(k,[...next]);
   for(const v of next){
    add(rev,v,k);refs.set(v,(refs.get(v)||0)+1);
    if(!reached.has(v)){reached.add(v);q.push(v)}
   }
  }
  const done=new Set([root]),stack=[[root,0]],post=[];
  while(stack.length){
   const frame=stack[stack.length-1],adj=graph.get(frame[0]);
   if(frame[1]>=adj.length){post.push(stack.pop()[0]);continue}
   const v=adj[frame[1]++];if(!done.has(v)){stack.push([v,0]);done.add(v)}
  }
  done.clear();const loops=[];
  for(const k of post.reverse()){
   if(done.has(k))continue;
   const group=[k];done.add(k);
   for(let i=0;i<group.length;i++)for(const v of rev.get(group[i])||[])if(!done.has(v)){group.push(v);done.add(v)}
   if(group.length>1||graph.get(k).includes(k))loops.push(group)
  }
  return {count:q.length,recipes:ids.size,terminals,single,loops:loops.sort((a,b)=>b.length-a.length),hot:[...refs].sort((a,b)=>b[1]-a[1]).slice(0,20)}
 }
 return {make,use,options,available,route,pick,yieldOf,catalyst,plan,scan}
}
if(typeof module!=='undefined')module.exports=industry;
