import json,shutil
from pathlib import Path
base=Path(__file__).resolve().parent
mc=base.parents[1]/'.minecraft'
src=mc/'versions/GregTech Leisure-2'
import tempfile
run=Path(tempfile.mkdtemp(prefix='trial-',dir=base))
print(run,flush=True)
for folder in ['mods','kubejs','defaultconfigs','packmenu','ldlib']:
    shutil.copytree(src/folder,run/folder,dirs_exist_ok=True,ignore=shutil.ignore_patterns('*.disabled','*.bak'))
for f in (src/'config').iterdir():
    if f.name.lower().startswith(('gtl','gtceu','gregtech','gtmthings','kubejs','forge-client','fml.toml','avaritia','mae2-common','ad_astra.jsonc','skyblockbuilder','ftbquests')) or f.name=='ae2':
        (run/'config').mkdir(exist_ok=True)
        if f.is_dir():shutil.copytree(f,run/'config'/f.name,dirs_exist_ok=True)
        else:shutil.copyfile(f,run/'config'/f.name)
shutil.copy(base/'build/gtlindustrial-1.1.0.jar',run/'mods')
d=json.loads((src/(src.name+'.json')).read_text('utf-8-sig'))
lib=mc/'libraries'
cp=[lib/a['downloads']['artifact']['path'] for a in d['libraries']]
cp=[str(p) for p in cp if p.exists() and ('natives-' not in p.name or 'natives-windows.jar' in p.name)]
cp.append(str(src/(src.name+'.jar')))
(run/'tmp').mkdir()
(run/'options.txt').write_text('lang:zh_cn\nresourcePacks:["vanilla","mod_resources","gtceu:dynamic_assets"]\n',encoding='utf8')
args=['-Xmx6G','-XX:ActiveProcessorCount=6','-Dfile.encoding=UTF-8','-Dfml.earlyprogresswindow=false','-Djava.io.tmpdir='+str(run/'tmp')]
args += ['-Dindustrial.trial=true']+[a for a in d['arguments']['jvm'] if isinstance(a,str)]
args += [d['mainClass'],'--username','LocalExport','--version','GTLTest','--gameDir',str(run),'--assetsDir',str(mc/'assets'),'--assetIndex','5','--uuid','00000000000000000000000000000001','--accessToken','0','--userType','legacy','--width','640','--height','480']+d['arguments']['game'][-10:]
params=dict(classpath=';'.join(cp),library_directory=lib,classpath_separator=';',natives_directory=src/'natives-windows-x86_64',version_name=src.name,primary_jar_name=src.name+'.jar',launcher_name='Local',launcher_version='1')
raw='\n'.join('"'+a+'"' for a in args)
for k,v in params.items():raw=raw.replace('${'+k+'}',str(v))
assert '${' not in raw
(run/'args.txt').write_text(raw.replace(chr(92),'/'),encoding='utf8')

