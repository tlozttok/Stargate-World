"""Restore the pinned snapshot and verify the development checkout."""
from pathlib import Path
import hashlib, json, os, subprocess, sys, tempfile, zipfile

ROOT = Path(__file__).resolve().parents[1]
NAME = "snapshot-12110347055781877730"
ARCHIVE = ROOT / "dev" / (NAME + ".zip")
SHA = "c59a406787ff0853a739ef4438db594b3f2b2e572ca731c5dbc00e5f856aa58a"
WORLD = ROOT / "星门计划-World"
SNAP = ROOT / "data" / NAME

def run(*args):
    print(">", *args, flush=True)
    subprocess.run(args, cwd=ROOT, check=True, env=dict(os.environ, PYTHONUTF8="1"))

def main():
    if hashlib.sha256(ARCHIVE.read_bytes()).hexdigest() != SHA:
        sys.exit("Snapshot checksum mismatch. Restore the archive from Git.")
    run("node", "--version")
    SNAP.parent.mkdir(exist_ok=True)
    if not SNAP.exists():
        with tempfile.TemporaryDirectory(dir=SNAP.parent) as tmp:
            stage = Path(tmp) / NAME
            with zipfile.ZipFile(ARCHIVE) as z:
                z.extractall(stage)
            run(sys.executable, "exporter/catalog.py", stage)
            run(sys.executable, "exporter/verify.py", stage)
            stage.rename(SNAP)
    else:
        if not (SNAP / "industrial.sqlite").exists():
            run(sys.executable, "exporter/catalog.py", SNAP)
        run(sys.executable, "exporter/verify.py", SNAP)
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "world-data.json"
        run(sys.executable, WORLD / "scripts/export-world-data.py", "--db", SNAP / "industrial.sqlite", "--out", out)
        if json.loads(out.read_text("utf8")) != json.loads((WORLD / "data/world-data.json").read_text("utf8")):
            sys.exit("Generated World data differs from the checked-in data. Inspect changes before replacing it.")
    run(sys.executable, "analyzer/build.py", "--snapshot", SNAP)
    run("node", "analyzer/test.js")
    for suite in ("world", "game"):
        run("node", WORLD / "test" / (suite + ".test.js"))
    print("Development checkout verified.")

if __name__ == "__main__":
    main()
