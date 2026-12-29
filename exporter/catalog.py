"""Build a searchable local index. Raw runtime records remain authoritative."""
import argparse, hashlib, json, sqlite3, tempfile
from pathlib import Path
from collections import Counter

TARGET = 'gtceu:ontokinetic/fishbig'
PRODUCT = 'expatternprovider:fishbig'
SCHEMA = """
CREATE TABLE records(dataset TEXT, id TEXT, data TEXT, PRIMARY KEY(dataset,id)) WITHOUT ROWID;
CREATE TABLE recipes(dataset TEXT,id TEXT,type TEXT,kind TEXT,duration INTEGER,fuel INTEGER, PRIMARY KEY(dataset,id)) WITHOUT ROWID;
CREATE TABLE ports(dataset TEXT,recipe TEXT,side TEXT,cap TEXT,slot INTEGER,amount TEXT,chance INTEGER,maxChance INTEGER,boost INTEGER,spec TEXT);
CREATE TABLE refs(port INTEGER,kind TEXT,ref TEXT);
CREATE TABLE tags(cap TEXT,tag TEXT,member TEXT, PRIMARY KEY(cap,tag,member)) WITHOUT ROWID;
CREATE TABLE machines(type TEXT,machine TEXT,tier INTEGER,source TEXT DEFAULT 'definition');
CREATE TABLE quest_items(quest TEXT,item TEXT,role TEXT);
CREATE INDEX quest_ref ON quest_items(item);
CREATE TABLE smithing(recipe TEXT,slot INTEGER,role TEXT,spec TEXT,PRIMARY KEY(recipe,slot));
CREATE VIEW links AS
 SELECT p.dataset,p.recipe,p.side,p.cap,p.slot,p.amount,p.chance,p.maxChance,r.kind,r.ref
 FROM refs r JOIN ports p ON p.rowid=r.port;
"""
def compact(v):
    return json.dumps(v,ensure_ascii=False,separators=(',',':'))

def refs(v):
    if isinstance(v,list):
        for x in v:
            yield from refs(x)
    if not isinstance(v,dict):return
    for key in ('item','fluid','tag'):
        if key in v:yield key,v[key]
    if 'configuration' in v:yield 'circuit',str(v['configuration'])
    for key in ('ingredient','value','base'):
        if key in v:yield from refs(v[key])

def ports(d):
    if d['kind']=='gt':
        for side in ('inputs','outputs','tickInputs','tickOutputs'):
            for cap,slots in d[side].items():
                for i,s in enumerate(slots):
                    v=s['value']
                    amount=v.get('actualAmount',v.get('count',v.get('amount',1))) if isinstance(v,dict) else (1 if isinstance(v,list) else v)
                    yield side,cap,i,str(amount),s['chance'],s['maxChance'],s['tierChanceBoost'],v
    else:
        for i,v in enumerate(d['ingredients']):
            if v:yield 'inputs','item',i,str(v.get('count',1) if isinstance(v,dict) else 1),None,None,None,v
        if d['result']['count'] and d.get('serializer')!='minecraft:smithing_trim':
            yield 'outputs','item',0,str(d['result']['count']),None,None,None,d['result']

def check(ok,why):
    if not ok:raise ValueError(why)

def build(folder,db):
    manifest=json.loads((folder/'manifest.json').read_text('utf8'))
    check(manifest['schema']==1 and manifest['errors']==0,'Check schema and errors.json')
    check(set(manifest['counts']) >= set('items fluids blocks materials machines structures recipes recipe_types items_tags fluids_tags blocks_tags ore_veins bedrock_ores bedrock_fluids proxy_recipes recipe_sources'.split()),'Incomplete manifest')
    db.executescript(SCHEMA)
    stats=Counter()
    warnings=[]
    custom=[]
    proxy_count=0
    files={}
    for name,count in manifest['counts'].items():
        path=folder/(name+'.jsonl')
        hasher=hashlib.sha256()
        total=0
        with path.open('rb') as f:
            for line in f:
                hasher.update(line)
                row=json.loads(line)
                rid,d=row['id'],row['data']
                check(rid and rid!='null',name+' null key')
                db.execute('INSERT INTO records VALUES (?,?,?)',(name,rid,compact(d)))
                total+=1
                if name=='quest_book':
                    db.executemany('INSERT INTO quest_items VALUES (?,?,?)',((rid,item,role) for item,roles in d['items'].items() for role in roles))
                elif name in ('items_tags','fluids_tags','blocks_tags'):
                    db.executemany('INSERT INTO tags VALUES (?,?,?)',((name.split('_')[0][:-1],rid,m) for m in d))
                elif name=='machines':
                    db.executemany('INSERT INTO machines(type,machine,tier) VALUES (?,?,?)',((t,rid,d['tier']) for t in d['types']))
                elif name=='structures':
                    warnings.extend([rid+': '+w for w in d['warnings']])
                    x,y,z=d['size']
                    check(len(d['grid'])==z and all(len(layer)==y and all(len(line)==x and all(0<=s<len(d['slots']) for s in line) for line in layer) for layer in d['grid']),rid)
                elif name=='recipe_types':
                    proxy_count+=d['proxyCount']
                    if d['customRunners']:custom.append(rid)
                elif name in ('recipes','proxy_recipes'):
                    if d.get('roles') and d['type']=='minecraft:smithing':
                        check(len(d['ingredients'])==3 and all(d['ingredients']),rid)
                        db.executemany('INSERT INTO smithing VALUES (?,?,?,?)',((rid,i,role,compact(d['ingredients'][i])) for i,role in enumerate(d['roles'])))
                    db.execute('INSERT INTO recipes VALUES (?,?,?,?,?,?)',(name,rid,d['type'],d['kind'],d.get('duration'),d.get('fuel')))
                    stats[name+'.'+d['kind']]+=1
                    if d['kind']=='other' and (d['special'] or not d['ingredients'] or not d['result']['count']):stats['reviewOther']+=1
                    if d.get('conditions'):stats['conditioned']+=1
                    for *args,v in ports(d):
                        port=db.execute('INSERT INTO ports VALUES (?,?,?,?,?,?,?,?,?,?)',(name,rid,*args,compact(v))).lastrowid
                        db.executemany('INSERT INTO refs VALUES (?,?,?)',((port,k,t) for k,t in refs(v)))
                    if name=='recipes' and rid==TARGET:
                        check(d['duration']==7200 and d['tickInputs']['eu'][0]['value']==2061584302080,'Fish power or duration changed')
                        check(len(d['inputs']['item'])==11 and d['inputs']['fluid'][0]['value']['amount']==1000,'Fish inputs changed')
        check(total==count,name+' count mismatch')
        files[path.name]=hasher.hexdigest()
    check(proxy_count==manifest['counts']['proxy_recipes'],'Missing proxy records')
    if 'guide' in manifest:
        check(db.execute('SELECT count(*) FROM smithing').fetchone()[0]==3*db.execute("SELECT count(*) FROM recipes WHERE type='minecraft:smithing'").fetchone()[0],'Smithing mismatch')
        check(db.execute("SELECT count(*) FROM quest_items WHERE item='gtceu:create_computation' AND role='tasks'").fetchone()[0]>0,'Creative computer quests missing')
        for name in ('lang_en_us.json','lang_zh_cn.json'):
            files[name]=hashlib.sha256((folder/name).read_bytes()).hexdigest()
        for file in sorted((folder/'quest_images').glob('*.png')):
            files['quest_images/'+file.name]=hashlib.sha256(file.read_bytes()).hexdigest()
    # Two controllers look up an additional recipe type outside getRecipeTypes().
    # Only apply this evidence to the exact inspected GTLAdditions binary.
    hashes=folder/'mods.sha256.json'
    extra=[]
    if hashes.exists() and 'a0248c18d58780621d035ed14764173539467786464bb3bb4edf058821ef329b' in json.loads(hashes.read_text('utf8')).values():
        for name in ('recursive_reverse_forge','time_space_distorter'):
            rt,mid='gtceu:'+name,'gtladditions:'+name
            match=db.execute("SELECT json_extract(data,'$.tier') FROM records WHERE dataset='machines' AND id=?",(mid,)).fetchone()
            if match and not db.execute("SELECT 1 FROM machines WHERE type=? AND machine=?",(rt,mid)).fetchone():
                db.execute("INSERT INTO machines VALUES (?,?,?,'controller_lookup')",(rt,mid,match[0]))
                extra.append([rt,mid])
    db.executescript("""
        CREATE INDEX by_ref ON refs(ref,kind);
        CREATE INDEX by_port ON refs(port);
        CREATE INDEX by_recipe ON ports(recipe,dataset);
        CREATE INDEX by_type ON recipes(type);
        CREATE INDEX by_member ON tags(member,cap);
        CREATE INDEX by_machine ON machines(type);
    """)
    check(db.execute("SELECT 1 FROM links WHERE dataset='recipes' AND recipe=? AND side='outputs' AND ref=?",(TARGET,PRODUCT)).fetchone(),'Missing real Fish')
    check(db.execute("SELECT 1 FROM machines WHERE type='gtceu:ontokinetic'").fetchone(),'No Fish machine')
    for a,b in [('structures','machines')]:
        check(not db.execute('SELECT id FROM records WHERE dataset=? EXCEPT SELECT id FROM records WHERE dataset=?',(a,b)).fetchone(),'Missing machine')
    for field,sql in {
        'unboundTypes':"SELECT DISTINCT type FROM recipes WHERE kind='gt' EXCEPT SELECT type FROM machines",
        'unknownTags':"SELECT DISTINCT cap,ref FROM links WHERE kind='tag' EXCEPT SELECT cap,tag FROM tags",
        'missingItems':"SELECT DISTINCT ref FROM links WHERE kind='item' EXCEPT SELECT id FROM records WHERE dataset='items'",
        'missingFluids':"SELECT DISTINCT ref FROM links WHERE kind='fluid' EXCEPT SELECT id FROM records WHERE dataset='fluids'"
    }.items():
        warnings.extend([field+': '+str(r) for r in db.execute(sql)])
    check(db.execute('PRAGMA quick_check').fetchone()==('ok',),'SQLite check failed')
    return dict(stats=dict(stats),customRunners=custom,controllerLookups=extra,warnings=warnings,sha256=files)

def index(folder):
    folder=Path(folder).resolve()
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        path=Path(tmp)/'industrial.sqlite'
        db=sqlite3.connect(path)
        try:
            with db:result=build(folder,db)
        finally:db.close()
        path.replace(folder/path.name)
    (folder/'audit.json').write_text(json.dumps(result,indent=2,ensure_ascii=False),encoding='utf8')
    print(folder,result['stats'],'warnings:',len(result['warnings']))

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('snapshot',type=Path)
    index(parser.parse_args().snapshot)
