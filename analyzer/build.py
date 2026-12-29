"""Compile an immutable runtime snapshot into two self-contained offline pages."""
from pathlib import Path
import base64,gzip,json,re,sqlite3,zipfile,argparse,hashlib
from collections import defaultdict
ROOT=Path(__file__).resolve().parent
MC=ROOT.parents[1]/'.minecraft'
def dump(v):
    return json.dumps(v,ensure_ascii=False,separators=(',',':'))
def lang():
    result={}
    def merge(raw):
        try: result.update(json.loads(raw.decode('utf-8-sig'),strict=False))
        except (UnicodeError,ValueError): pass
    for code in ('en_us','zh_cn'):
        index=json.loads((MC/'assets/indexes/5.json').read_text('utf8'))
        h=index['objects'].get('minecraft/lang/'+code+'.json',{}).get('hash')
        if h and (p:=MC/'assets/objects'/h[:2]/h).exists():merge(p.read_bytes())
        for jar in sorted((MC/'versions/GregTech Leisure-2/mods').glob('*.jar')):
            with zipfile.ZipFile(jar) as z:
                for n in z.namelist():
                    if 'assets/' in n and n.endswith('/lang/'+code+'.json'):merge(z.read(n))
    return {k:re.sub('§.','',v) for k,v in result.items() if isinstance(v,str)}
def compile_db(folder):
    db=sqlite3.connect((folder/'industrial.sqlite').resolve().as_uri()+'?mode=ro',uri=True)
    meta=json.loads((folder/'manifest.json').read_text('utf8'))
    guide='guide' in meta
    L=json.loads((folder/'lang_zh_cn.json').read_text('utf8')) if guide else lang()
    text={}
    def records(name):
        for rid,data in db.execute('select id,data from records where dataset=? order by id',(name,)):
            yield rid,json.loads(data)
    localized=dict(records('localized')) if guide else {}
    colors={rid:d['color'] for rid,d in records('materials')}
    names={}
    for cap,table in [('i','items'),('f','fluids')]:
        for rid,d in records(table):
            code=rid.replace(':','.')
            mat=d.get('material','')
            base=L.get('material.'+mat.replace(':','.'),mat.partition(':')[2])
            label=L.get(d['key']) or L.get('item.'+code) or L.get('block.'+code) or base or rid.split(':')[1]
            if '%' in label:
                label=re.sub(r'%(?:\d+\$)?s',lambda _:base,label) if base else rid.split(':')[1]
            entry=localized.get(table[:-1]+'/'+rid)
            if entry:
                if entry['zh_cn']!=entry['key']:label=entry['zh_cn']
                text[cap+rid]=[entry['en_us'],entry.get('description_zh_cn',[]),entry.get('description_en_us',[]),entry.get('expanded_zh_cn',{}),entry.get('expanded_en_us',{})]
            names[cap+rid]=[label,colors.get(mat,0),d.get('stack',0)]
    names['iexpatternprovider:fishbig'][0]='鱼大'
    types={'minecraft:crafting':'工作台','minecraft:smelting':'熔炉','minecraft:blasting':'高炉','minecraft:stonecutting':'切石机','avaritia:extreme_craft_recipe':'极限合成','minecraft:smithing':'锻造台','gtceu:ontokinetic':'本质促动'}
    machines=defaultdict(list)
    for rt,m,t,src in db.execute('select * from machines order by tier,machine'):
        machines[rt].append([m,t,src!='definition'])
    tags=defaultdict(list)
    for cap,t,m in db.execute("select * from tags where cap!='block' order by member"):
        tags[cap[0]+t].append(cap[0]+m)
    def slot(v,cap,amount,ch,maxch,boost):
        if isinstance(v,list) and not amount.isdecimal():amount='1'
        if not amount.isdecimal():raise ValueError((cap,amount,v))
        key=cap[0]
        choices=[]; labels=[]; special=[]; circuit=None
        def walk(o):
            nonlocal circuit
            if isinstance(o,list):
                for it in o:walk(it)
            elif isinstance(o,dict):
                if 'configuration' in o:circuit=o['configuration']
                if 'tag' in o:
                    tag=o['tag'];labels.append(tag)
                    choices.extend(tags.get(key+tag,[]))
                if cap in o:choices.append(key+o[cap])
                for k in ('ingredient','value','base'):
                    if k in o:walk(o[k])
                if 'nbt' in o or 'subtracted' in o or (o.get('type') and o['type'].startswith('sophisticatedstorage:')):
                    special.append(dump(o))
        walk(v)
        out={'k':list(dict.fromkeys(choices)),'n':amount}
        if labels:out['t']=labels
        if special:out['x']=' | '.join(special)
        if circuit is not None:out['c']=circuit
        if ch!=None and (ch!=maxch or boost):out.update(p=ch,m=maxch,b=boost)
        if not choices and circuit is None and not labels:out['x']=dump(v)
        return out
    recipes={}
    for table in ('recipes','proxy_recipes'):
        for rid,d in records(table):
            rt=d['type'];key=rt.replace(':','.')
            types.setdefault(rt,L.get(key) or L.get('gtceu.'+rt.partition(':')[2]) or rt.partition(':')[2])
            r={'t':rt,'a':[],'o':[]}
            if d.get('roles'):r['roles']=d['roles']
            if d.get('duration'):r['d']=d['duration']
            if d.get('conditions'):r['cond']=d['conditions']
            if d.get('nbt') not in ('{}','null',None):r['nbt']=d['nbt']
            if d.get('special') or d.get('actions'):r['special']=True
            if d['kind']!='gt':r['other']=True
            recipes[('proxy/' if table=='proxy_recipes' else '')+rid]=r
    for table,rid,side,cap,idx,amt,ch,mx,boost,spec in db.execute('select * from ports order by rowid'):
        r=recipes[('proxy/' if table=='proxy_recipes' else '')+rid]
        if cap in ('eu','cwu'):
            k='compute' if cap=='cwu' else 'eu' if side=='tickInputs' else 'gen'
            r[k]=str(int(r.get(k,0))+int(amt))
        else:
            r['a' if side=='inputs' else 'o'].append(slot(json.loads(spec),cap,amt,ch,mx,boost))
    extra={}
    if guide:
        extra['text']=text
        extra['quests']=dict(records('quest_book'))
        extra['chapters']=dict(records('quest_chapters'))
        extra['pics']={p.name:base64.b64encode(p.read_bytes()).decode() for p in sorted((folder/'quest_images').glob('*.png'))}
    db.close()
    return dict(snapshot=folder.name,counts=meta['counts'],tiers=meta['tiers'],volts=meta['voltages'],names=names,types=types,machines=machines,recipes=recipes,**extra)
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--snapshot',type=Path)
    args=parser.parse_args()
    folder=args.snapshot or max((ROOT.parent/'data').glob('snapshot-*/industrial.sqlite'),key=lambda p:p.stat().st_mtime).parent
    data=compile_db(folder)
    blob=base64.b64encode(gzip.compress(dump(data).encode(),compresslevel=6,mtime=0)).decode()
    print('compressed base64',len(blob),'recipes',len(data['recipes']))
    for key in ['igtceu:iron_plate','iminecraft:iron_ingot','igtceu:lv_machine_hull','fgtceu:oxygen','ikubejs:fishbig_fabric']:
        print(key,data['names'].get(key))
    for mode,title in [('play','游玩助手'),('lab','产业分析器')]:
        template=(ROOT/'page.html').read_text('utf8')
        for token,body in [('ENGINE',(ROOT/'engine.js').read_text('utf8')),('APP',(ROOT/'book.js').read_text('utf8')+'\n'+(ROOT/'app.js').read_text('utf8')),('MODE',mode),('TITLE',title),('DATA',blob)]:
            template=template.replace('@@'+token+'@@',body)
        (ROOT/(title+'.html')).write_text(template,'utf8')
if __name__=='__main__':main()
