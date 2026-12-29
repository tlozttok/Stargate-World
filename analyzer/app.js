const lab=MODE==='lab', $=s=>document.querySelector(s), main=$('#main'), dialog=$('#dialog');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const F=n=>BigInt(n).toLocaleString('en-US'), obj=()=>Object.create(null);
const unit=k=>k?.startsWith('f')?' mB':'', title=k=>k?.startsWith('#')?'编程电路 '+k.slice(1):D.names[k]?.[0]||k||'未解析';
const btn=(a,label,v='',cls='',tip='')=>`<button class="${cls}" data-a="${a}" data-v="${esc(v)}" title="${esc(tip)}">${label}</button>`;
const options=(vs,v)=>vs.map(([k,t])=>`<option value="${esc(k)}" ${k==v?'selected':''}>${esc(t)}</option>`).join('');
const sel=(a,vs,v,key='')=>`<select data-change="${a}" data-key="${esc(key)}" style="max-width:100%">${options(vs,v)}</select>`;
const raw=x=>`<div class="raw">${esc(typeof x==='string'?x:JSON.stringify(x,null,2))}</div>`;
const card=(title,html)=>`<section class="card">${title?'<h2>'+title+'</h2>':''}${html}</section>`;
const scanCache=new Map(),back=[],fish='iexpatternprovider:fishbig';
let D,E,R,S,plan,searchList,tab=lab?'network':'recipe',usePage=0,comparePage=0,noteFilter='open',alertTimer,first,stored=true;
const key='gtl.offline.v1.'+MODE;
const base=()=>({root:fish,amount:'1',depth:lab?3:1,seconds:60,limit:350,cap:"",routes:obj(),choice:obj(),stock:obj(),buy:obj(),notes:obj(),stars:[],recent:[],checked:obj()});
function start(data){
 D=data;R=D.recipes;E=industry(D); S=base();
 try{const saved=JSON.parse(localStorage.getItem(key));if(saved?.snapshot===D.snapshot)Object.assign(S,saved);else if(saved){localStorage.setItem(key+'.backup.'+saved.snapshot,JSON.stringify(saved));S.notes=saved.notes||obj();S.stars=(saved.stars||[]).filter(k=>D.names[k])}}catch{stored=false}
 prepBook();searchList=Object.entries(D.names).map(([k,[n]])=>[k,n.toLowerCase(),k.slice(1).toLowerCase(),D.text?.[k]?.[0]?.toLowerCase()||'']);
 $('#load').hidden=true;$('#shell').hidden=false;
 $('#count').textContent=F(Object.keys(R).length)+' 条路线';
 const link=$('#other');link.textContent=lab?'游玩助手 ↗':'产业分析器 ↗';link.href=link.textContent.split(' ')[0]+'.html';
 $('#search').oninput=sidebar;render()
}
function save(){try{S.snapshot=D.snapshot;localStorage.setItem(key,JSON.stringify(S));stored=true}catch{stored=false}}
function tell(s){$('#toast').textContent=s;clearTimeout(alertTimer);alertTimer=setTimeout(()=>$('#toast').textContent='',3400)}
function icon(k){
 const fluid=k?.startsWith('f'),t=title(k),fishPart=t.includes('鱼大');
 const color=D.names[k]?.[1],h=[...t].reduce((s,c)=>s+c.charCodeAt(0),0)%340;
 const c=fishPart?'#ea9951':color?'#'+(color&16777215).toString(16).padStart(6,'0'):'hsl('+h+' 38% 62%)';
 let path=fluid?'<path d="M18 4C15 10 8 15 8 22a10 10 0 0 0 20 0C28 15 21 10 18 4Z"/><path stroke="white" fill="none" d="M12 20q-1 5 4 7"/>':
 fishPart?'<path d="M4 12h5v-3h5V6h8v3h5v5h3v10h-4v4H12v-3H8v-3H4v-4h3v-2H4z"/><path fill="#ffe1a7" stroke="none" d="M12 22h15v3H12z"/><path fill="#203837" d="M21 13h3v4h-3z"/><path fill="#fff" stroke="none" d="M10 13h4v6h-4z"/>':
 /板|布料/.test(t)?'<path d="m4 21 17-10 11 6v5L15 32 4 26Z"/><path d="M4 13 21 4l11 6v4L15 24 4 18z"/><path fill="#fff" opacity=".32" d="M4 13 21 4l11 6-17 10z"/>':
 '<path d="M5 11 18 4l13 7v15l-13 7-13-7z"/><path d="M5 11 18 18l13-7-13-7z" fill="white" fill-opacity=".35"/><path d="M18 18v15l13-7V11z" fill="#163532" fill-opacity=".21"/>';
 return `<svg class="icon" viewBox="0 0 36 36" fill="${c}" stroke="#294743" stroke-width="1.3" stroke-linejoin="round" style="background:#eef2ed">${path}</svg>`
}
function item(k){return D.names[k]?`<div class="part">${icon(k)}${btn('open',esc(title(k)),k,'bare',k.slice(1))}</div>`:esc(title(k))}
function sidebar(){
 const query=$('#search').value.trim().toLowerCase();
 const link=k=>btn('open',icon(k)+esc(title(k))+(unit(k)?' · 液':''),k,k===S.root?'sel':'',k.slice(1));
 const section=(t,ks)=>ks.length?'<div class="tiny">'+t+'</div>'+ks.map(link).join(''):'';
 if(query){
  const words=query.split(/\s+/),hits=searchList.filter(([,n,r,en])=>words.every(w=>n.includes(w)||r.includes(w)||en.includes(w)));
  const score=([,n,r,en])=>n===query||r===query||en===query?0:n.startsWith(query)?1:r.split(':')[1].startsWith(query)?2:3;
  hits.sort((x,y)=>score(x)-score(y));first=hits[0]?.[0];$('#results').innerHTML=section('找到 '+hits.length+' 项 · 显示前 80 项',hits.slice(0,80).map(a=>a[0]))||'<p class="tiny">没有匹配的物品或流体</p>'
 }else{
  first=null;$('#results').innerHTML=section('收藏',S.stars)+section('快速打开',[fish,'igtceu:create_computation','igtceu:lv_machine_hull','igtceu:iron_plate','igtceu:basic_electronic_circuit','fgtceu:sulfuric_acid'].filter(k=>D.names[k]))+section('最近查看',S.recent)
 }
}
function flag(k){
 let n=S.notes[k];return btn('mark',n?(n.done?'✓ 已核':'⚑ 已标'):'⚐ 标记',k,'flag'+(n&&!n.done?' flagged':''),'记录疑问或修正')
}
function routeSelect(k){
 const list=E.available(k,S),id=E.route(k,S);
 if(!id)return '<small>没有可查的上游配方</small>';
 return sel('route',list.map((v,i)=>{
 const r=R[v];return [v,(i+1)+' · '+D.types[r.t]+(v.startsWith('proxy/')?'（代理）':'')+(r.eu?' · '+F(r.eu)+' EU/t':'')+(r.d?' · '+r.d+' t':'')+(E.yieldOf(k,v)?'':' · 待核')+' / '+v.split('/').pop()]
 }),id,k)
}
function metric(a,b){return '<div><small>'+a+'</small><b class="num">'+b+'</b></div>'}
function machine(id){
 const r=R[id],ms=D.machines[r.t]||[],tier=D.volts.findIndex(v=>BigInt(v)>=BigInt(r.eu||0));
 const desc=[r.d?F(r.d)+' tick · '+r.d/20+' 秒':'无基础耗时数据',r.eu?F(r.eu)+' EU/t · '+(tier<0?'超出单安等级':D.tiers[tier]+' 单安参考'):'',r.gen?'发电 '+F(r.gen)+' EU/t':'',r.compute?F(r.compute)+' CWU/t':''].filter(Boolean);
 return `<div class="between wrap"><h2>${esc(D.types[r.t])}</h2>${flag('r|'+id)}</div>
 <p class="muted">${desc.join('　/　')}</p><code>${esc(id)}</code>
 ${ms.length?`<details><summary>可查设备 · ${ms.length} 种，需核定等级和工作条件</summary>${ms.map(([m,t,s])=>'<p>'+esc(title('i'+m))+' <code>'+esc(m)+'</code>'+(s?' · 专用查表':'')+'</p>').join('')}</details>`:''}
 ${r.cond||r.nbt||r.special?`<details ${r.cond?'open':''}><summary>${r.special?'特殊合成 · ':''}配方条件与 NBT</summary>${raw([r.cond,r.nbt].filter(Boolean))}</details>`:''}`
}
function chance(s){return s.p==null?'':s.p===0?'不消耗':(100*s.p/s.m).toFixed(3).replace(/\.?0+$/,'')+'%'+(s.b?' · 等级加成 '+s.b+'/'+s.m:'')}
function slots(id,out=false){
 const r=R[id],side=out?'o':'a',list=r[side];
 const group=new Map();
 list.forEach((s,i)=>{const key=r.roles||s.k.length>1||s.x?i:JSON.stringify(s);if(group.has(key))group.get(key).repeat++;else group.set(key,{s,i,repeat:1})});
 return [...group.values()].map(({s,i,repeat})=>{
  const k=E.pick(s,id,i,S), tool=!out&&E.catalyst(s),txt=chance(s)||(tool?'工具 · 耐久另计':'');
  const alts=!out&&s.k.length>1?sel('choice',s.k.map(v=>[v,title(v)+' / '+v.slice(1)]),k,id+'|'+i):'';
  const note=s.t?.join(' / ')||'';
  return `<div class="slot"><div>${!out&&r.roles?'<span class="pill">'+['模板','基底','附加材料'][i]+'</span>':''}${k?item(k):s.c!=null?'编程电路 '+s.c:'<b class="amber">未解析槽位</b>'}
  ${note?'<code>'+esc(note)+'</code>':''}${alts}${s.x?'<details><summary>需核对附加约束</summary>'+raw(s.x)+'</details>':''}</div>
  <div style="text-align:right"><b class="num">${F(BigInt(s.n)*BigInt(repeat))}${unit(k)}</b>${repeat>1?'<br><small>'+repeat+' 个同类槽</small>':''}${txt?'<br><small class="pill">'+txt+'</small>':''}</div>
  ${flag('s|'+id+'|'+side+'|'+i)}</div>`
 }).join('')||'<p class="muted">接口没有给出固定槽位</p>'
}
function recipe(){
 const k=S.root,id=E.route(k,S);
 if(!id&&E.options(k).length)return card('已超出单机功率上限','<p>调整计算范围中的功率上限，或将这项材料作为外购。</p>');
 if(!id)return card('没有已知生产配方','<p>可将此项列为外购或采集。也可在用途页查看消耗它的工艺。</p>');
 return card('',`<div class="between wrap"><h2>生产路线 <small> / ${E.available(k,S).length} 条</small></h2>${btn('tab','对比路线','compare','bare')}</div>
 <div style="margin-bottom:18px">${routeSelect(k)}</div>${machine(id)}
 <p style="margin:18px 0 8px"><span class="pill">产出</span>　每批</p>${slots(id,true)}
 <p style="margin:18px 0 8px"><span class="chip">投入</span>　每批</p>${slots(id)}`)
}
function overview(){
 const p=plan,e=p.energy,total=p.steps.reduce((s,x)=>s+x.machines,0n);
 return `<section class="card hero"><div class="between"><b>选定路线 · ${S.depth} 层</b><small>基础配方</small></div>
 <small>总用电量 / EU</small><div class="big">${F(e.spent)}</div>
 <div class="metrics">${metric('加工步骤',p.steps.length)}${metric('备料行数',p.leaves.length)}${metric('设备估算',F(total)+' 台')}${metric('无计时批次',F(e.manual))}</div>
 <p class="muted">按各步骤独占设备、${S.seconds} 秒窗口估算。无耗时数据的工序不计台数。</p></section>
 ${card('计算范围',`<div class="control"><label>目标数量${unit(S.root)}<input data-change="amount" inputmode="numeric" value="${S.amount}"></label>
 <label>展开层数${sel('depth',[1,2,3,4,5,6,8,12,20,50].map(x=>[x,x+' 层']),S.depth)}</label>
 <label>周期 / 秒<input data-change="seconds" value="${S.seconds}" inputmode="numeric"></label></div>
 <label style="margin:10px 0">单机功率上限${sel('cap',[['','不限'],...D.volts.map((v,i)=>[String(v),D.tiers[i]+' · '+F(v)+' EU/t'])],S.cap||'')}</label>
 <p class="muted">整批取整 · 不超频 · 不抵扣副产物</p>
 <div class="actions">${btn('tab','查看备料','list','primary')}${btn('csv','导出 CSV')}</div>`)}
 ${p.errors.length||p.cycles.length?card('需要核对',`<p>${p.errors.length} 项提醒 · ${p.cycles.length} 处循环</p>${btn('tab','查看明细 →','list','bare')}`):''}
 ${card('使用提示','<p class="muted">按 / 搜索，回车打开。点击原料名称查看上游。标记保存在本机浏览器，建议定期备份。</p>'+btn('help','查看计算规则','','bare'))}`
}
function compare(){
 const routes=E.available(S.root,S);if(!routes.length)return card('暂无符合条件的路线','可检查单机功率上限及生产来源。');
 comparePage=Math.min(comparePage,Math.floor((routes.length-1)/16));
 return card('按当前目标数量对比',`<div class="between"><small>共 ${routes.length} 条 · 第 ${comparePage+1} 页</small><span>${comparePage?btn('cp','上一页',comparePage-1):''} ${routes.length>(comparePage+1)*16?btn('cp','下一页',comparePage+1):''}</span></div>`+`<p class="muted">只比较本工序，未扣库存。可切换选定路线后查看整条产线。</p>`+routes.slice(comparePage*16,comparePage*16+16).map(id=>{
  const r=R[id],y=E.yieldOf(S.root,id),n=y?(BigInt(S.amount)+y-1n)/y:0n;
  return `<div class="card"><div class="between wrap"><b>${esc(D.types[r.t])}</b>${btn('select',E.route(S.root,S)===id?'已选路线':'采用路线',id,E.route(S.root,S)===id?'primary':'')}</div>
  <code>${esc(id)}</code><div class="metrics">${metric('批次',y?F(n):'待核')}${metric('用电 / EU',y&&r.eu?F(n*BigInt(r.eu)*BigInt(r.d||0)):'—')}${metric('基础时长 / tick',y&&r.d?F(n*BigInt(r.d)):'—')}${metric('单批确定产出',F(y))}</div><details><summary>对比原料及条件</summary>${machine(id)}${slots(id)}</details></div>`
 }).join(''))
}
function list(){
 const p=plan;
 const pair=([k,n])=>`<div class="line">${item(k)}<b class="num">${F(n)}${unit(k)}</b></div>`;
 const line=(l,i)=>{
  const {k,stop,req,detail}=l,token=[S.root,S.amount,k,String(req),i].join('|');
  return `<div class="line wrap"><input aria-label="已备齐" type="checkbox" data-change="checked" data-key="${esc(token)}" ${S.checked[token]?'checked':''}><div style="flex:1;min-width:110px">${item(k)}<small>${esc(stop)} ${esc(detail)}</small></div>
  <b class="num">${F(req)}${unit(k)}</b>${k&&stop!=='需核对'&&stop!=='循环切口'?stock(k):''}${k?flag('i|'+k):''}</div>`
 };
 return card('',`<div class="between wrap"><h2>采购与采集清单</h2>${btn('clear','清空勾选')}</div>
 <p class="muted">净缺口已扣库存。右侧输入现有总量，回车确认。勾选仅记进度。</p>
 ${p.leaves.map(line).join('')||'<p>已无缺口</p>'}
 <details><summary>库存台账 · ${Object.keys(S.stock).length}</summary>${[...new Set([S.root,...Object.keys(S.stock)])].map(k=>'<div class="line">'+item(k)+stock(k)+'</div>').join('')}</details>`)+
 (p.cycles.length||p.errors.length?card('检查项',p.cycles.map(c=>`<div class="notice">${esc(title(c.from))} → ${esc(title(c.to))} · 回到上游，按需从外部提供 ${F(c.n)}${unit(c.to)}</div>`).join('')+p.errors.map(t=>'<p>'+esc(t)+'</p>').join('')):'')+
 card('工具、模具与电路',`<p class="muted">按并行台数预留，跨工序不共用。磨损另计。</p>${[...p.equipment].map(pair).join('')||'无'}`)+
 card('结余和确定副产物',[...p.extras].map(pair).join('')||'无')+
 card('已用库存',[...p.supplies].map(pair).join('')||'无')
}
function stock(k){return `<input class="stock" title="现有库存总量" aria-label="库存 ${esc(title(k))}" placeholder="已有数量" inputmode="numeric" data-change="stock" data-key="${esc(k)}" value="${S.stock[k]||''}">`}
function facilities(){
 const steps=plan.steps,all=steps.slice().sort((a,b)=>a.ticks>b.ticks?-1:a.ticks<b.ticks?1:0),top=all[0]?.ticks||1n;
 return card('产能与负荷',`<p class="muted">按总机时排序。设备独占、满速连续运行。实际交货时间还受前后工序、供电和物流影响。</p>
 <div class="metrics">${metric('全部设备同时运行 / EU/t',F(plan.energy.watts))}${metric('发电 / EU',F(plan.energy.made))}</div>
 ${all.map(x=>`<div class="line">${item(x.k)}<span class="num">${x.ticks?F(x.machines)+' 台':'无计时'}</span></div>
 <p class="muted">${esc(D.types[x.r.t])} · ${F(x.runs)} 批 · ${F(x.ticks)} tick · ${F(x.work)} EU</p>
 <div class="bar"><div style="width:${Number(x.ticks*1000n/top)/10}%"></div></div>
 <details><summary>每分钟产能与设备</summary><p>单台每分钟 ${x.r.d?(Number(1200n*x.y)/x.r.d).toLocaleString('zh-CN',{maximumFractionDigits:4})+unit(x.k):'未知'}</p>${machine(x.id)}</details>`).join('')}`)
}
function diagram(){
 const x=plan.steps[0];
 if(!x)return '';
 const distinct=new Map();
 for(const e of x.edges)if(e.v&&!e.tool)distinct.set(e.v,(distinct.get(e.v)||0n)+e.qty);
 const branches=[...distinct].slice(0,12);
 if(!branches.length)return '';
 const height=Math.max(112,branches.length*39),mid=height/2;
 function box(k,y,q){
  const n=title(k),b=esc(n.length>13?n.slice(0,12)+'…':n);
  return `<g data-a="open" data-v="${esc(k)}" style="cursor:pointer"><title>${esc(n)} · ${F(q)}${unit(k)}</title><rect x="1" y="${y-15}" width="215" height="30" fill="#f1f6f3" stroke="#d3e2db" rx="6"/><text x="10" y="${y+5}" font-size="13" fill="#143e38">${b}</text><text x="208" y="${y+4}" font-size="11" text-anchor="end" fill="#426e64">${F(q).length<9&&n.length<10?F(q):''}</text></g>`
 }
 const lines=branches.map(([k,q],i)=>{
  const y=mid+(i-(branches.length-1)/2)*39;
  return `<path d="M216 ${y} C268 ${y},258 ${mid},312 ${mid}" fill="none" stroke="#7baf9c" stroke-width="1.5"/>`+box(k,y,q)
 }).join('');
 return card('当前工序 · 物料流',`<svg viewBox="0 0 580 ${height}" width="100%">${lines}<path fill="#177762" d="M304 ${mid-5}l10 5-10 5z"/><rect x="314" y="${mid-35}" width="262" height="70" fill="#123f3d" rx="9"/><text x="445" y="${mid-8}" font-size="14" text-anchor="middle" fill="#dcf8a0">${esc(title(x.k).slice(0,16))}</text><text x="445" y="${mid+16}" font-size="12" text-anchor="middle" fill="white">${esc(D.types[x.r.t].slice(0,17))} · ${F(x.runs).length<10?F(x.runs)+' 批':'多批'}</text></svg><small>点击左侧原料继续向上游查看。最多显示 12 种消耗品。</small>`)
}
function network(){
 let scan='';
 if(lab){
  if(!scanCache.has(S.root))scanCache.set(S.root,E.scan(S.root));
  const g=scanCache.get(S.root);
  const group=xs=>xs.slice(0,35).map(k=>btn('open',esc(title(k)),k,'bare',k.slice(1))).join(' ');
  scan=card('上游全网 · 全部候选路线',`<p class="muted">包含标签替代、回收和概率产物，不含催化剂。统计范围可能远大于实际必需的产业链。</p>
  <div class="metrics">${metric('物品与流体',F(g.count))}${metric('候选工艺',F(g.recipes))}${metric('循环分组',F(g.loops.length))}${metric('仅一条来源',F(g.single.length))}</div>
  <details><summary>依赖最多的材料 · 按直接下游种类</summary>${g.hot.map(([k,n])=>'<div class="line">'+item(k)+F(n)+'</div>').join('')}</details>
  <details><summary>强连通分量 · 最多列 10 组</summary>${g.loops.slice(0,10).map(xs=>'<p>'+xs.length+' 项，示例</p>'+group(xs)).join('')}</details>
  <details><summary>无已知生产工艺 · ${g.terminals.length} 项</summary>${group(g.terminals)}</details>
  <details><summary>单一来源示例</summary>${group(g.single)}</details>`)
 }
 return diagram()+scan+card('本次选用的生产链',`<p class="muted">按离目标最近的层级合并。默认优先确定产出和简单工艺，可逐项换线或改为外购。</p>
 ${Object.keys(S.buy).map(k=>'<div class="line">'+item(k)+btn('buy','恢复自产',k)+'</div>').join('')}
 ${plan.steps.map(x=>`<div class="card"><div class="line wrap"><span class="pill">L${x.level+1}</span>${item(x.k)}<b class="num">${F(x.runs)} 批</b>${x.k!==S.root?btn('buy','外购',x.k):''}</div>
 ${routeSelect(x.k)}<div class="line wrap"><small>需求 ${F(x.want)} · 缺口 ${F(x.req)}${unit(x.k)}</small>${stock(x.k)}${flag('r|'+x.id)}</div>
 <div class="flow">${x.edges.map(e=>`<div class="between wrap">${e.v?item(e.v):e.s.c!=null?'电路 '+e.s.c:'待核对'}${e.s.k.length>1?sel('choice',e.s.k.map(k=>[k,title(k)]),e.v,x.id+'|'+e.i):''}
 <small>${e.cycle?'循环':e.tool?'预留':e.s.x?'待核对':''}</small><b class="num">${F(e.qty)}${unit(e.v)}</b></div>`).join('')}</div></div>`).join('')||'目标无需继续展开'}`)
}
function uses(){
 const ids=E.use.get(S.root)||[],page=ids.slice(usePage*15,usePage*15+15);
 return card('',`<div class="between wrap"><h2>下游工艺 · ${ids.length} 条</h2><div>${usePage?btn('page','上一页',usePage-1):''} ${ids.length>(usePage+1)*15?btn('page','下一页',usePage+1):''}</div></div>`+page.map(id=>{
 const r=R[id];return `<div class="card"><div class="between"><b>${esc(D.types[r.t])}</b>${flag('r|'+id)}</div><code>${esc(id)}</code>
 ${[...new Set(r.o.flatMap(s=>s.k))].slice(0,15).map(k=>'<div class="line">'+item(k)+btn('follow','设为目标',id+'|'+k)+'</div>').join('')}
 <details><summary>加工详情</summary>${machine(id)}${slots(id)}${slots(id,true)}</details></div>`
 }).join(''))
}
const kinds=['配方不符','材料或数量','设备与条件','名称或翻译','其他观察'];
function describe(key){
 const [scope,id,side,i]=key.split('|');if(scope==='q')return '任务 · '+(D.quests?.[id]?.zh_cn.title||'')+' · '+id;
 const s=scope==='s'&&R[id]?.[side]?.[i];
 if(s)return id+' · '+(side==='a'?'投入':'产出')+'槽 '+(Number(i)+1)+' · '+(s.t?.join(' / ')||(s.c!=null?'电路 '+s.c:title(s.k[0])))+' × '+s.n;
 if(scope==='i')return title(id)+' · '+id.slice(1);
 return id+(scope==='s'?' · '+(side==='a'?'投入':'产出')+'槽 '+(Number(i)+1):'')
}
function edit(key){
 const n=S.notes[key]||{kind:kinds[0],text:'',done:false};
 dialog.innerHTML=`<div class="between"><h2>标记与核对</h2>${btn('close','关闭')}</div><p>${esc(describe(key))}</p>
 <label>问题类型${sel('category',kinds.map(x=>[x,x]),n.kind)}</label>
 <label>观察与修正建议<textarea id="body" rows="6" maxlength="8000" placeholder="例如 JEI 实际需要 2 个…">${esc(n.text)}</textarea></label>
 <label class="row"><input id="done" style="width:auto" type="checkbox" ${n.done?'checked':''}>已处理</label>
 <div class="between">${S.notes[key]?btn('delete','删除标记',key):'<span></span>'}${btn('save','保存标记',key,'primary')}</div>`;
 dialog.showModal();$('#body').focus()
}
function notes(){
 return card('',`<div class="between wrap"><h2>核对记录</h2>${sel('filter',[['open','待处理'],['done','已处理'],['all','全部']],noteFilter)}</div>
 <div class="actions">${btn('export','导出标记 JSON','','primary')}${btn('import','导入标记')}</div>
 <p class="muted">两个页面各自保存标记。用 JSON 合并，冲突时保留本地内容并附加备注。</p>`+
 (Object.entries(S.notes).filter(([k,n])=>noteFilter==='all'||n.done===(noteFilter==='done')).sort((a,b)=>b[1].time.localeCompare(a[1].time)).map(([k,n])=>
 `<div class="card"><div class="between"><span class="pill ${n.done?'':'amber'}">${esc(n.kind)}</span><small>${esc(n.time.slice(0,10))}</small></div><b>${esc(describe(k))}</b>
 <p style="white-space:pre-wrap">${esc(n.text)}</p><div class="actions">${btn('mark','编辑',k)}${btn('locate','定位',k)}${btn('done',n.done?'重新打开':'标为已处理',k)}</div></div>`).join('')||'<p style="margin:25px 0">此筛选下暂无标记。点击配方、材料或槽位旁的 ⚐ 开始记录。</p>'))
}
function render(){
 const k=S.root;plan=E.plan(k,S.amount,S);sidebar();
 const open=Object.values(S.notes).filter(n=>!n.done).length;
 const pages={recipe:['配方',recipe],...(D.quests?{book:['任务书',book]}:{}),compare:['路线对比',compare],network:['生产链',network],list:['备料',list],capacity:['产能',facilities],use:['用途',uses],notes:['标记 '+open,notes]};
 main.innerHTML=`<header><span>GTL　 /　${lab?'产业研究':'游玩工具'}　 /　${unit(k)?'流体':'物品'}</span><div class="actions">${back.length?btn('back','← 返回'):''}${btn('help','说明')}${btn('reset','重置计划')}${btn('tab','⚑ 标记 '+open,'notes',open?'flagged':'')}</div></header>
 ${!stored?'<div class="notice">浏览器本地存储不可用，关闭前请导出标记。</div>':''}
 <div class="head">${icon(k)}<div style="flex:1;min-width:120px"><h1>${esc(title(k))}</h1><code>${esc(k.slice(1))}</code></div>${btn('star',S.stars.includes(k)?'★ 已收藏':'☆ 收藏',k)}${flag('i|'+k)}</div>
 <div class="tabs">${Object.entries(pages).map(([id,[label]])=>btn('tab',label,id,'tab '+(id===tab?'on':''))).join('')}</div>
 <div class="layout"><div>${tab==='recipe'?itemText():''}${pages[tab][1]()}</div><aside>${overview()}</aside></div>`
}
function download(name,type,text){
 const a=document.createElement('a'),url=URL.createObjectURL(new Blob([text],{type}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000)
}
function csv(){
 const p=plan;
 const rows=[['类型','物品或工艺','注册名','数量','单位','批次','基础用电 EU','设备数','备注'],['目标',title(S.root),S.root.slice(1),S.amount,unit(S.root)||'件','','','','周期 '+S.seconds+' 秒，展开 '+S.depth+' 层']];
 for(const l of p.leaves)rows.push(['备料',title(l.k),l.k?.slice(1),l.req,unit(l.k)||'件','','','',[l.stop,l.detail].filter(Boolean).join(' ')]);
 for(const x of p.steps)rows.push(['加工',title(x.k),x.id,x.req,unit(x.k)||'件',x.runs,x.work,x.machines,D.types[x.r.t]]);
 for(const [label,m] of [['预留',p.equipment],['余量',p.extras],['已用库存',p.supplies]])for(const [k,n] of m)rows.push([label,title(k),k.startsWith('#')?k:k.slice(1),n,unit(k)||'件']);
 for(const e of p.errors)rows.push(['注意',e]);
 download('GTL-'+S.root.split(':')[1]+'.csv','text/csv','\ufeff'+rows.map(r=>r.map(v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n'))
}
function go(k){
 comparePage=0;
 if(!D.names[k])return;
 if(k!==S.root)back.push([S.root,S.amount,tab,window.scrollY]);
 S.root=k;S.amount='1';delete S.buy[k];usePage=0;tab='recipe';S.recent=[k,...S.recent.filter(v=>v!==k)].slice(0,9);
 $('#search').value=''
}
function help(){
 dialog.innerHTML=`<div class="between"><h2>计算规则</h2>${btn('close','关闭')}</div>
 <p>数据来自 ${esc(D.snapshot)}。无需联网，页面不会操作游戏。候选配方包含电炉代理和注册的工作台路线，不替你调用 AE2 自动合成。</p>
 <p>单机上限仅按配方 EU/t 筛生产路线，不限制全网统计、用途列表和未标用电的工艺，也不检查机器本体等级。默认选择是按确定产出、工艺类型和槽位数排序的示例，未做全局优化。库存、外购、路线与材料选择会保留，重置计划可清除。</p>
 <p>每个目标选一条配方，各工序先合并相同需求再扣库存，向上整批取整。确定副产物单列，概率产物不抵扣；NBT、复杂谓词和未知产出须核对。工具按预留量列示。</p>
 <p>按 20 tick/s 计算，台数为批次 × 基础 tick ÷ 周期 tick 后向上取整，按持续流量估算。未模拟机器特性、供电损耗、超频、物流、库存到货和特殊机器动态规则。</p>
 <p>最多展开 350 个加工节点，碰到已在当前路径的物品会切断循环并列入外部需求。全网统计为所有路线的并集，不代表必需品。</p>
 <p>本地文件存储因浏览器而异，换路径或清缓存前导出标记。标记只作批注，不会改动原始数据。</p>`;
 dialog.showModal()
}
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-a]');if(!b||!S)return;
 const {a,v}=b.dataset;let y=window.scrollY;
 if(a==='help')return help();
 if(a==='related')return openBook('related');
 if(a==='allq')return openBook('all');
 if(a==='quest')return openBook('all',v);
 if(a==='qpage'){qpage=Number(v);render();window.scrollTo(0,0);return}
 if(a==='mark')return edit(v);
 if(a==='close')return dialog.close();
 if(a==='csv')return csv();
 if(a==='import')return $('#file').click();
 if(a==='export')return download('GTL-标记-'+MODE+'.json','application/json',JSON.stringify({schema:1,snapshot:D.snapshot,notes:S.notes},null,2));
 if(a==='open'){go(v);y=0}
 if(a==='tab'){if(v==='book')return openBook('related');tab=v;y=0}
 if(a==='cp'){comparePage=Number(v);y=0}
 if(a==='page'){usePage=Number(v);y=0}
 if(a==='follow'){const [id,k]=v.split('|');go(k);S.routes[k]=id;if(!E.available(k,S).includes(id)){S.cap='';tell('已取消功率上限以显示指定路线')}y=0}
 if(a==='star')S.stars=S.stars.includes(v)?S.stars.filter(k=>k!==v):[v,...S.stars];
 if(a==='buy'){if(S.buy[v])delete S.buy[v];else S.buy[v]=true}
 if(a==='select'){S.routes[S.root]=v;tab='recipe';y=0}
 if(a==='back'&&back.length){comparePage=0;[S.root,S.amount,tab,y]=back.pop();usePage=0}
 if(a==='clear')S.checked=obj();
 if(a==='reset'){comparePage=0;
  if(!confirm('重置目标数量、库存、工艺选择和备料勾选？标记与收藏保留。'))return;
  S={...base(),root:S.root,stars:S.stars,notes:S.notes,recent:S.recent};back.length=0;y=0
 }
 if(a==='delete'){if(!confirm('删除这条标记？'))return;delete S.notes[v];dialog.close()}
 if(a==='done'){S.notes[v].done=!S.notes[v].done;S.notes[v].time=new Date().toISOString()}
 if(a==='save'){
  S.notes[v]={subject:describe(v),kind:dialog.querySelector('select').value,text:$('#body').value,done:$('#done').checked,time:new Date().toISOString()};
  dialog.close();tell('标记已记录')
 }
 if(a==='locate'){
  const [scope,id]=v.split('|');if(scope==='q')return D.quests?.[id]?openBook('all',id):tell('此快照未找到该任务');
  const k=scope==='i'?id:R[id]?.o.flatMap(s=>s.k)[0];
  if(!k||!D.names[k]){
   if(R[id]){dialog.innerHTML=btn('close','关闭')+machine(id)+slots(id)+slots(id,true);return dialog.showModal()}
   return tell('当前快照无法定位')
  }
  go(k);if(scope!=='i'){S.routes[k]=id;if(!E.available(k,S).includes(id)){S.cap='';tell('已取消功率上限以显示标记路线')}}y=0
 }
 save();render();window.scrollTo(0,y)
});
document.addEventListener('change',e=>{
 const el=e.target,{change:a,key:k}=el.dataset,v=el.value;
 if(!a||a==='category')return;
 if(a==='chapter')return openBook(v);
 if(a==='locale'){lang=v;render();return}
 if(a==='route')S.routes[k]=v;
 if(a==='choice')S.choice[k]=v;
 if(a==='filter')noteFilter=v;
 if(a==='cap'){S.cap=v;comparePage=0}
 if(a==='depth')S.depth=Number(v);
 if(a==='checked'){if(el.checked)S.checked[k]=true;else delete S.checked[k];save();return}
 if(['stock','amount','seconds'].includes(a)){
  if(a==='stock'&&(v===''||v==='0'))delete S.stock[k];
  else if(!/^[1-9]\d{0,29}$/.test(v)||a==='seconds'&&Number(v)>1e9){tell('请输入有效正整数，库存可留空');return render()}
  else if(a==='stock')S.stock[k]=v;else S[a]=v
 }
 save();render()
});
document.addEventListener('keydown',e=>{
 if(dialog.open||e.target.id==='qquery')return;
 if(e.key==='/'&&!e.target.matches('input,select,textarea')){e.preventDefault();$('#search').focus();$('#search').select()}
 if(e.target===$('#search')){
  if(e.key==='Enter'&&first){go(first);save();render();window.scrollTo(0,0);$('#search').blur()}
  if(e.key==='Escape'){$('#search').value='';sidebar()}
 }else if(e.key==='Enter'&&e.target.matches('input'))e.target.blur()
});
$('#file').onchange=async e=>{
 try{
 const file=e.target.files[0];if(!file)return;
 if(file.size>10000000)throw Error('文件过大');
 const x=JSON.parse(await file.text());
 if(x.schema!==1||!x.notes||typeof x.notes!=='object'||Array.isArray(x.notes))throw Error('不支持的格式');
 if(x.snapshot!==D.snapshot&&!confirm('数据版本不同，仍导入标记？'))return;
 const merged=Object.assign(obj(),S.notes);
 let n=0;
 for(const [k,v] of Object.entries(x.notes)){
  if(!/^[irsq]\|[^|]+(?:\|[ao]\|\d+)?$/.test(k)||!kinds.includes(v.kind)||typeof v.text!=='string'||typeof v.time!=='string'||typeof v.done!=='boolean')throw Error('标记内容无效');
  const prev=merged[k];
  if(!prev)merged[k]=v;
  else if(prev.text===v.text&&prev.kind===v.kind){if(prev.time<v.time)merged[k]=v;else continue}
  else{const appendix='【导入 · '+v.kind+'】'+v.text;if(prev.text.includes(appendix))continue;merged[k]={...prev,text:prev.text+'\n'+appendix,done:false,time:new Date().toISOString()}}
  n++
 }
 S.notes=merged;noteFilter='all';tab='notes';save();render();tell('合并 '+n+' 条记录')
 }catch(err){tell('导入失败 · '+err.message)}
 finally{e.target.value=''}
};
