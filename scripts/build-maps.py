"""Generate offline map symbols from Natural Earth public domain data.

Install pyshp 2.3.1. Run python3 scripts/build-maps.py <directory with original ZIPs>.
https://www.naturalearthdata.com/about/terms-of-use/
https://naturalearth.s3.amazonaws.com/50m_cultural/ne_50m_admin_0_countries.zip (5.1.1)
https://naturalearth.s3.amazonaws.com/50m_cultural/ne_50m_admin_1_states_provinces.zip (5.1.1)
https://naturalearth.s3.amazonaws.com/10m_cultural/ne_10m_populated_places.zip (5.1.2)
"""
import json
import math
import sys
from pathlib import Path

import shapefile

root = Path(__file__).resolve().parents[1]
source = Path(sys.argv[1])
entries, shapes, bounds = [], {}, {}


def read(name):
    return shapefile.Reader(str(source / ("ne_" + name + ".zip")))


def project(x, y):
    # Clip poles, where Mercator is undefined.
    return x, -math.degrees(math.asinh(math.tan(math.radians(min(85, max(-85, y))))))


def simplify(points, tolerance):
    """Douglas-Peucker with a tolerance in normalized symbol coordinates."""
    if len(points) < 3:
        return points
    x, y = points[0]
    dx, dy = points[-1][0] - x, points[-1][1] - y
    length = dx*dx + dy*dy
    far, index = tolerance*tolerance, None
    for i, (u, v) in enumerate(points[1:-1], 1):
        t = min(1, max(0, ((u-x)*dx + (v-y)*dy)/length)) if length else 0
        d = (x + t*dx - u)**2 + (y + t*dy - v)**2
        if d > far:
            far, index = d, i
    if index is None:
        return [points[0], points[-1]]
    return simplify(points[:index+1], tolerance)[:-1] + simplify(points[index:], tolerance)


def add(kind, key, names, records, wrap=False):
    rings = []
    for record in records:
        shape = record.shape
        for i, j in zip(shape.parts, list(shape.parts[1:])+[len(shape.points)]):
            rings.append([project(x+360 if wrap and x < -30 else x, y) for x, y in shape.points[i:j]])
    xs, ys = zip(*(p for ring in rings for p in ring))
    x, y = min(xs), min(ys)
    w, h = max(xs)-x, max(ys)-y
    bounds[key] = x, y, w, h
    paths = []
    for ring in rings:
        points = simplify([((u-x)/w, (v-y)/h) for u, v in ring], 0.002)
        if len(points) >= 4:
            paths.append("M" + "L".join(f"{u:.4f} {v:.4f}" for u, v in points[:-1]) + "Z")
    assert paths and key not in shapes, key
    scale = min(410/w, 300/h)
    shapes[key] = dict(outline="".join(paths))
    entries.append(dict(kind=kind, id=key, names=names, width=round(w*scale), height=round(h*scale)))


countries = {r.record.ADM0_A3: r for r in read("50m_admin_0_countries").shapeRecords()}
regions = [
    ("World", "世界", "世界"), ("Asia", "亚洲", "亞洲"), ("Africa", "非洲", "非洲"),
    ("Antarctica", "南极洲", "南極洲"), ("Europe", "欧洲", "歐洲"),
    ("Oceania", "大洋洲", "大洋洲"), ("South America", "南美洲", "南美洲"),
    ("North America", "北美洲", "北美洲"),
]
for i, (en, zh, tw) in enumerate(regions):
    records = [r for r in countries.values() if not i or r.record.CONTINENT == en]
    add("world", en.lower().replace(" ", "_"), [zh, tw, en], records, i in (1, 4, 5))

special = {"MAC": ["澳门", "澳門", "Macao"], "HKG": ["香港", "香港", "Hong Kong"],
           "TWN": ["台湾省", "臺灣省", "Taiwan"]}
for code, record in countries.items():
    if code in special:
        continue
    r = record.record
    names = [r.NAME_ZH or r.NAME, r.NAME_ZHT or r.NAME, r.NAME]
    parts = [record]
    if code == "CHN":
        names = ["中国", "中國", "China"]
        parts += [countries[k] for k in special]
    add("country", code.lower(), names, parts, code in ("RUS", "FJI", "KIR", "NZL"))

provinces = {}
for record in read("50m_admin_1_states_provinces").shapeRecords():
    r = record.record
    if r.adm0_a3 == "CHN":
        key = r.iso_3166_2.lower().replace("-", "_")
        provinces[r.name] = key
        add("province", key, [r.name_zh, r.name_zht, r.name_en], [record])
for code, names in special.items():
    add("province", code.lower(), names, [countries[code]])
aliases = {"Nei Mongol": "Inner Mongol", "Ningxia Hui": "Ningxia", "Xinjiang Uygur": "Xinjiang"}
for r in read("10m_populated_places").records():
    if r.ADM0_A3 in special:
        parent = r.ADM0_A3.lower()
    elif r.ADM0_A3 == "CHN":
        parent = provinces[aliases.get(r.ADM1NAME, r.ADM1NAME)]
    else:
        continue
    x, y, w, h = bounds[parent]
    u, v = project(r.LONGITUDE, r.LATITUDE)
    a, b = (u-x)/w, (v-y)/h
    key = "city_" + str(r.NE_ID)
    assert key not in shapes
    # Mark locality on its parent outline. City boundaries are not supplied by this dataset.
    radius = min(w, h)*0.019
    rx, ry = radius/w, radius/h
    marker = f"M{a-rx:.5f} {b:.5f}A{rx:.5f} {ry:.5f} 0 1 0 {a+rx:.5f} {b:.5f}A{rx:.5f} {ry:.5f} 0 1 0 {a-rx:.5f} {b:.5f}Z"
    # Outer ring stays visible even under a selected symbol's connection dot.
    rx, ry = 1.8*rx, 1.8*ry
    marker += f"M{a-rx:.5f} {b:.5f}A{rx:.5f} {ry:.5f} 0 1 0 {a+rx:.5f} {b:.5f}A{rx:.5f} {ry:.5f} 0 1 0 {a-rx:.5f} {b:.5f}Z"
    shapes[key] = dict(parent=parent, details=marker)
    info = next(item for item in entries if item["id"] == parent)
    entries.append(dict(info, kind="city", id=key, names=[r.NAME_ZH, r.NAME_ZHT or r.NAME_ZH, r.NAME]))


def write(file, data):
    file.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"))+"\n")


write(root / "src/lib/mapCatalog.json", entries)
write(root / "src-tauri/src/engine/maps.json", shapes)

# Relative region frames use the same projection as the individual province symbols.
px, py, pw, ph = bounds["chn"]
def label_band(path, height):
    """Intersect horizontal interior spans across a line of text, keeping the widest."""
    edges = []
    for ring in path.split("Z")[:-1]:
        pts = [tuple(map(float, pt.split())) for pt in ring[1:].split("L")]
        edges.extend(zip(pts, pts[1:] + pts[:1]))
    lines = []
    best = (0, 0, 0)
    for row in range(int(height)):
        y = (row + 0.5) / height
        xs = sorted(a + (c-a)*(y-b)/(d-b) for (a,b), (c,d) in edges if (b > y) != (d > y))
        lines.append(list(zip(xs[::2], xs[1::2])))
        if len(lines) < 9:
            continue
        spans = lines[-9]
        for line in lines[-8:]:
            spans = [(max(l, x), min(r, z)) for l,r in spans for x,z in line if max(l,x) < min(r,z)]
        for left, right in spans:
            best = max(best, (right-left, (left+right)/2, (row-3.5)/height))
    return best


frames = {}
for entry in entries:
    if entry["kind"] == "province":
        x, y, w, h = bounds[entry["id"]]
        band = label_band(shapes[entry["id"]]["outline"], h/ph * 300)
        frames[entry["id"]] = [round(v, 8) for v in ((x-px)/pw, (y-py)/ph, w/pw, h/ph, *band)]
write(root / "src-tauri/src/engine/province-frames.json", frames)
