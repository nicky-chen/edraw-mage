"""Use independent readers on downloads from the two-page flow.drawio smoke test."""
from io import BytesIO
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from xml.etree import ElementTree
from zipfile import ZipFile

import docx
import openpyxl
from PIL import Image
import pptx


def check_structure(folder, tmp):
    word = docx.Document(folder / "pages.docx")
    assert len(word.inline_shapes) == 2
    slides = pptx.Presentation(folder / "pages.pptx").slides
    assert len(slides) == 2
    for slide in slides:
        assert len(slide.shapes) == 1 and slide.shapes[0].image.ext == "png"
    with ZipFile(folder / "pages.vsdx") as archive:
        for n in (1, 2):
            page = ElementTree.fromstring(archive.read(f"visio/pages/page{n}.xml"))
            shapes = page.findall(".//{*}Shape")
            assert len(shapes) == 1 and shapes[0].get("Type") == "Foreign"
            assert shapes[0].find("{*}ForeignData").get("CompressionType") == "PNG"
    book = openpyxl.load_workbook(folder / "pages.xlsx")
    assert book.sheetnames == ["订单", "复核"]
    assert [sheet["B3"].value for sheet in book] == ["接收\n订单", "记录"]
    assert all(len(sheet._images) == 1 for sheet in book)
    book["复核"]["B3"] = "改后"
    book.save(tmp / "edited.xlsx")
    edited = openpyxl.load_workbook(tmp / "edited.xlsx")
    assert edited["复核"]["B3"].value == "改后"
    assert all(len(sheet._images) == 1 for sheet in edited)


def check_render(folder, tmp, ext, count):
    out = tmp / ext
    out.mkdir()
    subprocess.run(["soffice", "-env:UserInstallation=" + (tmp / "lo").as_uri(),
                    "--headless", "--convert-to", "pdf", "--outdir", str(out),
                    str(folder / ("pages." + ext))], check=True, timeout=60,
                   stdout=subprocess.PIPE)
    pdf = out / "pages.pdf"
    info = subprocess.check_output(["pdfinfo", pdf], text=True, timeout=15)
    assert int(re.search(r"Pages:\s+(\d+)", info)[1]) == count, (ext, info)
    for page in range(1, count + 1):
        ppm = subprocess.check_output(["pdftoppm", "-r", "72", "-f", str(page),
                                       "-singlefile", pdf], timeout=20)
        with Image.open(BytesIO(ppm)) as image:
            ink = sum(image.convert("L").histogram()[:225])
            print(ext, page, image.size, ink)
            assert ink > 100, (ext, page, ink)
            if ext == "svg":
                assert abs(image.width - 600) <= 2 and abs(image.height - 450) <= 2


if __name__ == "__main__":
    source = Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        check_structure(source, root)
        for extension in ("svg", "emf", "docx", "xlsx", "pptx", "vsdx"):
            check_render(source, root, extension, 1 if extension in ("svg", "emf") else 2)
