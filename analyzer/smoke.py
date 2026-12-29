"""Test both generated HTML files with an isolated headless Edge profile."""
from pathlib import Path
import tempfile,json,subprocess,re
root=Path(__file__).resolve().parent
edge=Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
work=root/'work'
work.mkdir(exist_ok=True)
profile=Path(tempfile.mkdtemp(dir=work))
args=[str(edge),'--headless=new','--disable-gpu','--disable-background-networking','--no-first-run','--user-data-dir='+str(profile),'--window-size=1440,940','--virtual-time-budget=12000']
script="""
const checks=[];
function check(v,n){if(!v)throw Error(n);checks.push(n)}
function click(a,v){const el=[...document.querySelectorAll('[data-a]')].find(b=>b.dataset.a===a&&(v==null||b.dataset.v===v));if(!el)throw Error(a+' '+v);el.click()}
function change(a,v){let el=document.querySelector('[data-change='+a+']');el.value=v;el.dispatchEvent(new Event('change',{bubbles:true}))}
async function smoke(){
 try{
 check(main.innerText.includes('鱼大'),'boot');
 click('tab','compare');check(main.innerText.includes('极限合成'),'compare');
 change('cap','32');check(plan.steps[0].id.startsWith('avaritia:'),'power cap');change('cap','');
 click('tab','network');check(main.querySelector('svg g[data-a=open]'),'flow diagram');
 click('tab','recipe');click('mark','i|'+fish);$('#body').value='实测：需核对';click('save');
 check(JSON.parse(localStorage.getItem(key)).notes['i|'+fish].text==='实测：需核对','persist');
 const file={schema:1,snapshot:D.snapshot,notes:{['i|'+fish]:{kind:'配方不符',text:'另一条记录',done:false,time:new Date().toISOString()}}};
 await $('#file').onchange({target:{files:[{text:async()=>JSON.stringify(file)}]}});
 check(S.notes['i|'+fish].text.includes('另一条记录'),'import');
 click('locate','i|'+fish);
 $('#search').value='铁板';sidebar();check(first==='igtceu:iron_plate','search');click('open',first);
 click('tab','recipe');change('route','gtceu:bender/bend_iron_to_plate');change('amount','64');change('depth','1');click('tab','list');change('stock','10');check(plan.leaves[0].req===54n,'stock');
 for(const t of ['network','use','capacity','notes','list','recipe']){click('tab',t);check(main.innerText.includes('铁板'),t)}
 click('tab','recipe');click('mark','s|gtceu:bender/bend_iron_to_plate|a|0');click('save');check(Object.keys(S.notes).length===2,'slot');
 check(document.documentElement.scrollWidth<=innerWidth,'layout');
 $('#search').value='Creative Computer';sidebar();check(first==='igtceu:create_computation','en search');click('open',first);
 check(main.innerText.includes('输入电压')&&main.innerText.includes('脉冲命令方块核心')&&main.innerText.includes('高性能计算阵列')&&main.innerText.includes('创造主机')&&main.innerText.includes('附加材料'),'smithing');
 check(plan.leaves.length===3,'three slots');click('related');
 check(main.innerText.includes('64A MAX')&&document.querySelectorAll('.qentry').length===2,'quest linkage');
 change('locale','en_us');check(main.innerText.includes('Creative Computer'),'en quest');
 change('locale','zh_cn');$('#qquery').value='无穷的算力';$('#qfind').requestSubmit();
 check(main.innerText.includes('创造计算机')&&query==='无穷的算力','quest search');
 click('mark','q|30907D7231913ACB');click('save');check(S.notes['q|30907D7231913ACB'],'quest note');
 click('allq');check(document.querySelectorAll('[data-change=chapter] option').length===31,'chapters');
 document.body.innerText='SMOKE_OK '+checks.join(',');
 }catch(err){document.body.innerText='SMOKE_ERROR '+err.stack}
}
"""
for title in ('游玩助手','产业分析器'):
    page=root/(title+'.html')
    test=profile/(title+'.html')
    test.write_text(page.read_text('utf8').replace('async function boot(){',script+'\nasync function boot(){').replace('start(data);','start(data);await smoke();'),'utf8')
    def run(flags,url):
        return subprocess.run(args+flags+[url.as_uri()],capture_output=True,timeout=80,check=True)
    run(['--screenshot='+str(work/(title+'.png'))],page)
    result=run(['--dump-dom'],test).stdout.decode('utf8','replace')
    print(title,result[result.find('<body'):][:330],flush=True)
    if '<body>SMOKE_OK' not in result:raise ValueError('Smoke check failed')
