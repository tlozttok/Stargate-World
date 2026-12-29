"""Join client text, FTB Quests and registry IDs; retain lossless inputs separately."""
import json,re,zipfile
from pathlib import Path
from collections import defaultdict
LANG=('zh_cn','en_us')
def clean(s):
    return re.sub('§[0-9a-fk-or]|&[0-9a-fk-or]', '', s, flags=re.I).strip()

def enrich(path,quests):
    def read(name):
        with (path/(name+'.jsonl')).open(encoding='utf8') as fp:
            return {line['id']:line['data'] for line in map(json.loads,fp)}
    def obj(file):return json.loads(file.read_text('utf-8-sig'))
    def put(name,rows):
        with (path/(name+'.jsonl')).open('w',encoding='utf8',newline='\n') as fp:
            for k,v in sorted(rows.items()):
                fp.write(json.dumps(dict(id=k,data=v),ensure_ascii=False,separators=(',',':'))+'\n')
        manifest['counts'][name]=len(rows)
    manifest=obj(path/'manifest.json')
    if manifest['errors']:raise ValueError('See errors.json')
    stats=defaultdict(int);missing=set()
    names={}
    for typ in ['item','block','fluid']:
        raw={lang:read(typ+'_text_'+lang) for lang in LANG}
        for rid,reg in read(typ+'s').items():
            model={'registry':typ,'id':rid,'key':reg['key']}
            for lang in LANG:
                row=raw[lang][rid]
                name=clean(row['name'])
                if not name or name==reg['key']:stats[typ+'_'+lang+'_fallback']+=1
                model[lang]=name or rid
                if 'tooltipError' in row:stats['tooltip_errors']+=1
                if typ=='item':
                    extras={key:[clean(line) for line in row[key]] for key in ('shift','ctrl','shiftCtrl','alt') if key in row}
                    if extras:
                        model['expanded_'+lang]=extras
                        stats['expanded_'+lang]+=1
                    lines=[clean(s) for s in row.get('tooltip',[])]
                    if lines and lines[0]==name:lines=lines[1:]
                    model['description_'+lang]=[s for s in lines if s]
                    if model['description_'+lang]:stats['described_'+lang]+=1
            names[typ+'/'+rid]=model
    put('localized',names)
    raw=read('quest_files')
    langfiles={l:obj(quests/'lang'/(l+'.json')) for l in LANG}
    trans={l:obj(path/('lang_'+l+'.json'))|langfiles[l] for l in LANG}
    links_to=set()
    def text(value,lang):
        if not value:return ''
        if isinstance(value,list):return '\n'.join(text(v,lang) for v in value).strip()
        def translate(k):
            if k=='@pagebreak':return '\n\n'
            if k.startswith('image:'):return '{'+k+'}'
            if k not in trans[lang]:missing.add(lang+'/'+k)
            return trans[lang].get(k,trans['zh_cn'].get(k,'{'+k+'}'))
        def component(o):
            if isinstance(o,list):return ''.join(component(c) for c in o)
            if not isinstance(o,dict):return str(o)
            ev=o.get('clickEvent',{})
            if ev.get('action')=='change_page':links_to.add(ev['value'])
            s=translate(o['translate']) if 'translate' in o else o.get('text','')
            return s+component(o.get('extra',[]))
        if isinstance(value,str) and value.startswith(('{"','[{')):
            try:return clean(component(json.loads(value)))
            except ValueError:pass
        return clean(re.sub(r'\{([^{}]+)\}',lambda m:translate(m[1]),str(value)))
    def id_of(v):
        if isinstance(v,dict):v=v.get('id','')
        return v if isinstance(v,str) else ''
    groups={g['id']:g.get('title','') for g in raw['chapter_groups.snbt']['chapter_groups']}
    chapters={};book={}
    for f,ch in raw.items():
        if not f.startswith('chapters/'):continue
        cid=ch['id']
        chapters[cid]={'file':f,'group':ch.get('group',''),'order':ch.get('order_index',0),'quests':[q['id'] for q in ch['quests']]}
        for lang in LANG:
            chapters[cid][lang]={'title':text(ch.get('title'),lang),'group':text(groups.get(ch.get('group')),lang),'subtitle':text(ch.get('subtitle'),lang)}
        for q in ch['quests']:
            links_to.clear()
            qid=q['id']
            if qid in book:raise ValueError(qid)
            links=defaultdict(list)
            def link(v,role):
                item=id_of(v)
                if item:links[item].append(role)
            link(q.get('icon'),'icon')
            for role in ('tasks','rewards'):
                for t in q.get(role,[]):link(t.get('item'),role)
            doc={'chapter':cid,'items':dict(links),'dependencies':q.get('dependencies',[]),'tasks':q['tasks'],'rewards':q.get('rewards',[])}
            for lang in LANG:
                labels=[]
                for t in q['tasks']:
                    rid=id_of(t.get('item'))
                    title=text(t.get('title'),lang) or names.get('item/'+rid,{}).get(lang) or rid or t.get('dimension','')
                    if title:labels.append(title)
                title=text(q.get('title'),lang) or ' / '.join(labels) or names.get('item/'+id_of(q.get('icon')),{}).get(lang) or qid
                if title==qid:stats['unnamed_'+lang]+=1
                doc[lang]={'title':title,'subtitle':text(q.get('subtitle'),lang),'description':text(q.get('description'),lang),'taskNames':labels}
            doc['pageLinks']=sorted(links_to)
            book[qid]=doc
    pics=path/'quest_images'
    pics.mkdir(exist_ok=True)
    for jar in sorted((quests.parents[2]/'mods').glob('gtlcore-*.jar')):
        with zipfile.ZipFile(jar) as z:
            for entry in z.namelist():
                if re.fullmatch(r'(?:gtlcore/c2/)?assets/ftbquests/textures/picture/\d+\.png',entry):
                    (pics/Path(entry).name).write_bytes(z.read(entry))
    stats['images']=len(list(pics.glob('*.png')))
    put('quest_chapters',chapters);put('quest_book',book)
    stats['unresolved_text']=sorted(missing)
    stats['missing_dependencies']=sorted({k for v in book.values() for k in v['dependencies'] if k not in book})
    stats['unknown_item_refs']=sorted({i for v in book.values() for i in v['items'] if 'item/'+i not in names})
    manifest['guide']=dict(stats)
    (path/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),'utf8')
    print('Guide:',len(chapters),len(book),{k:len(v) if isinstance(v,list) else v for k,v in stats.items()})
