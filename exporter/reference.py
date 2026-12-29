"""Write a portable Chinese quest book and searchable name and smithing indexes."""
import json, csv
from pathlib import Path
def write(path):
    def read(table):
        with (path/(table+'.jsonl')).open(encoding='utf8') as fp:
            for line in fp:
                row=json.loads(line)
                yield row['id'],row['data']
    names=dict(read('localized'))
    def label(k):
        return names.get('item/'+k,{}).get('zh_cn',k)
    def safe(s):
        s=str(s)
        return "'"+s if s.startswith(('=','+','@','-','\t','\r')) else s
    with (path/'物品与名称.csv').open('w',encoding='utf-8-sig',newline='') as f:
        out=csv.writer(f)
        out.writerow(['类别','注册名','中文','英文','翻译键','普通提示','Shift','Ctrl','Shift+Ctrl','Alt'])
        for v in names.values():
            more=v.get('expanded_zh_cn',{})
            cols=[v['registry'],v['id'],v['zh_cn'],v['en_us'],v['key'],'\n'.join(v.get('description_zh_cn',[]))]
            out.writerow(map(safe,cols+['\n'.join(more.get(k,[])) for k in ['shift','ctrl','shiftCtrl','alt']]))
    with (path/'锻造台.csv').open('w',encoding='utf-8-sig',newline='') as f:
        out=csv.writer(f)
        out.writerow(['配方','产物','产物ID','模板','基底','附加材料','模板ID','基底ID','附加材料ID'])
        for rid,r in read('recipes'):
            if r['type']!='minecraft:smithing':continue
            slots=[s.get('item') or '#'+s['tag'] for s in r['ingredients']]
            result=r['result']['item']
            target=['动态纹饰',''] if r['serializer']=='minecraft:smithing_trim' else [label(result),result]
            out.writerow(map(safe,[rid,*target,*map(label,slots),*slots]))
    qs=dict(read('quest_book'));chapters=sorted(read('quest_chapters'),key=lambda e:e[1]['order'])
    def questlink(k):
        return '['+qs[k]['zh_cn']['title']+'](#q'+k+')' if k in qs else k+'（未解析）'
    import re
    with (path/'任务书.md').open('w',encoding='utf8') as fp:
        def line(s=''):print(s,file=fp)
        line('# 格雷科技休闲版 · 任务书\n')
        line('包含隐藏章节与剧透。数量、物品 NBT、可选依赖条件、随机奖励和原始坐标见 quest_files.jsonl。下列前置列表表示关联关系。\n')
        for cid,ch in chapters:line('- ['+ch['zh_cn']['group']+' / '+ch['zh_cn']['title']+'](#c'+cid+')')
        for cid,ch in chapters:
            line('\n<a id="c'+cid+'"></a>\n\n## '+ch['zh_cn']['title']+'\n')
            line(ch['zh_cn']['subtitle'])
            for qid in ch['quests']:
                q=qs[qid];t=q['zh_cn']
                line('\n<a id="q'+qid+'"></a>\n\n### '+t['title']+'\n')
                line(q['en_us']['title']+' · '+qid+'\n')
                if t['subtitle']:line(t['subtitle']+'\n')
                if t['description']:line(re.sub(r'\{image:ftbquests:textures/picture/(\d+\.png)[^}]*\}',r'![任务图示](quest_images/\1)',t['description'])+'\n')
                for role,txt in [('tasks','目标'),('rewards','奖励')]:
                    keys=[label(k)+' ('+k+')' for k,roles in q['items'].items() if role in roles]
                    if keys:line('- '+txt+'　'+'、'.join(keys))
                for field,txt in [('dependencies','前置'),('pageLinks','参见')]:
                    if q[field]:line('- '+txt+'　'+'、'.join(map(questlink,q[field])))
if __name__=='__main__':
    import sys
    write(Path(sys.argv[1]))
