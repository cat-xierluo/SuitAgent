"""Rebuild the three fictional PDFs using a pinned Noto Sans SC font, offline.

Use Python 3.11+, fonttools==4.62.1 and reportlab==4.4.10.
The output directory must be new. See README.md for the font source.
"""
import argparse
from hashlib import sha256
from io import BytesIO
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont as PDFont
from reportlab.pdfgen.canvas import Canvas

FONT_SHA = "a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da"
INK, BLUE, GRAY = "#182e46", "#1554b4", "#445d79"
RULE, MIST = "#ccdaed", "#edf4ff"
W, H = A4
LEFT, RIGHT = 42, W - 42


def install_fonts(path):
    data = path.read_bytes()
    if sha256(data).hexdigest() != FONT_SHA:
        raise ValueError("Unexpected Noto Sans SC font. Check the pinned SHA-256.")
    font = TTFont(BytesIO(data), recalcTimestamp=False)
    # Limit the font to this script's text and basic ASCII before embedding.
    chars = set(Path(__file__).read_text(encoding="utf-8"))
    chars.update(chr(i) for i in range(32, 127))
    subsetter = subset.Subsetter(options=subset.Options(layout_features=[]))
    subsetter.populate(text="".join(sorted(chars)))
    subsetter.subset(font)
    for weight, face in [(400, "Body"), (650, "Title")]:
        instance = instantiateVariableFont(font, {"wght": weight}, inplace=False)
        instance.recalcTimestamp = False
        # Distinct PostScript names keep the two PDF subsets separate.
        for name in instance["name"].names:
            if name.nameID == 6:
                name.string = ("SuitReceipt-" + face).encode(name.getEncoding())
        buf = BytesIO()
        instance.save(buf)
        pdfmetrics.registerFont(PDFont(face, BytesIO(buf.getvalue())))


class Form:
    def __init__(self, path, title):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.doc = Canvas(str(path), pagesize=A4, invariant=1, pageCompression=1,
                          initialFontName="Body", initialFontSize=11)
        self.doc.setAuthor("SuitAgent")
        self.doc.setTitle(title + " / 虚构样例")
        self.doc.setSubject("合成材料，仅供离线功能验证，无真实交易")
        self.doc.setCreator("SuitAgent")
        self.doc.setProducer("ReportLab")

    def label(self, x, top, text, size=11, color=INK, strong=False, right=False):
        face = "Title" if strong else "Body"
        width = pdfmetrics.stringWidth(text, face, size)
        x = x - width if right else x
        if x < LEFT - .1 or x + width > RIGHT + .1:
            raise ValueError(text)
        self.doc.setFont(face, size)
        self.doc.setFillColor(colors.HexColor(color))
        self.doc.drawString(x, H - top, text)

    def line(self, y, weight=.6, color=RULE):
        self.doc.setStrokeColor(colors.HexColor(color))
        self.doc.setLineWidth(weight)
        self.doc.line(LEFT, H - y, RIGHT, H - y)

    def tint(self, y, height):
        self.doc.setFillColor(colors.HexColor(MIST))
        self.doc.roundRect(LEFT, H - y - height, RIGHT - LEFT, height, 5, stroke=0, fill=1)

    def start(self, group, identifier, title, sub):
        self.label(LEFT, 53, group, 11, BLUE, True)
        self.label(RIGHT, 53, identifier, 10, GRAY, right=True)
        self.line(67, 1.6, BLUE)
        self.label(LEFT, 119, title, 26, INK, True)
        self.label(LEFT, 147, sub, 11, GRAY)
        self.label(RIGHT, 119, "虚构样例", 12, BLUE, True, right=True)

    def end(self, num, footer):
        self.line(763)
        self.label(LEFT, 789, footer, 10, GRAY)
        self.label(RIGHT, 789, f"第 {num} 页 / 共 2 页", 10, BLUE, right=True)
        self.doc.showPage()
        if num == 2:
            self.doc.save()

    def section(self, y, num, text):
        self.label(LEFT, y, num, 12, BLUE, True)
        self.label(LEFT + 30, y, text, 14, INK, True)

    def pair(self, y, left, right):
        for x, (key, val) in zip((56, 320), (left, right)):
            self.label(x, y, key, 10, GRAY)
            self.label(x + 65, y, val, 11, INK, True)

    def table(self, y, rows):
        self.tint(y, 33)
        for i, row in enumerate(rows):
            for x, text in zip((56, 215, 348, 458), row):
                self.label(x, y + 22 + i * 40, text, 11, BLUE if not i else INK, not i)
            if i:
                self.line(y + 37 + i * 40)


def delivery(root):
    f = Form(root / "J1/青禾送货回单-v1-虚构样例.pdf", "青禾设备采购争议 / 送货回单 v1")
    left, right = "青禾设备采购争议", "SuitAgent   /   J1   /   A1   /   QH-1216-01"
    footer = "合成材料，不涉及真实交易、客户或签章。"
    f.start(left, right, "随货清单", "随货联 / 与第 2 页收货联配套阅读     ·     版本 v1")
    f.tint(179, 90)
    f.pair(211, ("发货方", "南堤设备（虚构）"), ("收货方", "青禾工坊（虚构）"))
    f.pair(246, ("发出时间", "2026 年 12 月 16 日 13:20"), ("收货地点", "示例仓 03 号门"))
    f.section(314, "01", "装箱明细")
    f.table(335, [
        ("箱号", "名称", "包装", "数量"),
        ("01 至 04", "传动组件", "封箱", "4 箱"),
        ("05 至 09", "控制组件", "封箱", "5 箱"),
        ("10 至 12", "连接配件", "封箱", "3 箱"),
    ])
    f.label(RIGHT, 518, "合计 12 箱", 12, BLUE, True, right=True)
    f.section(566, "02", "随附说明")
    f.label(LEFT, 599, "本联列明发出时的装箱记录，箱号与收货联的批次编号对应。")
    f.label(LEFT, 627, "运输途中如有短缺或包装破损，请在收货联备注栏记载。")
    f.label(LEFT, 655, "清单一联、收货记录一联，共两页。")
    f.line(692)
    f.pair(723, ("登记部门", "示例仓发运组"), ("批次编号", "QH-1216-01"))
    f.end(1, footer)

    f.start(left, right, "送货回单", "收货联 / 批次与第 1 页随货清单一致     ·     版本 v1")
    f.tint(179, 90)
    f.pair(211, ("收货方", "青禾工坊（虚构）"), ("收货地点", "示例仓 03 号门"))
    f.pair(246, ("签收时间", "2026 年 12 月 16 日 15:40"), ("批次编号", "QH-1216-01"))
    f.section(314, "01", "到货登记")
    f.table(335, [("箱号范围", "实收数量", "外包装", "交接方式"),
                  ("01 至 12", "12 箱", "完好", "现场清点")])
    f.section(463, "02", "收货备注")
    f.tint(484, 68)
    f.label(56, 525, "共计十二箱，外包装完好。仅确认收货数量，技术验收另行办理。", 13, INK, True)
    f.section(602, "03", "交接记录")
    f.pair(641, ("交付岗位", "示例仓发运组"), ("接收岗位", "示例仓收货组"))
    f.pair(674, ("记录日期", "2026 年 12 月 16 日"), ("记录形式", "纸面登记"))
    f.label(LEFT, 727, "本页为虚构的业务记录，未附真实签名、印章或联系方式。", 10, GRAY)
    f.end(2, footer)


def payment(root, n, project, day, folder):
    f = Form(root / "batch" / folder / f"卷{n}/费用/回单.pdf", f"卷 {n} / 缴费回单资料")
    footer = f"演示材料 / 非金融机构文件     ·     卷 {n}"
    for num, (title, sub, rows, notes) in enumerate([
        ("收件记录", "费用资料 / 经办整理页", [
            ("卷内编号", f"卷 {n} · {project}项目"),
            ("交办标识", f"交 {n} / 内 {n}"),
            ("程序", f"一审 · A{n}"),
            ("费用通知", f"F{n} / 案件受理费"),
            ("通知列示金额", "1,200.00 元"),
            ("本次来件", "缴费回单资料 · 共 2 页"),
        ], [
            "首页摘录费用通知及交接信息。付款记录见本件下一页。",
            "通知金额仅表示应缴数，收件登记本身不确认实际支付。",
        ]),
        ("缴费回单资料", "付款明细 / 供模拟核对", [
            ("案件与程序", f"卷 {n} / 一审 A{n} / {project}项目"),
            ("关联费用", f"F{n} · 案件受理费"),
            ("付款标识", f"P{n} / 示例回执 DEMO-{n}"),
            ("付款方", f"{project}项目组（虚构）"),
            ("收款方", "教学收款组（虚构）"),
            ("付款日期", f"2026 年 12 月 {day} 日"),
            ("付款记录", "已支付 1,200.00 元"),
            ("出具方", "示例交易记录组（虚构）"),
        ], [
            f"仅记录付款 P{n} 对应费用 F{n} 的一次支付。",
            "本件没有记载其他费用、退款或其他程序的付款。",
        ]),
    ], start=1):
        f.start("SuitAgent / 项目表试读", "演示行 · 第 02 批", title, sub)
        f.tint(176, 48)
        f.label(56, 206, "虚构教学样张 · 无真实交易，不作收付凭证", 12, BLUE, True)
        for i, (label, value) in enumerate(rows):
            y = 267 + i * 43
            f.label(LEFT, y, label, 11, GRAY)
            f.label(204, y, value, 12, INK, True)
            f.line(y + 17)
        f.section(637, "01", "收件附记" if num == 1 else "付款附记")
        for i, note in enumerate(notes):
            f.label(LEFT, 672 + i * 28, note)
        f.end(num, footer)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("font", type=Path)
    parser.add_argument("output", type=Path, help="a new directory for the three PDF files")
    args = parser.parse_args()
    install_fonts(args.font)
    args.output.mkdir(exist_ok=False)
    delivery(args.output)
    payment(args.output, 18, "青屿", 20, "01-盘点/卷目录")
    payment(args.output, 17, "青榆", 22, "02-补件")
    for sample in sorted(args.output.rglob("*.pdf")):
        print(sha256(sample.read_bytes()).hexdigest(), sample.relative_to(args.output))
