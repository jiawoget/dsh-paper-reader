# RFC-001 附录 B · Paper Reader 全功能竞品对标与演进路线图

## 1. 文档定位与证据口径说明

本附录面向接手开发的 Developer 与产品团队，与[主 RFC《真机验收后的开发交接与 Wave 4 路线图》](./RFC-001-post-validation-handoff-and-roadmap.md)配套。首批迭代有三项研究成果要保护。矩阵只能提取已纳入论文，导出的引文必须保全署名，回答中的每项主张都要能回到支持它的原文。第 4 节列出各模块的 Sprint 出口和建议验收指标。产品入口与交付约定见[产品 README](../../README.md)和[交付说明](../../交付说明.md)。

**证据口径。** 本品验收基线为 v0.1.1（`ac316d7`）。2026-11-29 独立验收的原始覆盖统计为 61 个场景，其中 15 项核实、26 项部分核实、11 项仅有受控回归、9 项观察到缺陷。本文在涉及的模块内列出后续补测结果。桌面实操以界面回读、原文定位、下载文件解析或持久化字段比对为依据。预置响应只能证明对应操作流程。竞品依据来自公开一手官方文档、厂商白皮书、开发者产品页、示例报告，以及同一篇公开论文的同题对照。涉及登录态、分类准确率和运行耗时的结论，限于文中明示的实测范围。[同题论文与版本](https://arxiv.org/abs/2309.06180)

**排期口径。** P0/P1 表示近期研究成果正确性与流程修复的优先顺序，P2 表示需要稳定数据和来源定位支持的中长期能力。缺陷编号沿用验收时的严重度，因此同为原始 P2 的 A11 和 A12 可以分别排入 Sprint 1 和 Sprint 2。表内数值均为建议验收门槛，已测基线另列于第 2、3 节。

## 2. 同篇基线对照摘要 · PagedAttention（arXiv:2309.06180v1）

样本为 *Efficient Memory Management for Large Language Model Serving with PagedAttention*，共 16 页。Paper Reader 与 Zotero 10.0.8 使用逐字节相同的 PDF。alphaXiv 对照同编号的中、英文公开页和公开 BibTeX。arXiv 摘要页提供版本、九位作者与全文入口，HTML 的 §4.4、图 8 和 PDF 的图 13(a) 可分别核查方法与实验数值。[arXiv 摘要](https://arxiv.org/abs/2309.06180) · [HTML 原文](https://arxiv.org/html/2309.06180v1) · [PDF 全文](https://arxiv.org/pdf/2309.06180) · [alphaXiv 中文](https://www.alphaxiv.org/zh/abs/2309.06180) · [alphaXiv 英文](https://www.alphaxiv.org/abs/2309.06180)

| 同题任务 | Paper Reader 实测 | Zotero 10.0.8 实测 | alphaXiv 与 arXiv 公开路径 |
|---|---|---|---|
| 进入论文 | 图形和命令行两种安装方式均可从侧栏打开随包样例，落在 6/16。切双语即见预置简中。 | 从空白测试库准备好附件后，双击条目打开 PDF，起始为第 1 页。 | alphaXiv 提供概览及 View Paper。从 arXiv 摘要页跟随 HTML 链接即可读到 v1 的目录、正文、图注与文献。 |
| 用熟悉的语言核对实验条件 | 第 6 页图 6 英文与简中可并读。第 10 页现场日译保留图 13 图注的两种负载，即 ShareGPT 每秒 2 个请求、Alpaca 每秒 30 个请求。 | 第 6 页可看英文图注。本轮未测翻译插件。 | alphaXiv 中文概览解释逻辑块、物理块与写时复制。arXiv HTML 可对照 §4.4 的物理块号和引用计数。 |
| 摘录后找回原段 | 在图 6 下方选正文写中文笔记，刷新后仍在。点来源一次可回第 6 页并高亮对应段落。 | 在同页选图注，高亮、生成条目笔记、异页回源均完成，操作见下。两端选区文字有别。 | 本轮只查公共阅读入口，个人笔记未实测。 |
| 交付完整署名 | 标题、年份、会议和会议 DOI 留存，但 BibTeX 的作者是 `Kwon and others`，RIS 仅一个 `AU  - Kwon et al.`，阅读包 YAML 同样缩写。 | 为辨认条目而准备的 RIS 只预置首位作者。据此无法评价作者识别。 | alphaXiv 的预印本 BibTeX 保留与 arXiv 摘要页、PDF 首页同序的九人。外部导入与剪贴板未测。 |
| 核对图 13(a) 的定量结论 | 问题把纵轴称为吞吐量。模型纠正为平均每批请求数，给出 vLLM **30.42**、Orca (Oracle) **13.62**。从第 6 页点一次引文到第 10 页即可核数。回答另称全篇没有以 token/s 为纵轴的图，首页图 1 给出反例。 | 原 PDF 可直接读图。未生成模型答案。 | alphaXiv 数值、对象和 ShareGPT 条件正确，来源按钮实际打开 11/16，该页讨论约 2.2 倍。柱顶精确值见前一页。[图 13(a)](https://arxiv.org/pdf/2309.06180#page=10) · [第 11 页讨论](https://arxiv.org/pdf/2309.06180#page=11) |

九人署名的核对顺序为 Woosuk Kwon、Zhuohan Li、Siyuan Zhuang、Ying Sheng、Lianmin Zheng、Cody Hao Yu、Joseph E. Gonzalez、Hao Zhang、Ion Stoica。RIS 应有九个独立的 `AU` 字段，重导后人数和顺序一致。[arXiv 署名](https://arxiv.org/abs/2309.06180)

**Zotero 离线回源步骤。** 操作计数从相应界面状态开始，导入附件与为验证而翻页另计。[Zotero 阅读器与条目笔记](https://www.zotero.org/support/pdf_reader)

1. 双击有 PDF 附件的条目，从第 1 页转到 6/16，确认图 6 和图 7 并列。
2. 拖选整条图 6 题注，点选区下方的绿色按钮。两次操作后原图注显示绿色底色。
3. 右栏关闭时，依次打开条目窗格、选择笔记、点击「条目笔记」加号、选择「通过注释添加条目笔记」。四次操作后编辑器同时显示原图注与 `(Kwon, 2023, p. 6)`。
4. 翻到第 7 页，点笔记引句，再选「转至指定页」。这两次回源操作使页码回到 6，绿色图注可见。

**相邻领域标杆。** Hypothesis 把一条批注作为分享对象。按官方说明，点 Share、再点 Copy，接收人可沿链接查看来源及批注。私有组按成员资格决定可见性。本轮仅核查公开说明。对应到 Paper Reader，普通 Markdown 已保留页码、栏位和摘录，Obsidian 的网页笔记已观察到可点击的来源与段落链接。验收应由接收文件的人从笔记出发定位引句，并检查缺源时留下的人工定位信息。[Hypothesis 链接机制](https://web.hypothes.is/help/overview-of-the-hypothesis-system/) · [可见性](https://web.hypothes.is/help/who-can-see-my-annotations-in-the-web-app/)

### 七个观察维度

| 维度 | 同题观察 | 对 Paper Reader 的验收含义 |
|---|---|---|
| 信息架构 | arXiv 将作者和原文入口放在身份信息区。alphaXiv 摘要页列八人并提示另有一位，BibTeX 仍有九人。 | 显示可缩写，下载与回读按完整作者数组验收。 |
| 交互模式 | Zotero 从异页回题注需两步，本品内部笔记一次回原段，alphaXiv 的来源按钮落到讨论页。 | 打开引文后直接检查图号、原句或精确值。 |
| 视觉设计 | Zotero 以绿色题注配侧栏笔记。在 1003 像素宽的测试窗口，打开右栏后正文需要放大。Paper Reader 原文、译文、笔记可并排，两栏对应段落同时高亮。 | 分别复验读译文与放大核图，收起面板后应能找回阅读位置。 |
| 内容策略 | alphaXiv 标出讨论所在页。本品找对柱值页，又追加了被图 1 否定的全篇断言。 | 逐项核对数字、单位、实验条件、附加主张与各自依据。 |
| 性能 | 同一 Chrome 交替刷新已访问的摘要页，至题名可见，arXiv 为 11.407、0.452 秒，alphaXiv 为 0.534、0.547 秒，包含工具往返、网络与缓存。 | 每站两次不能支持速度排名。另在三个独立库测本品，从导入到首页可读，120 页长文为 349–406 毫秒，58.92 MB 图集为 808–1,153 毫秒，两份各成功 3/3 次。 |
| 无障碍 | arXiv 导出弹窗打开后焦点移至 Close，Escape 返回原导出按钮。alphaXiv 可用 Enter 激活来源。 | 本品的资料库、笔记和提取弹窗要检查进入、执行和焦点返回。读屏效果需另验。 |
| 移动体验 | 390 × 844 视口下，两个公开摘要页的布局宽与内容宽均为 375 CSS 像素，alphaXiv PDF 页均为 390。本品已有 390 像素单栏与抽屉观察。 | 宽度测量无法说明触控精度。建议在 390 和 1024 像素各跑 5 次找图、核值、记笔记及回源，至少 4/5 无帮助完成、5/5 回到目标。 |

## 3. 全 10 大功能模块逐一竞品对标与优化方向

### 3.1 单篇精读、双语对照、离线与术语翻译

**现状与已知短板**　PagedAttention 第 6 页可对照预置简中，第 10 页现场日译保留两个数据集与请求率。保存 `FlashAttention = 闪速注意力` 后重译标题命中约定。本地模型仅支持英译简中，一份新 PDF 离线首译用时 1.85 秒，保留数值 447，重开未产生新增翻译请求。A12 补测在 120 页长文及 12 页图集末页各译一次，两次均返回成功并显示译文。相同原句 *A fixed pseudorandom seed makes a simulation reproducible.* 均译成“固定假冒种子可以模拟复制”，标题 *Replication* 均为“复制复制”。两次复现限定于这句与标题。复杂公式、反向选段、原词保留和离线术语表的适用范围仍待核。

**竞品实查亮点**　沉浸式翻译明确区分标准文字 PDF 与扫描件，PDF Pro 文档说明支持公式识别、逐段双语对照，并会将多栏重排为单栏。其术语文档用同一个 `pitch` 演示音乐与棒球词表如何给出不同译法。alphaXiv 对同一篇 PagedAttention 给出中文概览、30.42 和 13.62，并标记 `[p11]`。实际对照 arXiv，HTML 图 13 图注写明指标是平均批处理请求数，精确柱值在原 PDF 第 10 页。概览引用的讨论页和读者要核数的图页相差一页。[沉浸式 PDF](https://immersivetranslate.com/en/docs/features/pdf/) · [术语作用域](https://immersivetranslate.com/en/docs/advanced/) · [alphaXiv 同篇概览](https://www.alphaxiv.org/zh/abs/2309.06180) · [arXiv HTML](https://arxiv.org/html/2309.06180v1) · [原 PDF 第 10 页](https://arxiv.org/pdf/2309.06180#page=10)

**核心差距**　本品已有真正能断网使用的阅读路径。读者仍难预判某份 PDF、某个目标语或某套术语将由哪个引擎处理，也缺少逐个图、公式和术语判断译文是否忠实的依据。

**优化方向**　**近期必补短板 P0/P1**　P1 在翻译前显示文件类型、目标语、当前引擎和术语表适用范围。针对双栏、扫描页、混合公式分别给出可读结果或明确的能力提示。将图号、指标、单位、实验条件和数值成组验收。A12 用默认离线英中配置、空译文缓存复跑两页。检查“伪随机种子”或规范同义词、固定种子使模拟可复现的因果关系、无叠词标题，并核对重开后的缓存与页面一致。 **中长期差异化突破 P2**　为本地课题保存术语表版本和例句，把译段绑定到论文版本、页码及原段。词表更新后可找出受影响的译段并局部重译。

### 3.2 标注高亮、截图问答、跨页钉图、笔记回源与外部知识库

**现状与已知短板**　内部笔记已实证可一击回第 6 页双语原段，Obsidian 临时 vault 完成写入和外改回读。普通 Markdown 下载保留页段与引句，但来源标签是纯文本。最多三张跨页钉图的拖动、折叠、返回和替换有受控回归。截图问答读到图 13(a) 的 30.42，但同一会话历史已有该值，尚不能据此验证模型读图能力。另一次全文回答正确指向第 10 页，却额外断言全文没有 token/s 图，与图 1 冲突。

**竞品实查亮点**　Zotero 的笔记可以保留批注引文并返回原位置。既有同篇桌面实测中，从第 7 页点笔记引句，再选定位动作，确实回到第 6 页绿色图注。LiquidText 的开发者产品说明支持将远隔的页拉到一起，从不同文档摘出内容放入同一工作区，点摘录可找回来源。[Zotero 阅读器](https://www.zotero.org/support/pdf_reader) · [LiquidText 开发者功能说明](https://apps.apple.com/us/app/liquidtext/id922765270)

**核心差距**　内部引句已经容易找回，薄弱处在于截图、回答和外部笔记之间能否持续指向同一块证据。跨页钉图的按钮能工作，也不能代替验证研究者能否分清两张图的坐标轴、实验条件和来源。

**优化方向**　**近期必补短板 P0/P1**　P0 将局部读图结论限定在已查看的图和页面，全文性判断需另有证据。用空历史、交换裁片、双图具有相同数字但不同单位、纯文本模型四种条件复核。P1 为钉图显示论文、页码、图号及返回入口，在 Markdown 导出时保留可移植的原句与定位信息。 **中长期差异化突破 P2**　将跨页、跨论文的图和引句保存为本地比较笔记，让 Obsidian 笔记里的每个比较对象都能单独回到裁片与原页。

### 3.3 资料库管理、跨库搜索、元数据与引文导入导出

**现状与已知短板**　BibTeX、RIS、CSV 批量导入及同批重导去重已有实证。补测分别从公开 arXiv 摘要、PDF 和 DOI 打开可读正文。九人论文导出时，RIS 只有一项 `Kwon et al.`，BibTeX 只有 `Kwon and others`。全局搜索能打开命中的笔记，同时仍报无匹配文档。改名、删除后旧命中仍在。**A11** 的复现从七篇库开始。先导全库，再只勾选 *Sampling Methods* 和 *Spectral Atlas*。选区工具条无「仅导出所选」入口。依次解析 BibTeX、RIS、CSV，六份文件均含七篇。三对同格式下载逐字节相同，多出五篇。**摘要补 PDF** 的操作顺序是先为 *Quartz Replication Ledger* 写笔记、加 `qa-grid` 标签、手工纳入并填写 Method，再补一页 PDF。刷新后 `docId` 相同，类型由 `abstract` 变为 `pdf`，正文索引含 447。笔记、标签集合、筛选及提取值、手工标志、更新时间逐字段一致。界面能读回笔记、标签、Yes 和 Method。[公开摘要输入样本](https://arxiv.org/abs/1706.03762) · [公开 PDF 输入样本](https://arxiv.org/pdf/2205.14135)

**竞品实查亮点**　Zotero 在单库内根据题名、DOI、ISBN 等字段提出重复候选。合并时可以选主记录，再逐字段选择冲突值，并保留集合和标签。Paperpile 把选中条目、文件夹、标签和全库列为独立导出范围。前者回答“合并会留下什么”，后者回答“交出去的是哪一批”。[Zotero 重复项与合并](https://www.zotero.org/support/duplicate_detection) · [Paperpile 导出范围](https://paperpile.com/h/export-library-data/)

**核心差距**　目前写论文时会丢失八位作者的独立署名。向合作者交付选区时会多交五篇。改名或删除后的旧命中也会干扰下一次选取。补附 PDF 的实测给出了身份连续性的回归基准，可用于后续去重与版本合并。

**优化方向**　**近期必补短板 P0/P1**　P0 将展示用作者简写与完整作者数组分开，经 BibTeX、RIS 和第三方回读核对人数、顺序、重音及 DOI。P1 修改后立即刷新相关搜索结果，分列文献、笔记、高亮命中数，为选区和全库提供独立入口。三种格式各核对两份下载的题名与回执数量，清空选区后仍可导全库。 **中长期差异化突破 P2**　以稳定的本地文献标识连接预印本、出版版、Zotero 条目与全文附件。字段冲突可逐项裁定，版本更新能保留筛选决定、笔记和提取证据。

### 3.4 多轮深度检索与论文订阅

**现状与已知短板**　两轮联网检索评估 40 篇、列出 25 篇，vAttention 可直接入库。但选择“KV 缓存、同行评议原始研究”后，榜首是综述，第三篇是第一人称视觉记忆基准。这证明头部排序有具体偏差，尚不足以判断全部 25 篇。Watchlist 的保存与更新交互只有预置响应回归，真实增量去重待核。

**竞品实查亮点**　Undermind 的方法白皮书把流程拆为候选发现、按研究问题判定相关性、根据已发现的相关论文继续搜索，并跟踪新增相关论文的速率。白皮书区分“高度相关”和“接近但略偏题”。Semantic Scholar 将 Research Feed 绑定到资料库文件夹，加入论文构成正反馈，标记不相关构成负反馈，官方说明推荐每日刷新。前者提供逐轮搜索依据，后者提供持续纠偏入口。[Undermind 白皮书第 2 页](https://www.undermind.ai/whitepaper.pdf#page=2) · [Semantic Scholar Research Feeds FAQ](https://webflow.semanticscholar.org/faq)

**核心差距**　用户已经花时间回答澄清问题，却无法从榜首判断哪条约束实际生效。订阅同样需要解释某篇为何今天首次出现、是否已在库内，以及重复运行会不会再次推送。

**优化方向**　**近期必补短板 P0/P1**　P1 把主题、研究类型、年份拆成可检查条件。无法确认同行评议状态时标记“待核”。逐轮显示新发现、去重、符合、待核数量和继续搜索的理由。订阅保存查询条件、最后成功更新点和已见标识，失败重试不推进更新点。 **中长期差异化突破 P2**　让研究者选择将本地筛选理由用于下一轮搜索。订阅新增论文能进入同一课题的待筛队列，并保留触发它的条件。

### 3.5 文献筛选与结构化证据提取矩阵

**现状与已知短板**　两套库都复现了筛选资格错误。五条记录中明确纳入 1 篇，界面显示 4 篇。三条中明确纳入 1 篇，显示 2 篇，Pilot 实际提取了待定的 FlashAttention。与此同时，PagedAttention 的“2–4 倍吞吐”单元格确实带正确引句，点击后回到第 1 页。另有摘要可在阅读器打开、矩阵预览却报无摘要的实例。人工锁定后的重跑、全量导出仍待实查。

**竞品实查亮点**　Elicit 先在少量论文上试列定义，再运行提取。点击单元格可以检查支撑引句。Covidence 在标题摘要初筛时允许投 `Maybe` 可让文献继续受审，投票可在历史中追踪。双人提取时，字段相同会填入共识栏，冲突或空缺必须另作决定，指定导出使用最终共识值。[Elicit 系统综述工作流](https://support.elicit.com/en/articles/14759154-systematic-reviews-in-elicit) · [Covidence 初筛 Maybe](https://support.covidence.org/en/help/voting-maybe) · [Covidence 提取共识与导出](https://support.covidence.org/en/help/comparison-and-consensus)

**核心差距**　当前即使每个格子的引句都正确，整张表仍可能包含研究者没有纳入的论文。另一个风险是把 `Verified` 理解为数值、单位、比较对象和实验条件都正确。现有成功样例只验证了其中一格。

**优化方向**　**近期必补短板 P0/P1**　P0 让纳入计数、Pilot、Run all 和导出使用同一份“明确纳入”清单，运行前列出对象。分别标记“原句已定位”“仅摘要”“无证据”和“人工已核”，保留人工修改理由。停止、重试、补 PDF 后都应保留人工锁定值。 **中长期差异化突破 P2**　支持第二位审阅者独立提取并逐格裁决。让 DSH 从本地矩阵生成综述草稿，每个数值携带筛选决定、列定义版本、裁决记录和原文锚点。

### 3.6 引文图谱 Citation Map

**现状与已知短板**　PagedAttention 的 Earlier 实际返回 40 个节点、193 条边。产品说明列出 Earlier、Later、Similar、网络图、时间线和两种入库方式。当前实证覆盖联网 Earlier 出图，尚未逐边核实方向，也没有走通 Later、Similar、摘要入库与开放 PDF 入库的整条路径。早期另一种子还遇到过数据源受限。

**竞品实查亮点**　ResearchRabbit 明确解释 `Cites` 是后来引用种子的论文，`References` 是种子引用的前作，`Similar` 可以来自经常被一起引用、彼此没有直接引用的论文。Litmaps 则允许切换共享引用、共同作者和文本相似三种发现依据。其 `Similar Text` 使用题名和摘要，可以发现引用积累较少的工作。两家的“相似”对应不同证据。[ResearchRabbit 引用方向](https://learn.researchrabbit.ai/en/articles/12454547-how-to-explore-a-paper-s-citations-later-work-in-researchrabbit) · [ResearchRabbit Similar](https://learn.researchrabbit.ai/en/articles/12454538-how-to-find-similar-papers-in-researchrabbit) · [Litmaps 搜索算法](https://docs.litmaps.com/en/articles/9029858-search-algorithms-in-litmaps)

**核心差距**　研究者可以看到邻近节点，但现有验收回答不了“这篇直接引用了种子、与种子经常被一起引用，还是仅题名相近”。这会直接影响能否把图谱关系写进相关工作章节。

**优化方向**　**近期必补短板 P0/P1**　P1 为直接边显示“谁引用谁”、来源和记录标识。为相似结果展示实际算法依据，支持从边检查原始记录。明确标识数据源失败和部分结果，返回图谱时恢复种子、筛选和位置。 **中长期差异化突破 P2**　支持多种子比较，把库内已读、已筛除及已有证据的论文叠加到图上。研究者可从综述中的一条论断出发，沿其引用路径找到原始研究并送筛。

### 3.7 引用立场与语境 Citation Stance

**现状与已知短板**　联网样例得到 19 篇论文、25 条 Semantic Scholar 引文记录，无模型时 25 条全部显示未分类。受控回归另验证一条本地反引。当前结果证明取到了记录，也证明未分类状态可见。真模型分类质量、逐句语境和各来源覆盖率仍待核。

**竞品实查亮点**　Scite 从施引论文抽取引用原句、标明所在章节，并针对被引论断区分支持、对照或提及。公开样例报告也能查到具体章节。Semantic Scholar 另分背景、方法、结果扩展三种引用意图。“高度影响”是独立信号，其官方 FAQ 明示识别受施引论文全文可得性限制。将某方法用于实验，单凭这一点推不出实验支持该论文的结论。[Scite 分类定义](https://scite.ai/blog/the-proceedings-of-the-national-academy-of-sciences-and-scite-partner-to-launch-smart-citations) · [Scite 样例报告](https://cdn.scite.ai/sample_files/scite_pdf_analysis_example.pdf) · [Semantic Scholar 引用意图与影响力 FAQ](https://webflow.semanticscholar.org/faq)

**核心差距**　一个支持数或反对数，必须能解释统计单位是论文还是引用语句、多少语句有原文、谁判的类别。同样显示“0 条支持”，可能来自全部未分类，也可能来自逐句复核后确无支持，两种情形对研究者意义不同。

**优化方向**　**近期必补短板 P0/P1**　P1 分列论文数、语句数、可读语境数、已分类数。分类卡同时展示施引方、被引方、原句、章节和分类来源。将引用用途、证据立场和影响力分字段保存。缺语境时允许弃判。 **中长期差异化突破 P2**　用本地全文补足库内反引上下文，保存人工修订及理由。DSH 可以围绕具体论断汇总支持与冲突证据，并指出不同实验条件。

### 3.8 领域趋势与库内盲区 Field Trends

**现状与已知短板**　`LLM inference` 联网查询返回 OpenAlex 的 8 个子方向、2022–2026 年热图，点击单元格可见论文。此前网络不可达时显示零个方向。各年数值、增长、引文热度和库内盲区尚待独立复算。宿主请求 2022–2024 年，最终回答还讨论了 2025–2026 年，偏差出在工具返回还是模型转述仍待定位。

**竞品实查亮点**　OpenAlex 公布分组计数及过滤语义，文档给出按年份和类型分组的查询，还明确区分匹配实体总数与当前页的分组数。Dimensions 从一次检索的结果集打开 Analytical Views，可选年份、切换发文量或引用指标，再切为表格。读者能先固定总体，再解释图上的数值。[OpenAlex 分组查询与计数](https://help.openalex.org/api/grouping/) · [Dimensions 趋势视图](https://help.dimensions.ai/en/articles/9778241)

**核心差距**　现有热图有下钻入口，但一个空格仍缺乏足够解释。它可能代表外部来源没有命中、本地库尚未收藏、请求失败，或本年度数据尚未完整。缺失原因不清时，“我的研究盲区”也无法可靠成立。

**优化方向**　**近期必补短板 P0/P1**　P0 让宿主输出携带请求和实际时间窗，核对最终回答的年份。P1 为每格列出来源、查询条件、更新时间、外部去重篇数、库内匹配篇数及匹配键。分别显示零命中、不可用和部分覆盖。增长模式说明零基期处理，引文热度说明分子与时间窗。 **中长期差异化突破 P2**　允许研究者把“外部有研究、库内少、且符合课题条件”的格子转为订阅，后续按新增、已读、已筛、已提取追踪盲区是否得到补足。

### 3.9 跨文献对话与 DSH 宿主 Agent 工具

**现状与已知短板**　选两篇后的真实回答说明其中一篇只有摘要，点击 vAttention 引文确实打开正确摘要。还缺一篇带独有事实、明确排除在范围外的对照论文。宿主四个只读工具均有调用记录。`paper_reader_search` 在新库首次查 `block table` 返回零页，后来命中第 6、9、12 页。`paper_reader_topic_summary` 待用已存提取表核对，`paper_reader_citation_stance` 待用已知反引核对，调用 `paper_reader_field_trends` 后，宿主最终回答出现年份越界。

**竞品实查亮点**　核验时，Google NotebookLM 的帮助入口跳转到 Gemini Notebook 帮助页。页面说明可指定回答使用哪些来源，悬停读引句，点击看上下文，保存笔记后仍保留可点击引用。Anara 从文件或文件夹启动对话，并支持为文件夹问题指定是否允许外部来源。宿主侧更直接的标杆是 Scite MCP：其 `citation_graph` 支持沿引文前后探索，边在有数据时可带原句、章节和分类，供 Agent 继续核查。[Google 来源选择与引用](https://support.google.com/gemininotebook/answer/16179559?hl=en) · [Anara 文件夹对话](https://docs.anara.com/guides/chat) · [Scite MCP 图谱工具](https://scite.ai/blog/citation-surfing-scite-mcp)

**核心差距**　本品的本地只读工具已有实际价值。需要分别验证范围外材料是否混入、索引未就绪时是否提示覆盖缺口，以及宿主转述能否保留工具的年份与来源限制。

**优化方向**　**近期必补短板 P0/P1**　P0 区分索引准备中、检索失败与有效零命中。每次回答绑定选中 `docId`、摘要或全文级别及来源位置。分别检查工具原始结果和最终转述。P1 为主题汇总和引用立场补有已知答案的本地库。 **中长期差异化突破 P2**　让四个工具复用同一组可回源的本地证据。研究者可以要求 DSH 仅用选中论文、人工锁定的矩阵值和已复核引句起草比较，并从笔记逐条回查。

### 3.10 浏览器扩展静默采集与划词生词

**现状与已知短板**　Chrome、Edge 均实证静默保存后标签数保持 9→9、滚动保持 600→600、读取到成功徽标，之后能在库内找到文章。扩展收藏的生词也能在库内按词检索并返回来源。此次通过调试接口安装。真实登录页、真实 arXiv 摘要页、普通直链 PDF、无模型时的查词质量及右键路径均缺完整现场复核。

**竞品实查亮点**　Zotero Connector 的按钮会随网页内容变化，期刊论文显示论文图标，多结果页显示文件夹并可勾选条目，保存后提示目标集合。Readwise Reader 用扩展读取浏览器已渲染的正文，图标或 `Alt+R` 可保存。扩展还显示当前文章高亮数量。沉浸式翻译的段落悬停翻译默认关闭，启用后用 `Shift` 加悬停临时查看双语，给低打扰查阅提供了可复核的交互参照。[Zotero Connector 采集行为](https://www.zotero.org/support/adding_items_to_zotero) · [Readwise Reader 扩展](https://docs.readwise.io/reader/docs/saving-content) · [沉浸式悬停翻译](https://immersivetranslate.com/en/docs/features/hover/)

**核心差距**　本品已证明“保存时留在原处”。尚待补齐的是用户能否知道实际保存了正文、摘要还是 PDF，断连后是否真正入库，以及一个生词跨站、跨论文出现时能否保留原句与不同义项。

**优化方向**　**近期必补短板 P0/P1**　P1 在原标签给出轻量回执，显示采集类型、目标库、是否重复及查看入口。用两种浏览器核验登录页、arXiv、直链 PDF 和宿主断连。查词分别检查选词、选句、无模型和回源。 **中长期差异化突破 P2**　建立本地课题词表，在同一术语下保留多条来源例句，经用户确认后提升为翻译规则，供浏览器、离线阅读和跨篇比较共用。

## 4. 全 10 大功能优化方向总览表（含建议验收指标）

Sprint 1 优先核对会进入研究成果的清单、作者、引句、范围和年份。Sprint 2 沿同一课题走通检索、送审、重开和导出，同时复验失败恢复。Sprint 3 以固定样本复核工作台的边、分类、计数、工具回答和双浏览器采集结果。产品团队再依据这些结果决定何时启动 P2。表中 S1、S2、S3 分别对应上述三个 Sprint，H 编号沿用主 RFC 工单。下表的 E 编号对应主 RFC 第 7 节的 PR-E01 至 PR-E29，E29 在同一候选版本汇总十个模块的实测值、失败项与待验分支。

| 功能模块 | 核心对标竞品 | 最大差距 | 近期优化方向 P0/P1 | 中长期突破方向 P2 | 建议验收指标 | Sprint 落地节点 |
|---|---|---|---|---|---|---|
| 1. 精读、翻译、离线 | 沉浸式翻译、alphaXiv、arXiv | 译文的适用范围和保真度难以预判 | P1 标引擎、语种、文件类型及术语适用范围 | 课题词表版本关联本地译段 | 取 3 篇共 12 处图注或公式，数值、单位、对象全部一致。断网重开 3 份已缓存材料，新增翻译请求为 0 | S2 用 E17、E20 核首访导入与安装恢复，用 E19 空缓存重译 A12 的两页，用 E24 复测模型加载失败后的重试。S3 用 E29 验 12 处与三份离线材料 |
| 2. 标注、截图、笔记 | Zotero、LiquidText | 局部回答可能越界，外部摘录定位不一 | P0 空历史核图。P1 保留裁片与导出锚点 | 跨篇图表比较笔记可逐图回源 | 3 道图表题各测 3 次，9/9 回正确图，错误全文断言为 0。3 条外部笔记均能定位原段 | S1（E04）先验图 13(a) 与图 1 反例（H04）。S3 用 E29 验九次问图及三条外部笔记 |
| 3. 资料库与题录 | Zotero、Paperpile | 作者丢失，修改后仍有旧搜索命中 | P0 完整作者往返。P1 同步刷新搜索、核对选中范围 | 多版本文献共用稳定标识，冲突逐字段裁定 | 九人样例导出并回读仍为九人且同序。改名和删除后旧命中为 0。选 2 篇只导出 2 篇 | S1 用 E02 核九人署名，用 E07 核 A11 选二／全七各三种格式。S2 用 E11 核删除与恢复，E16 核旧命中清零，E22 核键盘顺序与焦点恢复，E23 核 Zotero 断连后重开副本；复验补附 PDF 持久化 |
| 4. 深搜与订阅 | Undermind、Semantic Scholar | 强约束未落实到榜首，真实订阅增量待证 | P1 逐条件判断、逐轮计数、保存更新点 | 利用人工筛选反馈持续修正本地课题订阅 | 预标 5 个查询，分别检查前 5 篇，明确违反硬约束项为 0。同一批订阅结果重放，重复推送为 0 | S2（E13/H07）先验硬条件。S3（E25）验逐源更新点、重试与重放去重，再查五组查询和真实订阅增量 |
| 5. 筛选与提取 | Elicit、Covidence | 待定论文实际进入提取，可能污染综述 | P0 统一纳入清单，区分引句定位与人工核实 | 双人裁决及带证据的综述导出 | 复现原 5 条及 3 条样本。计数、Pilot、全量和导出均只含明确纳入的 1 篇。锁定值重跑无覆盖 | S1（E01、E03、E05、E06）复现两库，核下发清单、草稿、摘要、引句与评审 CSV。S2 用 E12 核列与条件撤销，E18 核新表入口与旧表进度，E21 核列弹窗焦点。S3 用 E29 复验锁定值与导出 |
| 6. Citation Map | ResearchRabbit、Litmaps | 已有图，缺逐边方向和关系解释 | P1 可检查边、显示来源降级、返回恢复 | 多种子图叠加本地阅读与证据状态 | 两个种子各抽 10 条直接边，对照原始记录 20/20 方向正确。抽 10 条 Similar 均说明依据。两类入库可重开 | S3 用 E26 核直接边与相似依据，用 E29 核两类入库 |
| 7. 引用立场 | Scite、Semantic Scholar | 语句分母、覆盖率和分类语义易混 | P1 引句、章节、用途、立场与来源分列 | 人工校准的本地论断与反证检索 | 原样例分别显示 19 篇、25 条、0 条已分类。另取 60 条双人裁决样本，报告逐类精确率与弃判率，无语境强判为 0 | S2（E15）用全未判、一条支持、全判零支持验分母（H10）。S3 用 E27 核工具返回的语境与分母，E29 汇总 60 条裁决样本 |
| 8. 趋势与盲区 | OpenAlex、Dimensions | 无法独立复算每格，宿主回答越窗 | P0 校验时间窗。P1 给出分母、匹配口径与缺失原因 | 从盲区创建订阅，跟踪证据补足 | 同一数据快照抽 12 格，外部和本地计数 12/12 可复算。断网格不显示为真实零。越窗年份为 0 | S1（E09）用固定年份核工具和答复。S2（E14）区分缺测与真零。S3（E27、E29）同快照复算 12 格 |
| 9. 跨篇对话与宿主 | Google NotebookLM、Anara、Scite MCP | 冷启动漏检、范围排除及工具转述缺对照 | P0 区分索引状态，绑定来源与时间窗。P1 四工具对照库 | DSH 只读复用经人工复核的本地材料 | 设 2 篇选中、1 篇排除，10 问中越界引用为 0。已知页、主题表、反引数、年份四组答案均可从工具结果回查 | S1（E08–E10）核排除篇、冷索引及年份。S2（E14、E15）补齐缺测与分类分母。S3（E27）核十问及四工具 |
| 10. 浏览器采集与生词 | Zotero Connector、Readwise Reader、沉浸式翻译 | 静默保存已证，真实站点及失败恢复缺证 | P1 原页回执、重复识别、断连重试、词句回源 | 跨站例句沉淀为可控的本地课题词表 | Chrome、Edge 各测登录 HTML、arXiv 摘要、直链 PDF、断连重试四条路径。成功项可重开，失败无假成功，静默操作保留标签与滚动位置 | S3（E28、E29）验双浏览器各四条路径、结果回执与滚动位置 |

## 5. 公开一手竞品资料核验索引（External Primary-Source Verification Index）

竞品资料核验记录日期为 **2026-11-29**。打开各行链接后查找列出的原文关键词。对 PDF，页码按阅读器从 1 起计。论文原文用于核作者、单位、对象与图页。厂商文档用于核功能定义、适用范围及数据口径。

| 模块 | 原页检索关键词与复核对象 | 公开一手资料 |
|---|---|---|
| 1 · 精读与翻译 | arXiv 摘要查 `Woosuk Kwon`、`v1`，HTML 查 `Figure 13`。中文概览查 `30.42` 和 `[p11]`，与 PDF 第 10 页柱值、第 11 页讨论对照。沉浸式翻译查 `non-scanned`（文字 PDF 的适用范围）、`pitch`（音乐与棒球术语表）。 | [arXiv 摘要](https://arxiv.org/abs/2309.06180) · [HTML](https://arxiv.org/html/2309.06180v1) · [PDF](https://arxiv.org/pdf/2309.06180) · [图页](https://arxiv.org/pdf/2309.06180#page=10) · [讨论页](https://arxiv.org/pdf/2309.06180#page=11) · [alphaXiv 中文](https://www.alphaxiv.org/zh/abs/2309.06180) · [英文](https://www.alphaxiv.org/abs/2309.06180) · [PDF 翻译](https://immersivetranslate.com/en/docs/features/pdf/) · [术语](https://immersivetranslate.com/en/docs/advanced/) |
| 2 · 标注与笔记 | Zotero 查 `Viewing an Annotation in Context`。LiquidText 查 `find original source`、`distant pages`。Hypothesis 查 `Share` 和 `Private Groups`，分别核定位与接收人可见性。 | [Zotero](https://www.zotero.org/support/pdf_reader) · [LiquidText 开发者说明](https://apps.apple.com/us/app/liquidtext/id922765270) · [Hypothesis 批注链接](https://web.hypothes.is/help/overview-of-the-hypothesis-system/) · [组权限](https://web.hypothes.is/help/who-can-see-my-annotations-in-the-web-app/) |
| 3 · 资料库 | Zotero 查 `Merging Duplicates` 核合并字段、集合与标签。Paperpile 查 `Export selected references` 核选区导出。补测输入可用题名 `Attention Is All You Need` 和 `FlashAttention` 辨认。 | [Zotero 合并](https://www.zotero.org/support/duplicate_detection) · [Paperpile 导出](https://paperpile.com/h/export-library-data/) · [arXiv 摘要样本](https://arxiv.org/abs/1706.03762) · [PDF 样本](https://arxiv.org/pdf/2205.14135) |
| 4 · 深搜与订阅 | Undermind 白皮书第 2 页查 `Relevance classification`、`Adaptation and exploration`，再看如何根据新增相关论文的速率估计完整度。Semantic Scholar FAQ 查 `Research Feeds`、`not relevant`、`refreshed daily`。 | [Undermind 白皮书](https://www.undermind.ai/whitepaper.pdf#page=2) · [Semantic Scholar FAQ](https://webflow.semanticscholar.org/faq) |
| 5 · 筛选与矩阵 | Elicit 查 `Data Extraction` 看试列与支撑引句。Covidence 查 `Maybe` 的初筛去向、`consensus column` 的冲突裁决与导出。 | [Elicit 工作流](https://support.elicit.com/en/articles/14759154-systematic-reviews-in-elicit) · [Covidence 初筛](https://support.covidence.org/en/help/voting-maybe) · [提取共识](https://support.covidence.org/en/help/comparison-and-consensus) |
| 6 · 引文图谱 | ResearchRabbit 查 `Cites`、`References` 与 `Similar`，区分直接引用与共同被引。Litmaps 查 `Similar Text` 的题名、摘要依据。 | [ResearchRabbit 引用方向](https://learn.researchrabbit.ai/en/articles/12454547-how-to-explore-a-paper-s-citations-later-work-in-researchrabbit) · [Similar](https://learn.researchrabbit.ai/en/articles/12454538-how-to-find-similar-papers-in-researchrabbit) · [Litmaps 算法](https://docs.litmaps.com/en/articles/9029858-search-algorithms-in-litmaps) |
| 7 · 引用立场 | Scite 查 `Smart Citations` 及示例 PDF 的 `Section`。Semantic Scholar FAQ 分别查 `What is Citation Intent?` 与 `What are Highly Influential Citations?`。 | [Scite 分类定义](https://scite.ai/blog/the-proceedings-of-the-national-academy-of-sciences-and-scite-partner-to-launch-smart-citations) · [示例报告](https://cdn.scite.ai/sample_files/scite_pdf_analysis_example.pdf) · [Semantic Scholar FAQ](https://webflow.semanticscholar.org/faq) |
| 8 · 趋势与盲区 | OpenAlex 查 `meta.count` 与 `meta.groups_count`，区分匹配实体数与当前页的分组数。Dimensions 查 `Show years`、`Table`。此次文档核查未取得独立实时计数，本品热图仍需快照复算。 | [OpenAlex 分组](https://help.openalex.org/api/grouping/) · [Dimensions 趋势视图](https://help.dimensions.ai/en/articles/9778241) |
| 9 · 对话与宿主 | Google 帮助页查 `sources`、`citations`，核选择来源、查看引句、保存笔记。Anara 查 `external sources`。Scite MCP 查 `citation_graph` 与 `section`。 | [Google 来源与引文](https://support.google.com/gemininotebook/answer/16179559?hl=en) · [Anara 文件夹对话](https://docs.anara.com/guides/chat) · [Scite MCP](https://scite.ai/blog/citation-surfing-scite-mcp) |
| 10 · 扩展与生词 | Zotero 查 `Multiple Results`。Readwise 查 `alt + R`、`Number of highlights`。沉浸式翻译查 `Shift`，核多项采集、页面反馈与临时翻译手势。 | [Zotero Connector](https://www.zotero.org/support/adding_items_to_zotero) · [Readwise Reader](https://docs.readwise.io/reader/docs/saving-content) · [沉浸式悬停翻译](https://immersivetranslate.com/en/docs/features/hover/) |
