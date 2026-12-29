#!/usr/bin/env python3
"""Build the static site with a deterministic content-based version. No dependencies."""
import argparse
import csv
import hashlib
import json
import pathlib
import re
import shutil

ROOT = pathlib.Path(__file__).resolve().parents[1]
PAGES = ("index.html", "food.html", "liquor.html")
FILES = ("styles.css", "config.js", "menu.js", "version-check.js", "food.csv", "liquor.csv")
TOKEN = "0000000000000000"

def normalize_html(text):
    text = re.sub(r'data-build="[a-f0-9]{16}"', f'data-build="{TOKEN}"', text)
    return re.sub(r'\?v=[a-f0-9]{16}(?=")', "?v=" + TOKEN, text)

def build(out):
    # The output is only this known set of public files, never the owner's source tree.
    if out.resolve() != ROOT and (out.resolve() == ROOT.parent or out.resolve() in ROOT.parents):
        raise ValueError("Choose a separate output directory")
    payload = {f: (ROOT / f).read_bytes() for f in FILES}
    payload.update({p: normalize_html((ROOT / p).read_text(encoding="utf-8")).encode("utf-8") for p in PAGES})
    fallback = {}
    for kind in ("food", "liquor"):
                try:
            with (ROOT / (kind + ".csv")).open(encoding="utf-8-sig", newline="") as f:
                fallback[kind] = list(csv.reader(f))
        except UnicodeDecodeError:
            with (ROOT / (kind + ".csv")).open(encoding="cp1252", newline="") as f:
                fallback[kind] = list(csv.reader(f))
        if not fallback[kind] or fallback[kind][0] != ["ItemName", "Price", "Description"]:
            raise ValueError("Invalid header in " + kind + ".csv")
    payload["fallback-data.js"] = ("window.MENU_FALLBACK = " + json.dumps(fallback, ensure_ascii=True, separators=(",", ":")) + ";\n").encode()
    digest = hashlib.sha256()
    for name, data in sorted(payload.items()):
        digest.update(name.encode() + b"\0" + data + b"\0")
    version = digest.hexdigest()[:16]
    out.mkdir(parents=True, exist_ok=True)
    for name, data in payload.items():
        if name in PAGES:
            data = data.replace(TOKEN.encode(), version.encode())
        (out / name).write_bytes(data)
    (out / "version.json").write_text(json.dumps({"version":version}) + "\n", encoding="utf-8")
    (out / ".nojekyll").touch()
    print("Build version:", version)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(ROOT / "dist"), help="Output directory")
    build(pathlib.Path(parser.parse_args().out).resolve())
