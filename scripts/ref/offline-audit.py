"""离线界面证据索引。默认写入忽略目录，不执行目标程序，不导出二进制或源码。"""
import argparse
from collections import Counter, defaultdict
import json
import mmap
import struct
from pathlib import Path
import plistlib
import re
import xml.etree.ElementTree as ET


def blocks(raw):
    i = 0
    while i < len(raw):
        tag = raw[i]
        i += 1
        if tag == 1:
            yield tag, b""
            continue
        if i + 4 > len(raw):
            raise ValueError("截断的 Qt 字段")
        size = int.from_bytes(raw[i:i + 4], "big")
        i += 4
        if size == 0xffffffff:  # Qt null QByteArray
            size = 0
        if size > len(raw) - i:
            raise ValueError("Qt 字段越界")
        yield tag, raw[i:i + size]
        i += size


def translations(path):
    raw = path.read_bytes()
    if raw[:16].hex() != "3cb86418caef9c95cd211cbf60a1bddd":
        raise ValueError("未知的 Qt 语言包格式")
    sections = dict(blocks(raw[16:]))
    contexts = defaultdict(list)
    record = {}
    for tag, val in blocks(sections[105]):
        if tag == 1:
            contexts[record.get(7, "")].append(record.get(3, ""))
            record = {}
        elif tag in (3, 7):
            record[tag] = val.decode("utf-16-be" if tag == 3 else "utf-8")
    if sum(map(len, contexts.values())) * 8 != len(sections[66]):
        raise ValueError("中文消息数和 Qt 索引数不匹配")
    return contexts


def leaves(node, parents=()):
    path = (*parents, node["name"]) if node.get("name") else parents
    if not node.get("children"):
        yield {"id": node["id"], "path": path, "type": node["type"]}
    for child in node.get("children", []):
        yield from leaves(child, path)


def sdk(root):
    # 仅提取界面事件、方法名和行号，便于回到原文件核实。
    for path in sorted(root.glob("config/*sdk*/**/*.map")):
        source_map = json.loads(path.read_text())
        for name, body in zip(source_map["sources"], source_map.get("sourcesContent", [])):
            if not body or not name.endswith("/src/App.vue"):
                continue
            methods = {}
            for line_no, line in enumerate(body.splitlines(), 1):
                match = re.match(r"^\s*(?:async )?([a-zA-Z_$]\w*)\s*\([^)]*\)\s*\{", line)
                if match and match[1] not in ("if", "switch", "for", "while", "catch"):
                    methods[match[1]] = line_no
            yield {"file": str(path.relative_to(root)), "source": name, "methods": methods}


UI_CLASSES = """
UserGuidePage GuideWidget DrawGuideWidget OperateGuideDialog GifGuideWidget
MindMapPage OrgChartPage OrgChartImportDialog OrgChartWizard OrgChartTextStyleDialog
GanttPage GanttChartWizard GanttExceptDateDialog GanttInsertColumnDialog
GanttMangeColummnDialog GanttOptionDialog GanttOptionWidget GanttShowWidget
TextAlignMenu TextPathMenu ShadowMenu ShadowPage LineColorPage LineStylePage
LineStyleDialog NewLineStyleDialog FillPage FillStylePage ThemeConnectorMenu
ThemeColorMenu ThemeTextMenu HandDrawStyleMenu FontDialog EDFontComboBox
LeftDockSettingDialog RightDockSettingDialog ShapeFloatMenu LibraryWidget
ScreenToolBar ScreenShotWidget SpellCheckWidget DefineFieldDialog PropertyPage
PropertyItem ShapeStatisticsButton ShapeStatisticsDialog ShapeSheetView
HistoryButton HistoryNewPage HistoryPage RecoveryButton RecoveryDialog RecoveryListItem
FileRecoveryDialog FindReplaceWidget PasteSpecialDialog ReplaceColorDialog
BatchImageReplaceDialog ChartDataWidget ClipExcelDataFormatChooseDialog
GanttImportDataWidget FullScreenToolBar ShadowStyleButton RibbonWindow
MdiTitle MdiButton MdiView FrontPageTitleBar DockTitleBar MacMenuBar
DefinePropertyDialog ExportPropertyDialog ShapeDataDialog SmartShapePage
SmartShapeWidget SmartShapeDialog DMShapeDialog MapDataWidget FloatMapWidget
FloatImageWidget ImagePropertyDialog FloatEChartWidget FloatChartWidget
FloatFloorPlanWidget FloatGanttWidget FloatSwimLaneWidget FloatOrgChartWidget
AIToolMenu AIFloatButton AIPage OCRDialog
NewAIPage AIInputWidget AIStartWidget AIDrawingWidget AIMessageWidget AITemplateWidget
HomeTemplateWidget CefAiDiagramGeneratorView CefAiImageDialog CefAiImgProcessDialog
OCRImagePreviewWidget OCRSelectImageButton OCRSelectImageWidget
""".split()


def qt_names(blob, pos, name):
    # Qt 5 的 64 位静态字符串表。首项指向类名，之后的每项必须紧接前一个 NUL。
    stride = 24
    for count in range(2, min(pos // stride, 1024) + 1):
        base = pos - count * stride
        if struct.unpack_from("<iiI4xq", blob, base) != (-1, len(name), 0, count * stride):
            continue
        end = pos
        names = []
        for index in range(count):
            at = base + index * stride
            ref, length, capacity, offset = struct.unpack_from("<iiI4xq", blob, at)
            if ref != -1 or capacity or length < 0 or at + offset != end:
                break
            end += length + 1
            if end > len(blob) or blob[end - 1] != 0:
                break
            value = blob[end - length - 1:end - 1]
            names.append(value.decode("ascii", errors="replace"))
        else:
            return base, names
    return None


def ui_segments(blob):
    """只处理首个小端 64 位 Mach-O 中的普通段指针，其他布局保留名字表。"""
    start = 0
    if blob[:4] == b"\xca\xfe\xba\xbe" and len(blob) >= 28:
        start = struct.unpack_from(">I", blob, 16)[0]
    if start + 32 > len(blob) or blob[start:start + 4] != b"\xcf\xfa\xed\xfe":
        return {}
    count, size = struct.unpack_from("<II", blob, start + 16)
    pos = start + 32
    end = pos + size
    segments = {}
    if end > len(blob):
        return {}
    for _ in range(count):
        if pos + 8 > end:
            return {}
        cmd, length = struct.unpack_from("<II", blob, pos)
        if length < 8 or pos + length > end:
            return {}
        if cmd == 0x19 and length >= 72:
            name, addr, _, off, span = struct.unpack_from("<16sQQQQ", blob, pos + 8)
            if start + off + span <= len(blob):
                segments[name.rstrip(b"\0")] = (start + off, addr, span)
        pos += length
    return segments


def qt_methods(blob, offset, limit, names):
    # Qt 5 revision 8。方法表索引指向完整字符串表，空串、重复名和类型名不可剔除。
    if offset < 0 or offset + 56 > limit or limit > len(blob):
        return None
    header = struct.unpack_from("<14I", blob, offset)
    count, first, signals = header[4], header[5], header[13]
    if (header[:4] != (8, 0, 0, 0) or first != 14 or not signals <= count <= 1024
            or offset + (first + 5 * count) * 4 > limit):
        return None
    methods = []
    expected = first + 5 * count
    for i in range(count):
        name, argc, args, tag, flags = struct.unpack_from("<5I", blob, offset + (first + i * 5) * 4)
        kind = {0: "method", 4: "signal", 8: "slot"}.get(flags & 12)
        expected_end = expected + 1 + argc * 2
        if (not kind or (kind == "signal") != (i < signals)
                or name >= len(names) or tag >= len(names) or argc > 64
                or not re.fullmatch(r"[A-Za-z_]\w*", names[name])
                or args != expected or offset + expected_end * 4 > limit):
            return None
        labels = struct.unpack_from(f"<{argc}I", blob, offset + (args + 1 + argc) * 4)
        if any(index >= len(names) for index in labels):
            return None
        methods.append(dict(kind=kind, name=names[name], parameters=[names[j] for j in labels]))
        expected = expected_end
    return methods


def ui_methods(blob, segments, base, names):
    # QMetaObject 的相邻两项分别引用字符串表和元数据。只用两表，不读函数体。
    if b"__DATA" not in segments or b"__TEXT" not in segments:
        return {}
    data, addr, span = segments[b"__DATA"]
    text, text_addr, text_span = segments[b"__TEXT"]
    if not data <= base < data + span:
        return {}
    marker = struct.pack("<Q", addr + base - data)
    pos = blob.find(marker, data, data + span)
    while pos != -1 and pos + 16 <= data + span:
        ptr = struct.unpack_from("<Q", blob, pos + 8)[0]
        if text_addr <= ptr < text_addr + text_span:
            offset = text + ptr - text_addr
            methods = qt_methods(blob, offset, text + text_span, names)
            if methods:
                return dict(method_offset=offset, methods=methods)
        pos = blob.find(marker, pos + 1, data + span)
    return {}


def native_ui(root, info):
    # 只读界面类的元对象名字，逐类限定，忽略函数体和资源。
    path = root / "MacOS" / info["CFBundleExecutable"]
    with path.open("rb") as file, mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as blob:
        segments = ui_segments(blob)
        for name in UI_CLASSES:
            marker = b"\0" + name.encode("ascii") + b"\0"
            pos = blob.find(marker)
            while pos != -1:
                table = qt_names(blob, pos + 1, name)
                if table is not None:
                    base, names = table
                    ids = [s for s in names[1:] if re.fullmatch(r"[a-zA-Z_]\w*", s)]
                    yield name, dict(offset=pos + 1, identifiers=ids,
                                     **ui_methods(blob, segments, base, names))
                    break
                pos = blob.find(marker, pos + 1)


def embedded_pages(root):
    # 位置按解码后的字符计数，缺失返回 null。命中词只用于回查上下文。
    probes = {
        "echartsdk": ["标签设置", "图例设置", "handleInitChartPreview",
                      "handleRenferEchartOption", "handleRenferEchartOptionWithSize"],
        "verticalsdk": ["window.app", "竖排文本", "toolbarKeys:[Mt.UNDO", "window.editor=",
                        "window.toolbar=", "valueHtmlChange", "jsCallSetSvgHtmlData"],
        "mathsdk": ["window.math", "MathML", "matrix"],
    }
    for folder, markers in probes.items():
        for path in sorted((root / "config" / folder / "assets").glob("*.js")):
            if "legacy" in path.name:
                continue
            body = path.read_text()
            offsets = {key: (body.index(key) if key in body else None) for key in markers}
            yield {"file": str(path.relative_to(root)), "offsets": offsets}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=Path("design/ref/extracted/offline-audit.json"))
    args = parser.parse_args()
    root = args.app / "Contents"
    info = plistlib.loads((root / "Info.plist").read_bytes())
    version = info["CFBundleShortVersionString"]
    functions = [{"id": e.attrib["FunctionId"], "name": e.attrib["Name"]}
                 for e in ET.parse(root / "config/fun_metadata_keywords.xml").getroot()]
    search = list(leaves(json.loads((root / "config/search.json").read_text("utf-8-sig"))))
    contexts = translations(root / "lang/cn.qm")
    catalogs = {}
    for folder in ("config/max", "config/dic", "config/mxStencil", "config/mapsdk/mapdata",
                   "config/importSampleFile", "library", "templates", "texture", "iframe",
                   "charts", "marks", "aitemplate", "config/aiexample"):
        catalogs[folder] = Counter(p.suffix for p in (root / folder).rglob("*") if p.is_file())
    themes = {}
    for file in sorted((root / "config/max").glob("*.xml")):
        try:
            themes[file.name] = len(ET.parse(file).getroot())
        except ET.ParseError:
            themes[file.name] = None
    project = Path(__file__).resolve().parents[2]
    ribbon = (project / "src/ribbon/RibbonTabs.tsx").read_text()
    planned = re.findall(r'<PlannedButton\b[^>]*?label=\{b\("([^"]+)"\)\}', ribbon)
    result = dict(version=version, functions=functions, search=search, contexts=contexts,
                  catalogs=catalogs, themes=themes, map_sources=list(sdk(root)), planned=planned,
                  embedded_pages=list(embedded_pages(root)), native_ui=dict(native_ui(root, info)))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(version, len(functions), len(search), len(contexts), sum(map(len, contexts.values())))
    print("功能区占位", len(planned), ", ".join(planned))
    print("原生界面类名表", len(result["native_ui"]), "/", len(UI_CLASSES))
    tables = [v["methods"] for v in result["native_ui"].values() if "methods" in v]
    print("已核验方法表", len(tables), "方法条目", sum(map(len, tables)))
    print("索引已写入", args.out)


if __name__ == "__main__":
    main()
