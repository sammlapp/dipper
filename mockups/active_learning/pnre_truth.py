#!/usr/bin/env python3
"""Ground truth for the PNRE SongSpace: which pool clips contain which species.

Reads the expert annotations shipped with the PNRE dataset (dipper_import/annotations.csv) and the
clip list of the SongSpace (POST /songspace/al/pool/clips), and writes data/pnre_truth.json:

    {"n_clips": 4620, "min_overlap_s": 0.1,
     "species": [{"code": "OVEN", "name": "Ovenbird", "n_pos": 123, "clip_ids": [...]}, ...]}

A clip counts as positive for a species if one of its annotations overlaps the clip's window by at
least --min-overlap seconds. The mock-ups use this as the simulated reviewer ("oracle") to measure
how fast each active-learning strategy finds a species. Standard library only.

    python3 pnre_truth.py --annotations <pnre>/dipper_import/annotations.csv \
        --db-path ~/dipper_songspaces/pnre --api http://localhost:18765
"""
import argparse
import csv
import json
import os
import urllib.request
from collections import defaultdict


def post(api, path, body):
    request = urllib.request.Request(
        api + path, data=json.dumps(body).encode(), headers={"content-type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        result = json.load(response)
    if result.get("status") != "ok":
        raise RuntimeError(f"{path}: {result.get('error')}")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--annotations", required=True)
    parser.add_argument("--db-path", default=os.path.expanduser("~/dipper_songspaces/pnre"))
    parser.add_argument("--api", default="http://localhost:18765")
    parser.add_argument("--min-overlap", type=float, default=0.1, help="seconds of overlap that make a clip positive")
    parser.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "pnre_truth.json"))
    args = parser.parse_args()

    summary = post(args.api, "/songspace/al/pool/summary", {"db_path": args.db_path})
    clips = post(args.api, "/songspace/al/pool/clips", {"db_path": args.db_path, "limit": summary["n_clips"]})["clips"]
    assert len(clips) == summary["n_clips"], (len(clips), summary["n_clips"])

    by_file = defaultdict(list)
    for clip in clips:
        by_file[clip["file"]].append(clip)

    species = {}
    unmatched_files = set()
    with open(args.annotations, newline="") as handle:
        for row in csv.DictReader(handle):
            file_clips = by_file.get(row["file"])
            if file_clips is None:
                unmatched_files.add(row["file"])
                continue
            start, end = float(row["start_time"]), float(row["end_time"])
            entry = species.setdefault(row["species_code"], {"code": row["species_code"], "name": row["class_name"], "ids": set()})
            for clip in file_clips:
                overlap = min(end, clip["end_time"]) - max(start, clip["start_time"])
                if overlap >= args.min_overlap or (end - start < args.min_overlap and overlap >= end - start):
                    entry["ids"].add(clip["clip_id"])

    if unmatched_files:
        print(f"warning: {len(unmatched_files)} annotated files are not in the SongSpace, e.g. {sorted(unmatched_files)[:2]}")
    result = {
        "n_clips": len(clips),
        "min_overlap_s": args.min_overlap,
        "species": sorted(
            ({"code": s["code"], "name": s["name"], "n_pos": len(s["ids"]), "clip_ids": sorted(s["ids"])} for s in species.values()),
            key=lambda s: -s["n_pos"],
        ),
    }
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w") as handle:
        json.dump(result, handle)
    print(f"wrote {args.out}: {len(result['species'])} species, {len(clips)} clips")
    for s in result["species"][:15]:
        print(f"  {s['code']:6s} {s['name']:28s} {s['n_pos']:5d} clips ({100 * s['n_pos'] / len(clips):.1f}%)")


if __name__ == "__main__":
    main()
