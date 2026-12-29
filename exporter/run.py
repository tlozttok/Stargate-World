"""Run a fresh copy or publish an existing completed trial. Never opens a player save."""
import argparse, subprocess, sys, shutil, json, hashlib
from pathlib import Path
from catalog import index
from guide import enrich
from reference import write

base=Path(__file__).resolve().parent

def launch():
    subprocess.run([sys.executable,'build.py'],cwd=base,check=True)
    trial=Path(subprocess.check_output([sys.executable,'trial.py'],cwd=base,text=True).strip())
    print('Trial:',trial,flush=True)
    with (trial/'stdout.log').open('wb') as log:
        subprocess.run(['java','@args.txt'],cwd=trial,stdout=log,stderr=subprocess.STDOUT,check=True,timeout=1200)

    return trial

def publish(trial):
    snapshot,=(p.parent for p in (trial/'gtl-industrial').glob('snapshot-*/manifest.json'))
    hashes={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted((trial/'mods').glob('*.jar'))}
    (snapshot/'mods.sha256.json').write_text(json.dumps(hashes,indent=2),encoding='utf8')
    enrich(snapshot,trial/'config/ftbquests/quests')
    index(snapshot)
    write(snapshot)
    dest=base.parent/'data'/snapshot.name
    dest.parent.mkdir(exist_ok=True)
    if dest.exists():raise FileExistsError(dest)
    stage=dest.with_suffix('.partial')
    shutil.copytree(snapshot,stage)
    for name in ('ae2/common.json','avaritia-common.toml','ad_astra.jsonc','mae2-common.toml'):
        p=trial/'config'/name
        if p.is_file():shutil.copyfile(p,stage/name.replace('/','-'))
    singularities=trial/'config/avaritia/singularities'
    if singularities.is_dir():shutil.copytree(singularities,stage/'singularities')
    quests=trial/'config/ftbquests/quests'
    if quests.is_dir():shutil.copytree(quests,stage/'quests')
    stage.rename(dest)
    print('Published:',dest,flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--trial',type=Path,help='Reuse a completed trial folder')
    args=parser.parse_args()
    publish(args.trial or launch())
