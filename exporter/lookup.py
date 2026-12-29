"""Read-only query tool for a published snapshot."""
import argparse,json,sqlite3
from pathlib import Path

def main():
    p=argparse.ArgumentParser()
    p.add_argument('id',nargs='?',default='expatternprovider:fishbig')
    p.add_argument('--snapshot',type=Path)
    p.add_argument('--mode',choices=['make','use','recipe','find','info','quest'],default='make')
    p.add_argument('--limit',type=int,default=20)
    args=p.parse_args()
    root=Path(__file__).resolve().parents[1]/'data'
    folder=args.snapshot or max(root.glob('snapshot-*/industrial.sqlite'),key=lambda f:f.stat().st_mtime).parent
    print(folder.name)
    db=sqlite3.connect((folder/'industrial.sqlite').resolve().as_uri()+'?mode=ro',uri=True)
    if args.mode=='info':
        for kind in ('item','fluid','block'):
            for data, in db.execute("SELECT data FROM records WHERE dataset='localized' AND id=?",(kind+'/'+args.id,)):
                print(json.dumps(json.loads(data),ensure_ascii=False,indent=2))
        roles=db.execute("SELECT quest,role FROM quest_items WHERE item=?",(args.id,))
        for qid,role in roles:
            for data, in db.execute("SELECT data FROM records WHERE dataset='quest_book' AND id=?",(qid,)):
                print(qid,role,json.loads(data)['zh_cn'])
    elif args.mode=='quest':
        for qid,data in db.execute("SELECT id,data FROM records WHERE dataset='quest_book' AND (id=? OR instr(data,?)>0) LIMIT ?",(args.id,args.id,args.limit)):
            print(qid,json.dumps(json.loads(data),ensure_ascii=False,indent=2))
    elif args.mode=='find':
        rows=db.execute("SELECT dataset,id FROM records WHERE instr(id,?)>0 LIMIT ?",(args.id,args.limit))
        for row in rows:print(*row)
    elif args.mode=='recipe':
        rows=db.execute("SELECT dataset,data FROM records WHERE dataset IN ('recipes','proxy_recipes','recipe_sources') AND id=?",(args.id,))
        for dataset,line in rows:print(dataset,json.dumps(json.loads(line),ensure_ascii=False,indent=2))
    else:
        sides=('inputs','tickInputs') if args.mode=='use' else ('outputs','tickOutputs')
        rows=db.execute("""
        WITH hits AS (
          SELECT DISTINCT l.dataset,l.recipe FROM links l
          WHERE l.side IN (?,?) AND (l.ref=? OR (l.kind='tag' AND EXISTS
            (SELECT 1 FROM tags t WHERE t.tag=l.ref AND t.cap=l.cap AND t.member=?)))
        )
        SELECT r.dataset,r.id,r.type,r.duration FROM hits h JOIN recipes r
          ON r.dataset=h.dataset AND r.id=h.recipe ORDER BY r.dataset,r.id LIMIT ?
        """,(*sides,args.id,args.id,args.limit))
        for dataset,rid,rt,ticks in rows:
            print(dataset,rid,rt,'ticks',ticks)
            machines=[m for m, in db.execute('SELECT machine FROM machines WHERE type=? ORDER BY tier,machine',(rt,))]
            if machines:print(' machines:',', '.join(machines[:5]),'...' if len(machines)>5 else '')
            for side,cap,amount,chance,maxchance,spec in db.execute('SELECT side,cap,amount,chance,maxChance,spec FROM ports WHERE dataset=? AND recipe=? ORDER BY rowid',(dataset,rid)):
                print(' ',side,cap,amount,('' if chance is None else f'{chance}/{maxchance}'),spec if cap not in ('eu','cwu') else '')
    db.close()

if __name__=='__main__':main()
