#!/usr/bin/env python3
"""
Stream-split a contours GeoJSONSeq file into elevation-density subsets,
with O(1) memory.

Produces two subset files:
  - 100 m contours (ele divisible by 100)   -> for low zoom (z9-10)
  - 50 m contours  (ele divisible by 50)     -> for mid zoom (z11-12)
The original (all 10 m contours) is reused as-is for high zoom (z13-14).

Usage: split_contours.py <input.geojsonl> <out_100m.geojsonl> <out_50m.geojsonl>
"""
import json
import sys


def main(in_path, out_100, out_50):
    n = n100 = n50 = 0
    with open(in_path) as fin, \
         open(out_100, "w") as f100, \
         open(out_50, "w") as f50:
        for line in fin:
            feat = json.loads(line)
            ele = feat.get("properties", {}).get("ele")
            if ele is None:
                continue
            ele = int(ele)
            if ele % 100 == 0:
                f100.write(line)
                n100 += 1
            if ele % 50 == 0:
                f50.write(line)
                n50 += 1
            n += 1
            if n % 100000 == 0:
                print(f"  ...{n} features scanned")
        print(f"scanned {n} features | 100m: {n100} | 50m: {n50}")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("usage: split_contours.py <input> <out_100m> <out_50m>")
    main(sys.argv[1], sys.argv[2], sys.argv[3])
