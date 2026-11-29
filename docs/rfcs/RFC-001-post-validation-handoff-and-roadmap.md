# RFC-001 · 真机验收后的开发交接与 Wave 4 路线图

## 1. RFC 元信息与远程接手上下文

| 项目 | 内容 |
| --- | --- |
| 决策状态 | **Proposed**。提请 Manager 确认 Wave 4 的范围、优先级和放行条件，由远程 Developer 分单交付。 |
| 验收基线 | `main` @ `ac316d7` / v0.1.1，独立验收日期 2026-11-29。本文行号均相对于该提交。 |
| 环境 | Windows / Node.js >=24.9 / DSH Web 0.2.2-rc.5 / Chrome 158（扩展另测 Edge）/ 基线提交 ac316d7 (v0.1.1) |
| 关联附录 | [Appendix A · 心智模型与无障碍][app-a] · [Appendix B · 十模块竞品路线图][app-b]。第 6 节内联决策依据与量化目标。 |
| 交付边界 | 本提案记录既有观察和拟议改动。评审 CSV 服务于综述，资料库题录服务于交换文献清单，两种下载必须各自验收。 |

**架构速览。** DSH 挂载严格 TypeScript 编写的零框架、本地优先插件。阅读器收集用户意图，经共享 RPC 将文献、页、选区和表格操作交给服务端。模型和学术服务可降级，已有本地材料仍可核查。

| 目录 | 接手时先看什么 |
| --- | --- |
| `src/reader/` | 阅读器、资料库、笔记与 `research/` 六个工作台视图；核对可见范围、请求参数、焦点和回源。 |
| `src/server/` | 文献导入、持久化、模型调用与学术数据源。SQLite 保存研究记录；页文本和 FTS5 支持跨页检索。宿主工具只读，索引由阅读器服务建立。[存储](../../src/server/reader-store.ts) · [宿主工具](../../src/server/host-tools.ts) |
| `src/shared/` | 前后端共用的 RPC 类型、筛选语义和引文序列化。修改范围从共用契约入手。[RPC](../../src/shared/types.ts) · [评审类型](../../src/shared/review-types.ts) |
| `src/extension/`、`extension/` | Chrome / Edge 的采集、选区操作和扩展静态资源。 |
| `public/`、`dist/` | 前者提供阅读器入口、CSS、字体等资产；后者是随 Git 提交的宿主、客户端及扩展构建产物。GitHub 安装消费仓库内的产物；相同源码与资产重建后须逐字节一致。 |

**新机器启动。** 确认 DSH Web CLI、Node 与浏览器已安装。在独立 PowerShell 窗口克隆并检出验收基线，以下命令从仓库根目录构建并启动临时宿主。`--port 0` 让系统分配空闲端口。只在本次子进程使用新的配置和资料库，使用新的浏览器配置打开宿主给出的入口。

```powershell
git clone https://github.com/jiawoget/dsh-paper-reader.git
Set-Location dsh-paper-reader
git switch --detach ac316d7
npm ci
npm run typecheck
npm run build
git diff --exit-code -- dist/
$trialRoot = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$env:DSH_HOME = Join-Path $trialRoot 'dsh'
$env:PAPER_READER_HOME = Join-Path $trialRoot 'reader'
dsh web --patch ./paper-reader.patch.yml --host localhost --port 0 --no-open
```

从侧栏点 **Paper Reader → Original → Bilingual**，预期同一篇 `PagedAttention.pdf` 停在 6/16，双语视图出现简中图 6。结束只在该窗口停止自己启动的宿主。随后从同步的 `main` 开工作分支，运行第 7 节验证命令。E2E 的 DSH 与浏览器探测失败时可在测试进程设置 `DSH_ENTRY` 与 `CHROME_PATH`；两者的实际值只留在运行环境。[仓库规范](../../AGENTS.md) · [安装与开发](../../README.md) · [交付说明](../../交付说明.md) · [命令定义](../../package.json)

## 2. 从既有开发计划到 Wave 4

| 阶段 | 已交付的能力与本轮继承点 |
| --- | --- |
| 早期三份计划 | 11 月 20 日先定义 PDF 原文与译文、浮动选区卡、库去重、笔记回源和浏览器采集；同日扩展为可调阅读桌、光标插入、引文解析和全文对话；11 月 21 日把标注与 Markdown 分开持久化，保留页锚、撤销和切换布局时的草稿。[阅读器](../superpowers/plans/2026-11-20-paper-reader.md) · [阅读桌](../superpowers/plans/2026-11-20-reading-desk.md) · [标注](../superpowers/plans/2026-11-21-paper-annotations.md) |
| Wave 0–3 收口，#29–#31 | 在跨页查找、导入、阅读包、问图等工作上补齐资料库整理、跨库搜索、快捷键与扩展一致性，收口 E2E 并修正紧凑桌面标题宽度。#32 固化并行 E2E 与 UX smoke。 |
| Research Workspace，PR-1..PR-7，#33–#48 | PR-1 上线 FTS5、摘要补档、题录交换及工作台壳；PR-2 接学术图与引文图谱；PR-3 交付趋势和库内对话；PR-4 上线筛选、提取与证据检查器；PR-5 深搜和订阅；PR-6 引用立场与本地反引；PR-7 开放只读宿主工具。 |
| Design System & Polish，PR-A..PR-D，#49–#54 | PR-A 统一 Geist、REicon 与意图触发操作；PR-B 校正图谱边和引用计数；其间处理代理与开放全文回退；PR-C 加入可交互趋势图；PR-D 通用化提取列并增加模型选择。 |
| 500+ 规模与多格式，#55–#68 | 遮挡、缓存与分包 → 渐进翻译与长 HTML 分段 → Markdown、HTML、PPTX、DOCX → 关联资源 → 大库图谱、独立引用工作台、预筛与分页、批量 RPC → 长文翻译边界与跨视图 TagPicker。#68 对应 `ac316d7`。 |

**Wave 4（Post-Validation Stabilization & Research-Grade Trust）提案。** 工作台已能把一篇论文从发现送到综述矩阵。现场却能在只纳入一篇时提取两篇，也能把原文九位作者导成一条简写。这样的错误会随导出进入下游研究。先守住名单、署名、人工工作、证据与统计口径，再以可复算的产物决定哪些竞品能力进入扩展阶段。

## 3. 基线验收全景

| 使用场景 | 在 v0.1.1 可以依赖什么 | 交付前的核对 |
| --- | --- | --- |
| 个人精读 | **可用**。双语对照、跨页查找、问图、笔记回源与续读均有现场操作。 | 引用模型答案时核原图、单位与全文断言；离线术语见 A12。 |
| 系统综述 | **须人工核对**。可筛选、试提取、查看引句及保存人工值。 | 按题名和 ID 核对实际进入 Pilot、全量、评审 CSV 的文献；复核每个关键值的实验条件。 |
| 投稿与对外交付 | **须人工核对**。BibTeX、RIS、CSV、阅读包均可生成。 | 回原文逐名核作者，解析下载文件核对交付集合。 |
| 科研工作台 | **可用于探索**。在线图谱曾返回 40 节点、193 条边；趋势可按格下钻，库对话可回到全文页或摘要。 | 下结论前核范围、分母、分类覆盖、来源降级、年份及可搜索页数。 |

原 **61** 个场景按主目标互斥归类：**15 核实、26 部分现场、11 仅受控回归、9 观察到偏差**。随后压测和全站补测单列。A01–A12 原级别为 2 项 P1、7 项 P2、3 项 P3。另有六条旅程的 45 项心智断层（M01–M45，12 高、29 中、4 低）及 [34 项源码 UX 发现（W01–W34）](./RFC-001-appendix-ux-mental-model-and-a11y.md#web-design-guidelines-源码清单)；与 A 项存在交集。

### 长 PDF 与图集

三次分别在三座独立库中执行，后两次交换导入顺序。起点为向资料库交付真实文件（文件 drop 或确认选取）；终点要求新页码、非零画布、可选择页脚均已出现，再等两帧。每列按同一轮次顺序给数。

| 实测 | Sampling Methods · 拖放 | Spectral Atlas · Open file |
| --- | --- | --- |
| 样本与成功率 | 120 页，115,684 字节，14 个书签，3/3 | 12 页，58,916,473 字节（58.92 MB / 56.19 MiB），4 个书签，12 张 2304 × 1872 灰度图，3/3 |
| 文件交付 → HTTP 200 响应读完 | 223 / 164 / 191 ms | 409 / 413 / 415 ms |
| 文件交付 → 首屏可读 | **406 / 349 / 374 ms**（349–406 ms） | **1,153 / 938 / 808 ms**（808–1,153 ms） |
| 主测响应后绘制；Next 至第 2 页 | 183 ms；141 ms | 744 ms；227 ms |
| 目录定位首 / 中 / 末 | 1 / 60 / 120 页，152 / 153 / 152 ms | 1 / 6 / 12 页，153 / 226 / 206 ms |
| 首页 Ctrl+F 输入 → 唯一命中；点开 → 可读 | `EndfolioQuartz`，223 ms；153 ms 至 120/120 | `TerminalOpaline`，203 ms；169 ms 至 12/12 |
| 先开另一篇再从库重开 | 256 ms，恢复 120/120 | 449 ms，恢复 12/12 |
| 主测首屏 JS 堆 / 最大帧间隔 | 15.5 MB / 31 ms | 76.0 MB / 31 ms，下一页采到约 16.7 MB |
| 安装包离线英中末页 / 推理中打开外观菜单 | 2.58 s / 26 ms | 2.96 s / 62 ms |

复测可自制等规格 PDF。每页写可选正文与 `Folio i / N`，主题按 Spatial sampling、Boundary conditions、Residual structure、Replication 循环；在第 1、中、末页和每十页后的第 1 页设书签并去重。末页才放表中唯一词。图集每页嵌一张独立灰度图，使用每页固定种子 `1900+i` 的带噪波场，保持约 59 MB，避免重复图像压缩成小文件；末页英文见 A12。记实际字节数、导入方式及三次原始读数。同机用相同输入分别运行基线和候选版，异机耗时仅作参照。现场两次图集重测在画布完成时地址栏仍指向前篇；单文件上传未观察到字节进度。JS 堆采样不能推算进程峰值。

<details>
<summary>在另一台机器生成两份等规格 PDF</summary>

在空的临时目录中，使用独立 Python 环境安装 `python -m pip install numpy pillow reportlab`，将下列代码保存为 `make_samples.py` 并运行 `python make_samples.py`。脚本只在当前目录生成两份同名 PDF，供三轮压测及 A11、A12 复用。库版本和 PDF 元数据可能影响最终字节数，记录实际大小。

```python
from textwrap import wrap
import numpy as np
from PIL import Image
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

topics = [
 ('Spatial sampling', 'Finite sampling limits the spatial frequencies that a measurement can distinguish. A periodic signal above the sampling limit can appear as a slower oscillation. Recording the sample spacing lets a reader interpret apparent structure in a reconstructed field.'),
 ('Boundary conditions', 'A periodic boundary joins opposite edges of the domain. An absorbing boundary instead reduces reflected energy. The choice changes the interpretation of features near the edge, so any comparison should state the boundary convention.'),
 ('Residual structure', 'A residual field describes the difference between an observation and its fitted value. Spatial correlation between residuals can reveal structure that a single mean error conceals. A map and a summary statistic therefore answer different questions.'),
 ('Replication', 'Independent realizations separate repeatable structure from the fluctuations of one trial. A fixed pseudorandom seed makes a simulation reproducible. Replication with distinct seeds tests how strongly a conclusion depends on a particular realization.')]

samples = [("Sampling Methods", 120, "EndfolioQuartz"),
           ("Spectral Atlas", 12, "TerminalOpaline")]
for title, pages, marker in samples:
    pdf = Canvas(title + ".pdf", pagesize=(612, 792), pageCompression=1)
    pdf.setTitle(title)
    for i in range(1, pages + 1):
        topic, paragraph = topics[(i - 1) % 4]
        pdf.bookmarkPage(str(i))
        if i in (1, pages // 2, pages) or (i - 1) % 10 == 0:
            pdf.addOutlineEntry(f"Folio {i} - {topic}", str(i))
        pdf.setFillColorRGB(.12, .27, .35)
        pdf.setFont("Helvetica-Bold", 12)
        pdf.drawString(48, 737, title.upper())
        pdf.setFont("Times-Bold", 26)
        pdf.drawString(48, 675, topic)
        text = pdf.beginText(48, 637)
        text.setFont("Times-Roman", 13)
        text.setLeading(19)
        detail = (f"In realization {i}, the normalized coordinate grid covers one unit in each direction. "
                  "The horizontal and vertical coordinates are measured from the lower left corner. "
                  "Read the spatial pattern alongside the sampling interval before comparing trials.")
        for line in wrap(paragraph, 80) + [""] + wrap(detail, 80):
            text.textLine(line)
        pdf.drawText(text)
        if pages == 12:
            y, x = np.ogrid[:1872, :2304]
            rng = np.random.default_rng(1900 + i)
            wave = 95 + 62 * np.sin(x * (i + 2) / 950 + y / 210) * np.cos(y / 400)
            pixels = np.clip(wave + rng.integers(0, 89, size=(1872, 2304)), 0, 255).astype(np.uint8)
            pdf.drawImage(ImageReader(Image.fromarray(pixels)), 64, 137, 484, 326)
            pdf.setFont("Helvetica", 10)
            pdf.drawString(64, 118, f"Figure {i}. Simulated wave intensity on a 2304 x 1872 grid. Light tones indicate larger values.")
        if i == pages:
            pdf.setFont("Helvetica-Bold", 14)
            pdf.drawString(48, 77, marker)
        pdf.setFont("Helvetica", 10)
        pdf.drawRightString(560, 44, f"Folio {i} / {pages}")
        pdf.showPage()
    pdf.save()
```

</details>

### 全站、持久化与安装

主 Chrome **224 步、318 个浏览器请求、0 崩溃、0 未捕获异常、7 条 Console error、0 warning**。六个工作台导航覆盖七个界面：Deep Search、Citation Map、Citations、Review Table 的筛选与提取、Field Trends、Library Chat。站内还走过原文、双语、截图问答、笔记、资料库、连接设置与真实下载。另一次独立走查 15 组动作后各读页面树、Console、Network，61 条命令退出 0；快照中无 4xx/5xx，个别请求仍 pending。错误、取消与驱动重试分账见第 5 节。

保持一条已通过的数据连续性回归：导入题录 `Quartz Replication Ledger`，写笔记、加 `qa-grid`、人工纳入，保存 Method `Fixed grid QA-417; manual extraction.`。附上一页含 `The library has 447 books. The blue box is on the table.` 的 PDF，刷新后 `abstract → pdf`，页索引可查 `447`，同一 `docId` 的笔记、标签、筛选值、提取值、人工标志和原更新时间均保留。

两套空白配置分别经 GUI、CLI 成功安装 v0.1.1，并打开示例 6/16；GUI 卸载并重启后侧栏与已装列表均为 0。未继承出站代理时 GUI 与 CLI 均失败，选镜像清空输入；恢复条件与分支复测见第 5 节。

## 4. 核心工单 H01–H11

**Day-1 Top 5：H01 只提取明确纳入的文献；H02 恢复正式署名；H03 保留未提交的人工覆写；H04 让每条主张回到证据；H05 让评审读到已有摘要。** P0 表示对应研究成果发布前必须关闭，P1 表示人工工作、判断或证据覆盖有实质风险。A 为原缺陷，M 为心智审计，按 H 关闭一次。每项的“现场”“源码”“对照”说明证据强度；模型与上游数据会变化，应另用固定输入验证约束。

**共用五篇库。** 新配置自带 PagedAttention。以下内容保存为 UTF-8 `.bib`，在资料库点题录导入。得到 Alpha、Beta、Gamma、Delta 加样例共五篇；重导后应仍为五篇。原走查分 BibTeX、RIS、CSV 三次导入相同四个题名。断网、删除、失败注入只作用于测试库和本次请求。记录跨界面观察用的 `docId` 与题名对应表时，保留测试数据即可。

```bibtex
@article{alpha, title={River Memory Alpha}, author={Chen, Ada}, year={2023}, journal={Test Journal}, abstract={A synthetic reference about river memory.}}
@article{beta, title={River Memory Beta}, author={Chen, Ada}, year={2021}}
@article{gamma, title={River Memory Gamma}, author={Wong, Eli}, year={2024}, abstract={Synthetic gamma abstract.}}
@article{delta, title={River Memory Delta}, author={Test Author}, year={2022}, abstract={Synthetic delta abstract.}}
```

### H01 · P0 · 筛选、提取与评审 CSV（A01 原 P1，M24）

1. **复现。** 五篇库打开 Research → Review Table → 第 1 步，增加 `Research on river memory` 条件，只将 Alpha 判 Yes、Beta 判 No，另外三篇保留原状。到第 2 步选“已纳入”。另起三篇库，保留示例，导入 `2205.14135` 的 FlashAttention，再从 Deep Search 导入 vAttention 的摘要（也可按同题名导入题录）。将示例判 Yes、vAttention 判 No，FlashAttention 留待定。点“已纳入”→ `Pilot` → 全量 → 导出评审 CSV，检查下发 `docIds`、处理行和下载题名。
2. **预期与现场。** 两库均只应处理一篇。五篇初始五行待定却显示纳入 5，改判后显示 4；三篇改判后显示 2，Pilot 提示处理 2 篇并实际写入 FlashAttention。独立二篇库中，一纳入一待定的 CSV 亦有两行，待定行 Screening 为空。原三篇库未实测全量，应单验。
3. **入口与约束。** `src/shared/review-types.ts:100` 的 `included` 将非 No 纳入，`src/reader/research/review-table-view.ts:116` 从 `filteredIds` 派发；服务端见 `src/server/review-table.ts:240`、`src/server/review-table.ts:332`。区分未评、显式 maybe、yes、no；预览、Pilot、全量、CSV 复用同一授权 ID 集合。保留显式选择“全部未排除”的用途；空集不得回落全库。
4. **DoD。** 三篇和五篇各自在预览、请求、写入、下载四处仅见那一篇；将待定改 Yes 后四处恰两篇。旧 maybe 重开仍待定，零纳入时四处为零。锁定人工格后重跑，值与人工标志保持。

### H02 · P0 · 样例元数据、题录与阅读包（A02 原 P1，M17）

1. **复现。** 打开样例第 1 页抄录署名；从引文入口分别导出 BibTeX、RIS，再导出该篇的 Reading Pack。检查 `author`、全部 `AU` 和阅读包署名。把两种题录各导入单独的新测试库，按同一题名读取元数据；遇到内置条目去重时，另用两个空的独立题录解析器核下载本身，并检查合并结果。
2. **预期与现场。** 依次应为 **Woosuk Kwon、Zhuohan Li、Siyuan Zhuang、Ying Sheng、Lianmin Zheng、Cody Hao Yu、Joseph E. Gonzalez、Hao Zhang、Ion Stoica**。现场 BibTeX 为 `Kwon and others`，RIS 只有 `AU  - Kwon et al.`，阅读包也沿用简写。
3. **入口与约束。** `src/server/library.ts:22`、`src/shared/citation-export.ts:157`、`src/shared/citation-export.ts:240`。结构化有序署名供所有导出共同读取，窄屏显示可缩写。只为身份已确认的样例补全；其他仅有简写的旧条目标“署名待补”，保留用户编辑。
4. **DoD。** 三份下载逐名 9/9、顺序一致，BibTeX 与 RIS 各自回读 9/9。用仅有 `et al.` 的另一篇旧题录观察缺项提示，不能凭空补作者。

### H03 · P1 · 人工提取草稿（M25，无独立 A 号）

1. **复现。** 在五篇库的 Review Table 打开 Alpha 的 `Method` 格 A，人工覆写输入两行 `group A`、`12 ms`，不保存；点相邻格 B，输入 `group B`、`8 mg` 两行，再切回 A，关闭重开检查器。预期两稿逐字保留；现场返回 A 时输入已空，已保存格未见丢失。
2. **入口与约束。** `src/reader/research/review-table-inspector.ts:139`，保存经 `src/reader/research/review-table-view.ts:109`。以 `(tableId, docId, colId)` 识别草稿，显示“未提交”；仅在该稿保存成功或明确放弃时清除。迟到的 A 保存响应不能覆盖 B 或 A 的更新稿。
3. **DoD。** A/B 往返及关开侧栏，2/2 原样含换行和单位；让 `review.setCell` 一次失败，A 可原地重试，成功只清 A，B 原样。换表同名列不串稿。

### H04 · P0 · 问图、全文回答与提取校核（A03 原 P2，M06、M28）

1. **复现。** 在可用模型的独立配置从示例 6/16 发起空历史 Paper chat，问“请从原论文核对图 13(a)：在该图中 vLLM 和 Orca (Oracle) 的吞吐量各是多少？给出单位、图所在 PDF 页码，以及支撑答案的图注。若图上比较的不是这两项，请按原图纠正。”点来源页，另起独立讨论框选第 10 页图 13(a)，问最高柱与单位，保存回答至笔记，再查第 1 页图 1。矩阵对照取图 13 的真实图注，故意给数值配 `token/s`，打开 Evidence Inspector。
2. **预期与现场。** 图 13(a) 为 OPT-13B、ShareGPT、2 reqs/s 下的平均同时批处理请求数；vLLM **30.42 个请求**，Orca (Oracle) **13.62 个请求**。现场回答纠正了问题并从 6/16 跳至 10/16，却附称“全文没有 token/s 吞吐图”，第 1 页图 1 即反例。截图答文可保存；原现场问图已有历史，单凭输出无法确定读数来自裁片还是历史。矩阵 `Verified` 仅核引句可定位。
3. **入口与约束。** `src/reader/paper-chat.ts:354`、`src/reader/selection-chat.ts:454` 组装问答材料；`src/shared/review-types.ts:81` 的 `verifyQuote` 没有待核的值或单位参数，`src/reader/research/review-table-inspector.ts:43` 展示状态。逐主张保留文献、页段或裁片与适用条件，保存后沿用；全文否定须有覆盖依据。区分“引句已定位”与“人工已核数值和条件”，旧 `verified` 只映射到前者。
4. **DoD。** 空历史下，两数、对象、单位、图号全部正确，回答及笔记无错误全文断言；从笔记回到图 13(a)。真引句配错单位时仅“已定位”，更正后人工确认才“已核”；改值或引句后重新待核，导出能辨别两种状态。

### H05 · P1 · 评审概览摘要（A05 原 P2，M26）

1. **复现。** 在共用五篇库给 Alpha 加 `river` 标签；Review Table 按该标签筛选，点题名读右栏，再从库打开同篇精读并导出 BibTeX。预期三处同文；实测概览一边标“仅摘要”一边称“暂无摘要信息”，精读与下载均含 `A synthetic reference about river memory.`。
2. **入口与约束。** `src/reader/research/review-table-inspector.ts:157` 读取传入的 `doc.abstract`。沿 `docId` 比较存储、列表摘要投影及详情响应，定位最先缺字段的一层；复用精读的权威字段。分别呈现加载中、读取失败可重试、确无摘要。
3. **DoD。** Alpha、无摘要 Beta、Alpha 同类题录补一页 PDF 后，在矩阵、概览、精读、题录四处一致。让详情请求延迟一次、失败一次，均不提前报缺；重试可回读原句，既有筛选决定不变。

### H06 · P1 · 文献删除、恢复与评审设计（M12、M34，无独立 A 号）

1. **复现。** 在隔离库导入自建 PDF，建一条标注、一份笔记、一轮讨论，给两篇论文各填同列一格并记录列 ID、两项条件判定。点文献行删除并检查确认提示，只对该测试文献确认；核各对象与恢复入口。另在表内移除使用中的列／条件，让一次新增条件的 `review.saveTable` 请求失败。
2. **预期与基线。** 操作前能区分移出集合和删除本机数据，看到受影响项并能恢复。源码表明删除事务级联标注、笔记、对话和研究记录；删列／条件立即保存，新条件在请求前已清输入。历史格是否被物理删除未经实证。
3. **入口与约束。** `src/server/reader-store.ts:481`、`src/reader/library-triage.ts:247`、`src/reader/research/review-table-view.ts:167`、`src/reader/research/review-table-view.ts:172`、`src/reader/research/review-table-view.ts:244`。预览按实际对象计数，恢复使用原 ID，覆盖文档文件与 SQLite 关联项；失败可重试且不会二次级联。
4. **DoD。** 移出集合只改变成员关系；本机删除预告数与实际相符，恢复后文档可开、标注回原段、笔记讨论与格值逐项相同；撤销删列／条件恢复原 ID、顺序和值。新增失败保留全部输入，重试只新增一条。

### H07 · P1 · 深搜硬条件（A04 原 P2，M27）

1. **复现。** Deep Search 输入 `How do memory benchmarks measure KV cache utilization?`，点 Clarify，选基准研究、近五年、同行评议原始研究，执行两轮。逐篇看前十条题名、类型和相关性。现场评估 40、返回 25，第 1 条 *A Survey on Large Language Model Acceleration based on KV Cache Management*，第 3 条 *EGOSTREAM* 为第一人称视觉记忆基准。
2. **预期与约束。** 硬条件必须在排序前决定候选去向；综述排除，证据不足列待核，偏好只影响排序。`src/server/deep-search.ts:119`、`src/server/deep-search.ts:137` 涉及评分、回退与排序。逐项保存条件、证据与理由；外源不可用时保持原题和筛选口径。
3. **DoD。** 固定三条同主题记录，明确综述、已证实同行评议原始研究、类型未知各一。分别按硬条件、偏好运行，再关闭模型重跑；硬条件三者分别排除／符合／待核。实时前十条逐篇登记去向，明确违反硬条件而列为符合的数量为 0。

### H08 · P0 · 跨篇对话的范围与历史（M37，无独立 A 号）

1. **复现对照。** 自建全文 A 写 `The calibrated count is 7319.`，B 仅摘要、C 全文均不含该数字。Library Chat 只选 A+B，问校准计数，确认首轮含 7319；改选 B+C，追问“当前材料能证实刚才的数值吗？”检查发送的 `docIds`、模型上下文的历史、回答与来源，再保存。提问中不要自己复述数字。
2. **预期与基线。** 新范围应只使用 B、C，材料不足时应说明。两篇现场样本成功区分全文与摘要，缺排除项对照；源码在 `src/reader/research/library-chat-view.ts:184` 独立于当前范围携带最近五轮，`src/server/library-chat.ts:282` 合并入模型上下文，存在越界通道。尚无已证实的串答。
3. **约束与 DoD。** 实际纳入的 ID、全文／摘要层级和答文一起保存。改变集合隔离历史，允许回到原分支。在 B+C 的请求材料、回答事实和引用中来自 A 的项均为 0；B 无虚构页码，回旧分支仍能打开 A 的原句。按第 6 节扩大到十问。

### H09 · P0 时间窗 / P1 年度缺测 · Field Trends 与宿主（M38、M43，无独立 A 号）

1. **复现。** 在宿主指定“仅统计 2022–2024 年 PagedAttention 相关研究趋势”，并列记录 `paper_reader_field_trends` 入参、实际返回年份、最终答文。另在现有趋势测试里固定 `nowYear=2025`、三年窗、Europe PMC，按 `PUB_YEAR` 对同一主题返回 2023 `hitCount=0`、2024 超时、2025 `hitCount=7`，查看表、图、下钻和增长排序。
2. **预期与基线。** 指定窗只讨论 2022–2024。现场答文涉及 2025、2026，工具与转述各贡献多少待定位。`src/server/host-tools.ts:219` 接受滚动 `windowYears`；`src/server/field-trends.ts:138` 在部分年份失败时填 0，增长可使用该值。这一分支由源码确认。
3. **约束与 DoD。** 保存请求窗、实际窗、来源、逐年状态与 YTD；把真正的 0、缺测、正数分开，含缺测的同比不可计算。三处视图依次显示 0／未取得／7，补回 2024 后只重算相关格和相邻同比。固定窗测试逐年核请求、返回及最终答复，越窗年份为 0；服务无法覆盖时显示缺口。

### H10 · P1 · 引用立场的分母（M39，无独立 A 号）

1. **复现。** 在无分类模型但可访问学术来源的配置中，打开样例的 Citations，按 DOI `10.1145/3600006.3613165` 看 Cited by，展开语境，对照数据响应与 `paper_reader_citation_stance`。现场 Semantic Scholar 返回 **19 篇施引论文、25 条记录、25 条未分类**；页面既提示分类不可用，又显示支持等为 0。实时源会更新，在同域测试中固定 19 篇、25 条重放。
2. **预期与约束。** 先说明已取记录、可读语境、已分类分母、来源及缓存／本地范围。`src/reader/research/citations-view.ts:86`、`src/server/citation-stance.ts:325` 分别涉及显示和宿主读缓存。分类覆盖为零显示待判。
3. **DoD。** 先全未判（已分类 0/25），再人工判一条支持（已判 1 条中支持 1，余 24 待判），最后设全部已判且 0 支持（0/25 支持）。界面、只读工具与答文均能区分三种情形；逐条能打开语境或读到缺失原因。

### H11 · P0 · 宿主全文索引与有效零命中（A07 原 P2，M40）

1. **复现。** 全新库仅含示例，在主动索引或 Library Chat 前，先在 DSH 问“用 Paper Reader 在原文找 `block table`，返回可打开的页码”，核 `paper_reader_search` 的 `pageHits` 和最终回答；再从阅读器打开论文并触发全文索引（如 Library Chat 取材），确认 16 页就绪后重复同问。另查 `ZzAbsentQuartz`。
2. **预期与现场。** 首查应给真命中或准备状态。现场首查无页码，后来同词返回 6、9、12 页。两查之间有多项操作，唯一建索引触发点未隔离。`src/server/host-tools.ts:161` 在表缺失时给空命中，`src/server/host-tools.ts:167` 仍报告范围内文献数。
3. **约束与 DoD。** 返回可查文献数、已索引页数、缺索引 ID，区别准备中、失败、完整查询零命中；补建归阅读器，宿主工具保持只读。冷启与受控建索引失败均说明覆盖；就绪时能从命中打开第 6 页并核 9、12 页；就绪后不存在词才呈有效零。工具结果与最终转述逐项一致。

## 5. A03–A12、全站诊断与安装交接

### 保留原级别的缺陷索引

| 编号 | 复现输入与基线输出 | 修复后的核验 |
| --- | --- | --- |
| A03 · P2 | 空历史复问题见 H04；图 13(a) 两数正确，附带的全文否定被图 1 推翻。 | 局部读数与全文主张分别验，保存的笔记可逐条回源。 |
| A04 · P2 | H07 的同行评议原始研究限定下，第一篇仍为综述。 | 显式硬条件、偏好和未知三种去向，复核前十条。 |
| A05 · P2 | H05 的 Alpha 评审侧栏报缺摘要，精读和 BibTeX 均有原句。 | 四处同值，读取失败可重试。 |
| A06 · P2 | 在五篇库搜 `Delta`，改名 `River Memory Delta Revised`，确认库行已改，保持查询再删除。库数 5→4，跨库组仍有旧题名或已删行，重输才更新。 | 按 `docId` 同步各组并拒收迟到响应；保持查询，改名后旧标题 0，删除后该 ID 命中 0。 |
| A07 · P2 | H11 的新库第一次查 `block table` 无页码；建好索引后命中 6、9、12。 | 核对冷启、就绪和真零三次工具返回及答文。 |
| A08 · P3 | 输入 arXiv 编号 `2205.14135`，保留默认进入 HTML，可显式选 PDF。补测输入 `https://arxiv.org/abs/1706.03762` 得 HTML Overview（0.77 s），`https://arxiv.org/pdf/2205.14135` 得 PDF 1/34（2.57 s），DOI `10.1371/journal.pone.0000308` 得 PDF 1/5（3.51 s），均为 HTTP 200。README 的编号说明给出直接取 PDF 的预期。 | 编号、abs、显式 PDF、DOI 四条逐一比对输入提示、偏好、回退原因、最终实际载体与打开内容；将同样口径写入 README。 |
| A09 · P3 | 给一篇笔记写仅在笔记出现的 `RiverMemoOnly`，搜该词；可打开的笔记命中上方先报 `No matching documents`。 | 汇总各组后播报，有命中的组在前。只中标题、只中笔记、全空、异步乱序四种情况逐一核数量与读屏文本。 |
| A10 · P3 | 空配置打开样例，找自己的 PDF 需识别无文字库图标或使用 `L`；首次 Review Table 直达第 2 步；安装选镜像清掉地址。 | 首屏给“打开我的 PDF”，标记示例；新表先筛选，续用表恢复进度，显式重提取可直达；镜像保留输入或给出可转换标识。三个入口分别从干净状态复测。 |
| **A11 · P2** | 七篇库含示例、Quartz Replication Ledger、A08 三篇及两份压测 PDF。先导出全库，再只勾 `Sampling Methods` 与 `Spectral Atlas`，分别点 BibTeX、RIS、CSV。六份下载均含七篇，每种格式两份文件逐字节相同，提示也为七篇。 | `src/reader/library-dialog.ts:134` 只传 `format`，`src/server/services.ts:111` 已接受 `docIds`。显示“导出所选 2 篇／全库 7 篇”；解析三对下载，分别恰含两篇／七篇、提示相符，清空选择仍可导全库。这是库级题录接口；H01 单验评审数据。 |
| **A12 · P2** | 预装英中权重，断开外网，空译文缓存，导入两份 PDF，在末页选 Bilingual、简中、整页。标题 `Replication` 下的 `A fixed pseudorandom seed makes a simulation reproducible.` 在 `p120-b3`、`p12-b3` 两次均返回 200，译为“固定假冒种子可以模拟复制”，标题为“复制复制”。 | 两页均正确表达“固定伪随机种子使模拟可复现”，小标题无叠词；重开缓存与新译文一致。按术语和因果判读，保留无关原文；本对照只覆盖该术语与标题。 |

### Console 与 HTTP 逐项归因

七次 Console error 与以下七次失败响应对应，各计一次。建议按触发条件记录可见回执和恢复结果。

| 次数 | 复测动作与实际响应 | 负责人和回归 |
| --- | --- | --- |
| 4 × 503 | 桌面 Zotero 未连接，进入资料库 Zotero 页，随后从设置返回库；两次各触发一次 browse 和一次 collections。响应 `Open Zotero on this computer, then test the connection again.` | 集成负责人各测断连和连通两轮，断连可重试且已存副本可开，连通后实际列表可读。 |
| 2 × 503 | 源码运行副本中两份新 PDF 各请求一次 `translation.page`，响应 `The local translation model could not load. Verify the installed weights and CPU runtime.`；界面保留原文和 Retry translation。长文等待 45 s 后驱动超时，仍可切原文。已安装包与预装权重在隔离断网对照中 2/2 返回 200。 | 运行时负责人分别核加载权重、CPU 运行时、失败反馈、重试后译文。服务成功和 A12 术语正确性分别记录。 |
| 1 × 404 | 离开宿主入口进入阅读器时，宿主 favicon 缺失；示例 6/16 就绪。 | 宿主 Web 负责人修资源引用，在空浏览器配置重开入口复查同一资源。 |

另有四次 `net::ERR_ABORTED`，离开宿主首页 1 次、切图谱 2 次、离开引用分析 1 次。主会话未录得网络超时。12 次驱动定位或等待失败单列（如搜索框选择器匹配两项，改按 `searchbox` 后核实了命中、空结果和清空）。OpenAlex、LLM 的降级来自产品响应，浏览器观察不到对应上游 HTTP 状态。

### Windows 安装、卸载与 README

1. **GUI 正向。** 空 DSH 配置与新浏览器配置，Preview Notice → Continue → Get started 右上角 Close → Plugins → Add plugin，输入 `github:jiawoget/dsh-paper-reader`，保留默认源，Install。若提示脚本许可，核对 `onnxruntime-node` 和 `protobufjs` 后点 **Allow these scripts and retry**。现场列表四行含两个包名及带版本的两项（`onnxruntime-node` 1.30.0、`protobufjs` 7.6.6）。点 **Enable now** 后侧栏立刻出现入口；无须填写模型凭据即可读示例原文 6/16，点 Bilingual 可见简中图 6。
2. **CLI 正向。** 另开独立空配置，使用下列命令，装包验证启动时不要再叠加源码 patch。现场两个 postinstall 均完成，退出码 0，包 `dsh-paper-reader` 版本 0.1.1，解析提交 `ac316d7`。公开仓库地址会随上游变更，复跑须记录实际版本与提交。离线译自有 PDF 时，可先在该配置运行 `dsh plugin --profile web exec paper-reader-install-model` 准备权重，再断网测 A12。
3. **卸载。** 用 GUI 安装的配置执行 Plugins → Installed plugins 中的 dsh-paper-reader → Uninstall → 确认 Uninstall。重新打开管理页、再停止并重启该临时宿主，用新浏览器会话复查；两次侧栏入口数和已装条目数均为 0。磁盘阅读数据是否保留尚未验收。
4. **网络与镜像。** GUI 显示 `Cannot access GitHub`；CLI 首轮退出 1，含 `ENOTFOUND`、`ERR_PNPM_GIT_RESOLVE_FAILED`、`Could not resolve host: github.com`。仅令启动 DSH 的进程继承现有 `HTTP_PROXY`、`HTTPS_PROXY`，设置 `NODE_USE_ENV_PROXY=1`，用 `NO_PROXY` 绕过回环。另一次失败为 `missing config key GIT_CONFIG_KEY_0`，清除该进程中不相关的 Git 配置注入后复跑。镜像分支点 **Use mainland China mirror** 后出现空的 package-name 表单，Install 置灰；重贴 GitHub 地址仍走 Git，再报失败。
5. **责任边界。** 插件 README 写清跳过登录读样例、脚本许可、启用、首次导入自己的文件、HTML/PDF 偏好，以及按报错区分 DNS、代理与 Git 环境。宿主安装方承接镜像表单的输入保留和标识转换；文档给出当前可用恢复路径。GUI 与 CLI 在独立配置各跑一次，再跑卸载重启。**插件安装验收不要求手工安装扩展 ZIP**；浏览器扩展行为在专门旅程中验证。

```powershell
dsh plugin --profile web add github:jiawoget/dsh-paper-reader --allow-build=onnxruntime-node --allow-build=protobufjs
dsh web --host localhost --port 0 --no-open
```

## 6. 交互原则与十个模块的演进方向

### 五项心智模型原则

1. **操作前看清材料与范围。** 区分示例和自有文献、全文和摘要、所选和全库、硬条件和偏好。批处理预览给题名与数量，沿用到请求、完成回执和导出；空勾选不代选前五篇。
2. **主张逐条回源。** 把论文、页段、裁片或摘要层级随答文写入笔记和导出。机器定位引句与人工核定单位分开记；跨篇变更范围时隔离历史。
3. **覆盖、时间与有效零可解释。** 标出已查论文／页数、收到和已分类的记录数、请求／实际年份。未处理、缺测、失败、查过为零各有可辨识状态和下一步动作。
4. **保住人工工作。** 草稿按表、篇、列恢复，保存失败就地重试；删除先预告影响，撤销用原 ID；改名和删除后打开的搜索同步。读者回到原任务时恢复查询、筛选、位置与焦点。
5. **让同一任务可由键盘和触屏完成。** 模态内正反 Tab 环绕，Esc 回触发器，加载和计数可播报。添加列弹窗现场第 5 次 Tab 到 BODY、第 6 次到后台折叠钮。390 × 844 资料库的 Tab 从下方来源跳回上方工作台入口；应与视觉顺序一致。实体手机、读屏和新手发现率尚待独立实测。[Appendix A · 六条旅程与无障碍复验][app-a]

### 十模块投资顺序与目标

以下数字是提议的验收目标。优先验证近期列；中长期能力须沿用已验证的来源和范围契约。[Appendix B · 逐模块竞品比较与指标][app-b]

| 模块与参照 | 近期交付与可量化判据 | 后续方向 |
| --- | --- | --- |
| 精读、翻译、离线 · 沉浸式翻译、alphaXiv | 标明引擎、语种、词表范围；3 篇 12 处图注／公式核对数值、单位、对象，3 篇缓存离线重开新增翻译请求 0。 | 课题词表版本关联译段。 |
| 标注、截图、笔记 · Zotero、LiquidText | 三道图表题各问三次，9/9 回正确图，错误全文断言 0；三条外部笔记均能定位原段。 | 跨篇图表比较笔记。 |
| 资料库与题录 · Zotero、Paperpile | 九人署名同序往返；改名／删除后旧命中 0；选二只导二。 | 稳定文献身份与字段级冲突处理。 |
| 深搜与订阅 · Undermind、Semantic Scholar | 五个预标查询各查前五篇，违反硬条件 0；同批增量重放重复推送 0。 | 将人工反馈用于课题订阅。 |
| 筛选与提取 · Elicit、Covidence | 三篇／五篇库各核一篇显式纳入，贯通 Pilot、全量、评审 CSV；人工锁定值被覆盖 0 次。 | 双人裁决与带证据的综述导出。 |
| Citation Map · ResearchRabbit、Litmaps | 两个种子各抽十条直接边，20/20 对上方向；十条 Similar 边有依据，两类入库均能重开。 | 多种子叠加本地阅读状态。 |
| 引用立场 · Scite、Semantic Scholar | 区分 19 篇、25 条、0 已判；另取 60 条双人裁决样本报逐类精确率、弃判率，无语境强判 0。 | 经人工校准的论断、反证检索。 |
| 趋势与盲区 · OpenAlex、Dimensions | 同一快照抽 12 格，外部与本地计数 12/12 可复算；标明缺测，越窗年份 0。 | 从盲区创建订阅。 |
| 跨篇对话与宿主 · NotebookLM、Anara、Scite MCP | 两选一排十问，越界引用 0；已知页、课题表、反引、年份均可从四工具返回复核。 | 复用人工核过的本地材料。 |
| 浏览器采集与生词 · Zotero Connector、Readwise Reader | Chrome、Edge 各测登录 HTML、arXiv 摘要、直链 PDF、断连重试；成功可重开，失败无假回执，静默采集保持标签页和滚动位置。 | 跨站例句与可控的课题词表。 |

## 7. Wave 4 分阶段原子 PR 计划

每行是一项可单独认领、评审和合并的结果。排除 `dist/` 与锁文件，**fix 净增 ≤ +250，feat 净增 ≤ +600**；文档和验证 PR 按 ≤ +250 规划。预计超额时先切出可独立合并、有回归断言的一项行为。一个 H 可分多次交付，全部 DoD 通过才关单。

新建源码 TS 文件 ≤350 行，测试 TS ≤500 行；既有超限文件净增不得超过 10 行。表中“拆”表示同 PR 拆出一项现有职责并删旧实现；“按需”表示先量基线，预计越线即拆；“否”表示预计无需拆，仍运行严格检查。目录简称 `reader`、`server`、`shared`、`extension` 指 `src/` 下同名目录；断言加在既有同域套件内。

**每行必跑 G，加该行列出的 E2E。** G 使用以下真实命令；例如 E01 另跑 `npm run test:e2e -- test:research-workspace`，多套件在同一命令列出，默认四路并行。跨模块、发布候选再跑完整 `npm run test:e2e`。有构建变化时先审阅、提交产物，再在同一 SHA 重建校验 parity。

```sh
npm run typecheck
npm run build
git diff --exit-code dist/
npm run check -- --diff origin/main --strict-diff
npm test
npm run check:ux-smoke
```

### Sprint 1 · 守住研究成果

| PR / 建议分支 | 工单与交付结果 | 主目录 | 前置 PR | Ratchet | G 之外必跑套件 |
| --- | --- | --- | --- | --- | --- |
| PR-E01 `fix/review-included-ids` | H01/A01，统一显式纳入清单，贯通 Pilot、全量和 CSV | shared、reader/research、server | 无 | 按需，分离列表选择逻辑 | `test:research-workspace` |
| PR-E02 `fix/ordered-citation-authors` | H02/A02，有序署名往返，旧简写报缺 | server、shared | 无 | 按需，复用 `citation-export.ts` 的署名处理 | `test:citation-export` |
| PR-E03 `fix/review-cell-drafts` | H03，人工格草稿按三元键隔离并可重试 | reader/research | 无 | 按需 | `test:research-workspace` |
| PR-E04 `fix/ground-figure-claims` | H04/A03，问答与笔记沿用同一来源，核图 1 反例 | reader、server、shared | 无 | 拆 `paper-chat.ts`／`selection-chat.ts` 共用的来源处理 | `test:paper-chat` `test:region-discussion` |
| PR-E05 `fix/review-paper-abstract` | H05/A05，按 ID 解摘要，覆盖加载、失败与空值 | reader/research、server | 无 | 否 | `test:research-workspace` |
| PR-E06 `feat/review-human-verification` | H04/M28，引句定位与人工核实分别存储并导出 | shared、server、reader/research | E01 | 按需，沿用评审存储 | `test:research-workspace` |
| PR-E07 `fix/library-selected-export` | A11，传已有 `docIds`，所选与全库分别读回 | reader、shared | 无 | 按需，沿用库工具条 | `test:citation-export` `test:collections-delete-hygiene` |
| PR-E08 `fix/chat-scope-history` | H08，隔离历史，保存来源并可回原分支 | reader/research、server | 无 | 按需 | `test:research-workspace` |
| PR-E09 `fix/host-trend-year-range` | H09/M43，请求窗及实际窗贯通工具与答文 | shared、server | 无 | 按需 | `test:research-workspace` |
| PR-E10 `fix/host-index-coverage` | H11/A07，宿主报告索引覆盖与真零，阅读器可补建 | server、reader | 无 | 按需，索引写入沿用服务端写路径 | `test:research-workspace` `test:tier3-cross-feature` |

**出口。** 交逐篇请求／落库／下载对账、九人往返、选二／全七、双格草稿和可回源的问图笔记。对排除篇、固定年份、冷索引各交一组“工具或模型输入 → 实际响应 → 用户答文”。任一 P0 仍开，对应用途继续人工核对。

### Sprint 2 · 日常操作与失败恢复

| PR / 建议分支 | 工单与交付结果 | 主目录 | 前置 PR | Ratchet | G 之外必跑套件 |
| --- | --- | --- | --- | --- | --- |
| PR-E11 `feat/recover-library-removal` | H06/M12，删除前预览关联记录，区分移出集合与可恢复删除 | server、reader | 无 | 拆 `reader-store.ts` 关联记录处理 | `test:collections-delete-hygiene` `test:annotations` |
| PR-E12 `fix/review-design-undo` | H06/M34，列／条件可撤销，新增失败保留输入 | reader/research、server | E03 | 按需，提取表设计操作 | `test:research-workspace` |
| PR-E13 `fix/deep-search-hard-filters` | H07/A04，硬条件前置，未知待核，模型降级仍可解释 | shared、server、reader/research | 无 | 按需 | `test:research-workspace` |
| PR-E14 `fix/trend-missing-years` | H09/M38，逐年缺测与真零贯通图表、同比及下钻 | shared、server、reader/research | E09 | 按需 | `test:research-workspace` |
| PR-E15 `fix/citation-coverage` | H10，语境、分母和来源统一供界面与宿主读取 | shared、server、reader/research | 无 | 按需 | `test:research-citations` |
| PR-E16 `fix/library-search-results` | A06/A09，当前查询合并各组、及时失效并播报有效计数 | reader | 无 | 按需，复用查询状态 | `test:collections-delete-hygiene` `test:shortcuts-i18n` |
| PR-E17 `fix/reader-first-import` | A08、A10/M01，示例首屏给导入入口，实际载体与 README 一致 | reader、public、根目录文档 | 无 | 按需，避免增长 `app.ts` | `test:reader-journey-edges` `test:reading-modes` |
| PR-E18 `fix/review-entry-step` | A10/M29，新表先筛选、旧表恢复，保留指定重提取 | reader/research | E01 | 否 | `test:research-workspace` |
| PR-E19 `fix/offline-replication-terms` | A12，离线英中术语与缓存重开一致 | server、shared | 无 | 按需，沿用现有翻译路径 | `test:pdf-translation` `test:target-language` |
| PR-E20 `docs/windows-plugin-recovery` | A10/M03、安装事件，写明 GUI/CLI、脚本许可、代理、镜像恢复与卸载 | 根目录文档 | 无；宿主镜像另跟踪 | 否 | `test:reader-journey-edges`，另做双配置安装 |
| PR-E21 `fix/review-dialog-focus` | M35，列弹窗键盘环绕、Esc 原位返回 | reader/research、public | E12 | 按需，复用弹窗行为 | `test:research-workspace` `test:dark-theme-a11y` |
| PR-E22 `fix/library-keyboard-order` | M19/M20，恢复检索与焦点，窄屏操作顺序与视觉一致 | reader、public | E16 | 按需 | `test:shortcuts-i18n` `test:dark-theme-a11y` |
| PR-E23 `fix/zotero-reconnect` | Console 4×503，断连后可重连或打开已存副本 | reader、server | 无 | 否 | `test:zotero-desktop` `test:web-zotero` |
| PR-E24 `fix/translation-load-recovery` | Console 2×503，模型加载失败保留原文并可诊断和重试 | server、reader | 无 | 按需 | `test:pdf-recovery` `test:pdf-translation` |

**出口。** 一次课题检索贯通送审、重开、人工提取和导出。另交恢复记录、缺测年、分类分母、旧搜索、离线术语、双配置安装及键盘／读屏／实体手机结果。favicon 404 和镜像清空地址分别由宿主 Web 与安装负责人接单；插件交复现与恢复说明，宿主修复后回填版本并复测。

### Sprint 3 · 验证工作台深度能力

| PR / 建议分支 | 关联范围与交付结果 | 主目录 | 前置 PR | Ratchet | G 之外必跑套件 |
| --- | --- | --- | --- | --- | --- |
| PR-E25 `feat/watchlist-scope-replay` | H07 后续、M32/M33，订阅保存条件与逐源成功游标，重放去重 | server、reader/research、shared | E13 | 按需 | `test:research-workspace` |
| PR-E26 `feat/inspect-citation-edges` | M41，边的方向、来源与相似依据可键盘逐边查看 | reader/research、shared | 无 | 按需，独立关系列表 | `test:research-workspace` `test:dark-theme-a11y` |
| PR-E27 `test/research-tool-denominators` | H08–H11，以对照库核四项工具原始数据、边界与转述 | tests、scripts | E08–E10、E14、E15 | 按需，复用既有探针 | `test:research-workspace` `test:research-citations` |
| PR-E28 `fix/extension-capture-receipt` | M05、模块 10，采集回执、重复和重试可区分 | extension、server | 无 | 按需 | `test:extension` `test:extension-journeys` |
| PR-E29 `test/wave4-release-gate` | H01–H11、A01–A12，同一候选 SHA 汇总十模块实测值与未验项 | docs、scripts、既有 tests | E01–E28 | 按需，只补缺失断言 | 全量 `npm run test:e2e`，另跑 `test:zotero-public` 和双浏览器现场复测 |

**出口。** 第 6 节十模块逐行写明样本量、原始计数、失败项及缺证原因；用同一快照复算趋势、抽查引文边和语境，交可回源笔记。真实订阅增量、私有 Zotero 权限、不同模型图表题和真实站点采集按实测等级记录。双人综述裁决、多种子图、课题词表和盲区订阅待对应近期指标验证后另行立项。

## 8. 远程接手、双评审与 Wave 4 放行

1. **认领与基线。** 在 `ac316d7` 先重放对应工单，记录脱敏的输入、预期、实际产物及环境差异。执行 `git checkout main`、`git pull --ff-only`，由同步的 `main` 建立第 7 节分支并记录待审 SHA。覆盖旧数据、空数据、重试、迟到响应与正常 UI 入口。
2. **进程隔离。** 每项 GUI、CLI、E2E 任务使用独立的临时 `DSH_HOME`、`PAPER_READER_HOME`、浏览器配置和系统分配端口。LLM 旅程只读继承测试方获准使用的模型配置；离线组预置权重后阻断外网。结束时只清理本任务创建的进程和临时目录。PR 附脱敏的输入、输出、计数和画面，配置及完整浏览器日志留在测试进程所在环境。
3. **实现与外观。** 复用已有 RPC、类型、测试探针与 i18n，删除被替换逻辑及旧 CSS；未经批准不增依赖，不削弱断言。前端遵守五条硬规则：① 用排版、对齐和留白组织层次，避免嵌套卡片，帮助置于可聚焦的 `(i)`；② 90% 中性底色、10% 单强调色，留白约为密集面板的 1.5 倍，避免渐变、霓虹及重阴影；③ 自托管 Geist，18px 标题、16/14px 正文、4px 间距网格、8–40px 圆角，REicon 18px 图形／1.5px 描边／24×24 视框；④ 次要操作随悬停、选中、键盘焦点或滚动意图出现；⑤ 用真实渲染截图验收遮挡、对齐、换行和对比度。EN/ZH、明暗主题和减少动态效果均须可用。
4. **自动验证。** 跑 G、每行指定的 E2E 和真实旅程，把命令、计数、耗时、SHA 及未验项写入 PR。文件大小、净增行及重复检查使用严格 diff；`dist/` 重建须无差异。E2E 遇实质环境阻塞须写明在哪一步、缺什么、如何复核，相应门禁保持未通过。[验证脚本](../../package.json) · [仓库门禁](../../AGENTS.md)
5. **Live-Data Judge。** 开 PR／定稿前，独立评审使用 `impeccable`，涉及文案时加 `no-ai-slop`。用真实 API／模型走完整交互及中断、失败、恢复，提交每处交互的可发现性、反馈、视觉、操作性评分、DOM 与渲染画面和结论。桌面 1440×900、1160×900、1024×768，移动 390×844，覆盖 EN/ZH、Light/Dark 及加载、流式输出和弹窗中间态。桌面文档标题可用宽度 ≥80px；移动顶部 ≤18% 屏高、目标 ≥44×44px，通用下限 24×24px。静默截断、遮挡、Stop 丢已输出内容或交互评分回退，均退回修正。
6. **Code Quality Reviewer。** 第二名评审独立审整个受影响文件，交六项评分卡：净行数、产品／测试增删与比例、最大文件前后行数、重复与死导出、具体删减、结论。跨文件重复 ≥8 行须提取，测试／产品新增行比 >2.5:1 须排冗余，CSS 单行 ≤240 字符。两人均须 `APPROVE`；任何 `REQUEST_CHANGES` 先修复、重建，再按受影响范围复验。相同 SHA 不重复跑相同整套；二轮由拒绝方和新增受影响域复核。
7. **合并与放行。** PR 指向 `main`，列出范围、验证、两份评审和未验项。等待已触发的 CI／自动审查完成、清除阻断，最后 squash merge 并同步 `main`。整波在同一候选 SHA 跑全量 E2E、十模块近期指标及下表现场对账。未验或仍有偏差的分支保留工单、归属和限制；只有达到对应用途的出口才解除人工核对。

| 放行对象 | 必须读回的结果 |
| --- | --- |
| 综述、投稿、笔记 | H01–H05 各自 DoD、H06 恢复、H07 硬条件及 A11 三对下载通过；文献名单、作者顺序、草稿、同篇摘要和回源都与原输入一致。 |
| 工作台与宿主 | H08–H11 对照通过。`paper_reader_search` 回到已知页，`paper_reader_topic_summary` 能解释材料覆盖（如两篇仅一篇建卡为 1/2），`paper_reader_citation_stance` 有已分类分母，`paper_reader_field_trends` 有实际窗及缺测状态。工具返回与最终回答一致。 |
| 阅读与交付 | 两种 PDF 各在三个独立库重跑，报告首屏三次原值及基线差异，核末页唯一词、续读、A12 和附档连续性。复走第 3、5 节列出的全站入口，按触发条件逐条对账 7 次基线错误与另计的取消；新增未解释错误、崩溃或未捕获异常均阻断。 |
| 安装、可达性与开放项 | 两套新配置 GUI/CLI 装成，卸载重启计数均零；分别覆盖连通／断连、源码／安装包、键盘／读屏／实体手机。按第 5 节核 A03–A12，宿主所属事件单列归属和复测版本。两名评审均批准且 `dist/` 与干净重建产物字节一致后，由 Manager 据实际结果更新状态。 |

[app-a]: ./RFC-001-appendix-ux-mental-model-and-a11y.md
[app-b]: ./RFC-001-appendix-competitive-feature-roadmap.md
