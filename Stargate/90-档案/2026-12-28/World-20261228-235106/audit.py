from pathlib import Path
from collections import Counter
import json, hashlib, zipfile, re
root=Path(__file__).resolve().parents[4]
snap=root/'data/snapshot-12110347055781877730'
def rows(f):
    for line in (snap/(f+'.jsonl')).open(encoding='utf8'):
        r=json.loads(line)
        yield r['id'],r['data']
for f in ['recipes','proxy_recipes']:
    c=Counter()
    sample={}
    for i,d in rows(f):
        keys=['total',d['kind']]
        if d.get('fuel'): keys.append('fuel')
        if d.get('special'):keys.append('special')
        if d.get('actions'): keys.append('actions')
        if d.get('tickOutputs'): keys.append('tickOutputs')
        if d.get('tickInputs',{}).keys()-{'eu'}:keys.append('otherTickInputs')
        if d.get('type')=='minecraft:smithing':keys.append('smithing')
        for cond in d.get('conditions',[]):
            keys.append('cond.'+cond['type'])
            if cond.get('reverse'):keys.append('reverse')
        def walk(v):
            if isinstance(v,list):
                for t in v:yield from walk(t)
            if isinstance(v,dict):
                yield v
                for t in v.values():yield from walk(t)
        for obj in walk(d.get('inputs',{})):
            if obj.get('type')=='gtceu:circuit':keys.append('exactCircuit')
            if isinstance(obj.get('tag'),str):keys.append('inputStringTag')
        if d.get('tickOutputs',{}).get('eu'):keys.append('euOut')
        if d.get('tickInputs',{}).get('cwu'):keys.append('cwu')
        if d.get('fuel') is False and d.get('tickOutputs',{}).get('eu'):keys.append('falseFuelEU')
        for side in ['inputs','outputs']:
            for group,ports in d.get(side,{}).items():
                for p in ports:
                    if p['chance']==0: keys.append(side+'.zero')
                    if 0<p['chance']<p['maxChance']:keys.append(side+'.random')
                    if p.get('tierChanceBoost'):keys.append(side+'.boost')
                    v=str(p['value'])
                    for k in ['actualAmount','circuit',"'tag':"]:
                        if k in v:keys.append(side+'.'+k)
        if 'avaritia:diamond_lattice' in str(d.get('outputs')): print(i,d['inputs'])
        for k in set(keys):sample.setdefault(k,i)
        c.update(set(keys))
    for k,n in sorted(c.items()):print(f,k,n,sample[k])
for f in ['structures','machines','items','fluids','bedrock_ores','bedrock_fluids','ore_veins']:
    print(f,sum(1 for l in (snap/(f+'.jsonl')).open(encoding='utf8') if l.strip()))
for f,h in json.loads((snap/'mods.sha256.json').read_text(encoding='utf8')).items():
    if not f.startswith(('gtceu-','gtlcore-','gtladditions-')):continue
    p=root.parent/'.minecraft/versions/GregTech Leisure-2/mods'/f
    assert hashlib.sha256(p.read_bytes()).hexdigest()==h
    print(f,h)
    for x in zipfile.ZipFile(p).namelist():
        if re.search('MaintenanceHatch|QuantumChest|QuantumTank|ItemPipeNet|FluidPipeBlockEntity|RecipeLogic|BatteryBuffer|GeneratorMachine|RecipeModifiers|GravityCondition|CleanroomCondition|CircuitIngredient|PipeHandler|ElectricItem|PipeProperties',x) and '$' not in x and x.endswith('.class'):print(x)

