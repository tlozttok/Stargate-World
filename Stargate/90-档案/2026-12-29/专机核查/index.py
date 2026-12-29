from pathlib import Path
import zipfile,json,hashlib,csv,collections
root=Path(__file__).resolve().parents[4]
snap=root/'data/snapshot-12110347055781877730'
out=Path(__file__).parent
def read(table):
    for l in (snap/(table+'.jsonl')).open(encoding='utf8'):
        r=json.loads(l)
        yield r['id'],r['data']
def write(name,head,data):
    with (out/name).open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f);w.writerow(head);w.writerows(data)
m=dict(read('machines'))
s=dict(read('structures'))
names={i:d['name'] for i,d in read('item_text_zh_cn')}
c=collections.Counter(d['type'] for _,d in read('recipes'))
p=collections.Counter(d['type'] for _,d in read('proxy_recipes'))
rows=[]
for i in sorted(m.keys()|s.keys()):
    d=m.get(i,{})
    t=d.get('types',[])
    rows.append([i,names.get(i,''),int(i in m),int(i in s),d.get('multiblock',''),'|'.join(t),sum(c[x] for x in set(t)),sum(p[x] for x in set(t))])
write('机器覆盖底表.csv',['ID','名称','机器登记','结构登记','多方块','配方类型','关联主表行数','关联代理行数'],rows)
print(len(m),len(s),len(rows),sum(r[2] and not r[6] for r in rows),sum(bool(r[4]) and not r[6] for r in rows))
hits=[];jarlog=[]
for f,h in json.loads((snap/'mods.sha256.json').read_text('utf8')).items():
    if not f.startswith(('gtlcore-','gtladditions-','gtceu-')):continue
    jar=root.parent/'.minecraft/versions/GregTech Leisure-2/mods'/f
    if hashlib.sha256(jar.read_bytes()).hexdigest()!=h:raise ValueError(f)
    z=zipfile.ZipFile(jar)
    classes=[x for x in z.namelist() if x.endswith('.class')]
    keys='beforeWorking afterWorking onWorking onRecipeFinish fullModifyRecipe recipeModifier createRecipeLogic onStructureFormed onStructureInvalid subscribeServerTick getRecipeLogic getMaxParallel getRecipeModifiers'.split()
    n=0
    for x in classes:
        b=z.read(x)
        tags=[k for k in keys if k.encode() in b]
        if tags or 'mixin' in x.lower():
            hits.append([f,x,'|'.join(tags)]);n+=1
    jarlog.append([f,h,len(classes),n])
write('类线索.csv',['包','类文件','字节串命中'],hits)
write('扫描范围.csv',['包','SHA256','类数','候选数'],jarlog)
print(jarlog)
