"""Write review.html: every built headshot at app sizes (44px, 56px) and large, flagged ones first.

usage: python3 make_review.py     (run after build_headshots.py; open via serve.py at /review.html)
"""
import html
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys_path = HERE / "build_headshots.py"
report = json.loads((HERE / "work" / "report.json").read_text())


def slug(name):
    import re
    name = re.sub(r"['’]", "", name.lower())
    return re.sub(r"[^a-z0-9]+", "-", name).strip("-")


items = sorted(report.items(), key=lambda kv: (not kv[1]["flags"], kv[0]))
cards = []
for name, info in items:
    flags = ", ".join(info["flags"])
    cards.append(f'''<div class="card{' flagged' if flags else ''}"><img class="lg" src="headshots_svg/{slug(name)}.svg" loading="lazy">
<div class="row"><img class="sm" src="headshots_svg/{slug(name)}.svg" loading="lazy"><img class="md" src="headshots_svg/{slug(name)}.svg" loading="lazy">
<span>{html.escape(name)}</span></div>{f'<div class="flags">{flags}</div>' if flags else ''}</div>''')
(HERE / "review.html").write_text(f'''<!doctype html><meta charset=utf-8><title>Headshot review</title>
<style>body{{margin:0;padding:16px;background:#eef1f4;font:13px -apple-system,system-ui,sans-serif;color:#1d2530}}
h1{{font-size:16px}} .grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px}}
.card{{background:#fff;border-radius:10px;padding:8px;box-shadow:0 0 0 1px #d5dbe1}} .card.flagged{{box-shadow:0 0 0 2px #d9a521}}
.lg{{width:100%;aspect-ratio:1;border-radius:8px;display:block}} .row{{display:flex;align-items:center;gap:8px;margin-top:6px}}
.sm{{width:44px;height:44px;border-radius:9px}} .md{{width:56px;height:56px;border-radius:12px}} .row span{{font-weight:600}}
.flags{{color:#9a6b00;font-size:11.5px;margin-top:4px}}</style>
<h1>{len(items)} headshots · {sum(1 for _, i in items if i["flags"])} flagged (shown first)</h1><div class="grid">{"".join(cards)}</div>''')
print(f"review.html: {len(items)} cards")
