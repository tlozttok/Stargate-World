let chapter='related',query='',lang='zh_cn',qpage=0,focusQuest='';
const qrefs=new Map(),qindex=new Map(),after=new Map();
function pushKey(map,k,v){if(!map.has(k))map.set(k,[]);map.get(k).push(v)}
function prepBook(){
 for(const [id,q] of Object.entries(D.quests||{})){
  for(const k of Object.keys(q.items))pushKey(qrefs,'i'+k,id);
  for(const pre of q.dependencies)pushKey(after,pre,id);
  const ids=Object.keys(q.items);
  qindex.set(id,[id,...ids,...ids.map(k=>title('i'+k)),...ids.map(k=>D.text['i'+k]?.[0]),...['zh_cn','en_us'].flatMap(l=>[q[l].title,q[l].subtitle,q[l].description])].join(' ').toLowerCase())
 }
}
function itemText(){
 const [en,zhLines,enLines,zhMore,enMore]=D.text?.[S.root]||[];
 if(!en)return '';
 const ids=qrefs.get(S.root)||[];
 const variants=more=>Object.entries(more||{}).map(([k,lines])=>'<details><summary>'+({shift:'Shift',ctrl:'Ctrl',alt:'Alt',shiftCtrl:'Shift + Ctrl'})[k]+' · 展开提示</summary><div class="booktext">'+esc(lines.join('\n'))+'</div></details>').join('');
 return card('', '<div class="between wrap"><h2>'+(unit(S.root)?'流体名称':'物品简介')+'</h2>'+btn('related','相关任务 · '+ids.length,'','primary')+'</div>'+
 '<code>'+esc(en)+'</code><div class="booktext">'+esc(zhLines.join('\n'))+'</div>'+
 variants(zhMore)+(enLines.length?'<details><summary>英文提示</summary><div class="booktext">'+esc(enLines.join('\n'))+'</div>'+variants(enMore)+'</details>':'')+
 (unit(S.root)?'':'<small>默认物品栈 · 相同提示仅展示一次，特殊 NBT 与世界状态可能改变说明。</small>'))
}
function questContent(text){
 return '<div class="booktext">'+esc(text).replace(/\{image:ftbquests:textures\/picture\/(\d+\.png)[^}]*\}/g,(s,n)=>D.pics[n]?'<img loading="lazy" alt="任务图示 '+n+'" src="data:image/png;base64,'+D.pics[n]+'">':s)+'</div>'
}
function qlink(k){
 const q=D.quests[k];return q?btn('quest',esc(q[lang].title),k,'bare',k):'<code>'+esc(k)+' · 未找到</code>'
}
function questEntry(id,open){
 const q=D.quests[id],t=q[lang],ch=D.chapters[q.chapter][lang];
 const links=(label,ids)=>ids?.length?'<p><small>'+label+'</small> '+ids.map(qlink).join(' · ')+'</p>':'';
 const contents=(label,items)=>items.length?'<p><b>'+label+'</b></p>'+items.map(a=>{
  const rid=typeof a.item==='string'?a.item:a.item?.id;
  const count=a.count??a.item?.Count??1;
  return rid?'<div class="line">'+item('i'+rid)+'<small>'+esc(rid)+'</small><b>× '+esc(count)+'</b></div>':'<p class="muted">'+esc(a.type==='checkmark'?'手动确认':a.dimension||a.type)+'</p>'
 }).join(''):'';
 return '<details class="qentry" '+(open?'open':'')+'><summary>'+esc(t.title)+'　<small>'+esc(ch.title)+'</small></summary><div class="between wrap"><code>'+esc(id)+'</code>'+flag('q|'+id)+'</div>'+
 (t.subtitle?'<strong>'+esc(t.subtitle)+'</strong>':'')+questContent(t.description)+
 contents('任务目标',q.tasks)+contents('奖励',q.rewards)+links('前置',q.dependencies)+links('后续',after.get(id))+links('正文链接',q.pageLinks)+
 '<details><summary>任务条件与奖励原始字段</summary>'+raw([q.tasks,q.rewards])+'</details></details>'
}
function book(){
 const chapters=Object.entries(D.chapters).sort((a,b)=>a[1].order-b[1].order);
 const choices=[['related','当前物品 · '+(qrefs.get(S.root)||[]).length+' 条'],['all','全部章节 · '+qindex.size+' 条'],...chapters.map(([id,ch])=>[id,ch[lang].group+' / '+ch[lang].title])];
 const keys=chapter==='related'?qrefs.get(S.root)||[]:chapter==='all'?chapters.flatMap(([,ch])=>ch.quests):D.chapters[chapter].quests;
 const shown=focusQuest?[focusQuest]:keys.filter(id=>query.toLowerCase().trim().split(/\s+/).every(w=>qindex.get(id).includes(w)));
 const page=shown.slice(qpage*15,qpage*15+15);
 return card('FTB 任务书','<div class="actions">'+sel('chapter',choices,chapter)+sel('locale',[['zh_cn','简体中文'],['en_us','English']],lang)+'</div>'+
 '<form id="qfind" class="row" style="margin:12px 0"><input id="qquery" style="flex:1" aria-label="搜索任务" placeholder="全书搜索标题、正文、物品或 ID" value="'+esc(query)+'"><button class="primary">搜索</button></form>'+
 '<div class="between wrap"><small>'+shown.length+' 条 · 包含隐藏任务及剧透</small><div>'+btn('related','当前物品')+' '+btn('allq','全书')+'</div></div>'+
 (page.map(id=>questEntry(id,shown.length<4)).join('')||'<p>此范围没有对应任务。可切换全书或按正文搜索。</p>')+
 '<div class="actions">'+(qpage?btn('qpage','上一页',qpage-1):'')+(shown.length>(qpage+1)*15?btn('qpage','下一页',qpage+1):'')+'</div>')
}
function openBook(where,id='',search=''){
 chapter=where;focusQuest=id;qpage=0;query=search;tab='book';render();window.scrollTo(0,0)
}
document.addEventListener('submit',event=>{
 if(event.target.id==='qfind'){event.preventDefault();openBook('all','',$('#qquery').value)}
});
