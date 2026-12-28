# 虚构材料

这些材料只用于离线体验。所有当事人、付款和业务记录均为虚构。请在副本中做改名、补件和换版试验。

## 从一页原件核对文稿

先打开[青禾送货回单](J1/青禾送货回单-v1-虚构样例.pdf)。第 1 页是随货清单，第 2 页是收货记录。分别使用[时间线读题卡](J1/时间线-读题卡.md)和[证据索引读题卡](J1/证据索引-读题卡.md)，检查发出与签收时间、数量和技术验收能否分别认定。应用内置的青禾案使用同一份两页样例。

## 试做批量交办

按[试读说明](batch/先读我.md)，先核对[首批清册](batch/01-盘点/)与实收目录，再查看[补件](batch/02-补件/)。每份缴费材料的首页只列通知信息，付款明细在第二页。另见[模拟办理服务](mcp/README.md)。

## 核对或重制样例

在本目录运行 `shasum -a 256 -c SHA256SUMS`，可核对两组材料共 15 个文件。日常构建直接使用仓库中的 PDF，无需安装字体或运行生成脚本。

如需修改样例，请使用 [render_samples.py](render_samples.py) 和 [Noto Sans SC 固定版本](https://github.com/google/fonts/tree/a85815a42757630ce188fdad368c2dfc444d4773/ofl/notosanssc)。脚本读取本机字体文件并核对 SHA-256。仅在 PDF 中嵌入排版所需的子集，[字体许可](../licenses/NotoSansSC-OFL.txt)随仓库提供。以下命令需要 Python 3.11 以上、fonttools 4.62.1 和 reportlab 4.4.10。输出目录须为新目录。

```sh
python3 render_samples.py 'NotoSansSC[wght].ttf' rebuilt-samples
```

不同工具版本可能产生不同字节。替换样例时同时核对每一页、读题卡的原件摘要和 `SHA256SUMS`。
