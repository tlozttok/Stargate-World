"""Validate a published snapshot without changing it."""
import hashlib,json,sqlite3,sys
from pathlib import Path
from catalog import TARGET,PRODUCT,check

folder=Path(sys.argv[1]) if len(sys.argv)>1 else max(Path(__file__).resolve().parents[1].glob('data/snapshot-*/manifest.json'),key=lambda p:p.stat().st_mtime).parent
audit=json.loads((folder/'audit.json').read_text('utf8'))
manifest=json.loads((folder/'manifest.json').read_text('utf8'))
for name,digest in audit['sha256'].items():
    check(hashlib.sha256((folder/name).read_bytes()).hexdigest()==digest,name+' checksum')
db=sqlite3.connect((folder/'industrial.sqlite').resolve().as_uri()+'?mode=ro',uri=True)
def rows(sql,*args):
    return db.execute(sql,args).fetchall()
check(rows('PRAGMA integrity_check')==[('ok',)],'database')
check(dict(rows('SELECT dataset,count(*) FROM records GROUP BY dataset'))=={k:v for k,v in manifest['counts'].items() if v},'counts')
check(rows("SELECT count(*) FROM links WHERE recipe=? AND side='outputs' AND ref=?",TARGET,PRODUCT)==[(1,)],'target')
check(rows("SELECT amount FROM ports WHERE recipe=? AND side='tickInputs' AND cap='eu'",TARGET)==[('2061584302080',)],'large EU')
check(rows("SELECT member FROM tags WHERE cap='fluid' AND tag='forge:miracle_adhesive'"),'fluid resolution')
check(rows("SELECT recipe FROM links WHERE recipe=? AND ref='gtlcore:compressed_pufferfish' AND amount='32'",TARGET),'long count')
check(rows("SELECT 1 FROM ports WHERE side='inputs' AND chance=0 LIMIT 1"),'non-consumable')
check(rows("SELECT 1 FROM ports WHERE side='outputs' AND chance>0 AND chance<maxChance LIMIT 1"),'chance')
check(rows("SELECT 1 FROM ports WHERE cap='eu' AND side='tickOutputs' LIMIT 1"),'generators')
check(rows("SELECT json_extract(data,'$.burnTicks') FROM records WHERE dataset='items' AND id='minecraft:coal'")==[(1600,)],'coal')
check(rows("SELECT json_extract(data,'$.size') FROM records WHERE dataset='structures' AND id='gtceu:primitive_blast_furnace'")==[('[3,4,3]',)],'blast furnace')
if 'guide' in manifest:
    rid='minecraft:kjs/gtceu_create_computation'
    check(rows("SELECT role,json_extract(spec,'$.item') FROM smithing WHERE recipe=? ORDER BY slot",rid)==[
        ('template','kubejs:command_block_core'),('base','gtceu:high_performance_computation_array'),
        ('addition','kubejs:suprachronal_mainframe_complex')],'Creative computer smithing')
    check(rows("SELECT count(*) FROM links WHERE recipe=? AND side='inputs'",rid)==[(3,)],'Ingredient index')
    check(rows("SELECT count(*) FROM smithing")==[(3*rows("SELECT count(*) FROM recipes WHERE type='minecraft:smithing'")[0][0],)],'smithing count')
    check(rows("SELECT json_extract(data,'$.zh_cn'),json_extract(data,'$.en_us') FROM records WHERE dataset='localized' AND id='item/gtceu:create_computation'")==[('创造计算机','Creative Computer')],'Names')
    check(rows("SELECT 1 FROM quest_items qi JOIN records r ON qi.quest=r.id AND r.dataset='quest_book' WHERE qi.item='gtceu:create_computation' AND qi.role='tasks' AND instr(r.data,'64A MAX')"),'Quest text')
    check(all(manifest['counts']['item_text_'+lang]==manifest['counts']['items'] for lang in ['en_us','zh_cn']),'client items')
    check(not manifest['guide'].get('tooltip_errors'),'tooltip errors')
    check(not any(k.startswith('zh_cn/') for k in manifest['guide']['unresolved_text']),'Chinese quest translation')
    print('Guide checked:',manifest['counts']['quest_book'],'quests;',rows('SELECT count(DISTINCT recipe) FROM smithing')[0][0],'smithing recipes')
print('Verified:',folder)
print('Fish:',rows("SELECT DISTINCT recipe FROM links WHERE side='outputs' AND ref=?",PRODUCT))
print('Warnings:',audit['warnings'])
db.close()
