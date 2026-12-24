"""独立读取浏览器下载的当前页线稿。需 ezdxf 1.4。"""
import sys
import math
import ezdxf

doc = ezdxf.readfile(sys.argv[1])
audit = doc.audit()
assert not audit.errors and not audit.fixes, [e.message for e in audit.errors + audit.fixes]
assert doc.dxfversion == "AC1021" and doc.units == 4
space = doc.modelspace()
labels = space.query("TEXT")
assert len(labels) == 1 and labels[0].dxf.text == "订单 CAD"
assert labels[0].dxf.rotation == 270
assert labels[0].dxf.valign == 2
lines = space.query("LWPOLYLINE")
assert len(lines) >= 4
box, = [line for line in lines if line.dxf.layer == "0"]
assert box.closed and box.rgb == (204, 85, 0)
xs, ys = zip(*box.get_points("xy"))
mm = 25.4 / 72
height = float(sys.argv[2])
# 144 × 72 pt，绕 (144, 136) 顺时针转 90°，DXF 以左下角为原点。
for actual, points in zip((min(xs),max(xs),min(ys),max(ys)),(108,180,height-208,height-64)):
    assert math.isclose(actual, points * mm, abs_tol=0.00001), (actual,points)
path = [line for line in lines if not line.closed and line.dxf.layer == "L1_图层_详细"]
assert any(math.isclose(abs(line[-1][0] - line[0][0]),76.2,abs_tol=0.00001) for line in path)
print("DXF audit OK", len(lines), "polylines")
