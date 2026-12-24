"""使用 Pillow 独立检查帧序、引线方向、线宽、背景与循环标记。"""
import sys
from PIL import Image

with Image.open(sys.argv[1]) as gif:
    scale = int(sys.argv[2])
    assert gif.size == (400 * scale, 240 * scale)
    assert gif.n_frames == 20
    assert gif.info.get("loop") == (0 if scale == 1 else None)
    for i in range(20):
        gif.seek(i)
        assert gif.info["duration"] == 80
        frame = gif.convert("RGB")
        assert min(frame.getpixel((8, 8))) > 230
        for y, sign in [(80, 1), (160, -1)]:
            area = frame.crop((0, (y-6)*scale, 400*scale, (y+6)*scale))
            blue = [(x, j) for j in range(area.height) for x in range(area.width)
                    for r, g, b in [area.getpixel((x, j))] if b - r > 75 and b > 140]
            assert blue, (i, y, "missing pulse")
            target = (40 + 16*(i+1)) if sign > 0 else (360 - 16*(i+1))
            assert all(-43 <= sign * (x/scale - target) <= 3 for x, j in blue), (i, y, target, min(blue), max(blue))
            assert any(abs(x/scale - target) <= 2 for x, j in blue)
            assert all(abs((j+0.5)/scale-6) <= 1.1 for x,j in blue if abs(x/scale-target)>3)
            # 引线以外的原线完整保留，不能在移动时变粗。
            x = (120 if target>200 else 260)*scale
            assert sum(min(area.getpixel((x,j)))<225 for j in range(area.height)) == 2*scale
