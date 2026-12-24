# 抓取原始资料归档（capture）

2026-12-17 抓取粉笔 Android 官方客户端 6.19.6 时留下的**原始过程资料**：全量过程截图、抓取脚本、控件/窗口转储、APK 静态分析文本。

- 面向阅读与验收的**精选证据**（67 张，编号 D01–D67）在 [`../shots/`](../shots/)；本目录是其上游原始资料，供复核尺寸/文案/资源名时回查。
- 文档入口：[功能复刻文档](../功能复刻文档.md) · [功能设计稿](../功能设计稿.md) · [需求文档](../需求文档.md) · [待确认事项](../待确认事项.md)

## 目录结构

| 路径 | 数量 | 内容 |
|---|---|---|
| `raw-shots/batch1-xingce/` | 87 | 首轮抓取（横屏 1920×1080）：首页 / 练习 tab / 行测答题全过程（做题、单题、更多面板、字号、夜间、手写、答题卡、交卷确认、练习报告、全部解析、错题解析、笔记、资料分析弹出分屏、申论片段、判断推理、自定义刷题、背题即时判分、事考公基、综应）。文件为纯数字前缀 `00`–`99` |
| `raw-shots/batch2-gongji-zongying/` | 57 | 二轮抓取（横屏）：申论整卷（背题模式打开，本期仅作观察）、判断推理第二轮、自定义刷题 / 背题模式、切换考试与事考入口、公基模块与试卷答题、综应写答案与会员拦截。前缀 `100`–`156` |
| `raw-shots/batch3-mock-q10/` | 57 | 130 题模考实测（2027 国考第四十季地市级）：`q10_*` 为答题、提前交卷、模考报告多模块展开、按章答题卡、错题解析定位；`pd_*` 为判断推理连续抓取（含 `pd_sheet.png` 拼图） |
| `raw-shots/batch4-portrait-q3/` | 23 | 手机竖屏 900×1600 实测（Q3）：答题页、答题卡、资料分析上下分区、申论片段与作答面板、软键盘弹起/收起、输入法排查过程（`q3_17`/`q3_18`） |
| `raw-shots/misc/` | 4 | `final_sheet.jpg`（首轮截图总览拼图）、`cand_sheet.png`（候选截图拼图）、`d02_icons.png`（选中态图标裁剪）、`q50_exam_stats.png`（统计区裁剪） |
| `manifest.csv` | 228 行 | 原始截图清单：批次 / 文件名 / 字节数 |
| `scripts/` | 4 | `helper.py`、`answer_all.py`、`scan_types.py`（uiautomator2 驱动与控件树导出）、`q10_sections.json`（模考题号→章节目录） |
| `ui-dumps/` | 5 | `win.txt`–`win4.txt`：竖屏各状态下 `dumpsys window windows` 原始输出（窗口 `Requested w/h`、`adjustResize`、输入法窗口高度为 0 的现场）；`ui_do.xml`：首轮答题页控件树 XML |
| `apk-analysis/` | 47 | 官方 APK 的 `aapt2` 文本转储：`manifest.txt`（AndroidManifest xmltree：`versionName 6.19.6` / `versionCode 6190600` / `targetSdk 36`，含各 Activity 的 `screenOrientation` 与 `windowSoftInputMode`）、`strings.txt`（29558 条字符串池）、`resdump.txt`（资源表）、`dump_*.txt`（42 份关键布局的 xmltree：`question_*` / `solution_*` / `exercise_*` / `report_*` 等） |

## 脚本说明（原机器硬编码路径，复用时按需修改）

| 脚本 | 作用 |
|---|---|
| `scripts/helper.py` | 连接 `emulator-5554`：`dump` 打印可点击/含文本节点及 bounds，`shot <path>` 截图。所有控件坐标与文本的取数入口 |
| `scripts/answer_all.py` | 首轮（`127.0.0.1:16384`）自动答完 15 题的流程脚本：开答题卡 → 点题号 → 点首个选项 |
| `scripts/scan_types.py` | 逐页下滑读取 `question_type` 标签，记录题号→题型；非「单选题」时截图留证 |
| `apk-analysis/decode.py` / `decodefile.py` | 解析 `aapt2 dump resources`（`resdump.txt`）或对布局 xml 执行 `aapt2 dump xmltree --file <path> fenbi.apk`，输出可读的布局属性树 |

## 未入库项与复现

- **`fenbi.apk`（211 MB，官方安装包）未入库**。来源：<https://www.fenbi.com/page/download>；样本 SHA-256 `48e6229b69cd22d0a8dcd1185ffb7647f58df357b588d435d0e9b537acce44e6`。`apk-analysis/` 全部文本均由该 APK 用 `E:/android-sdk/build-tools/35.0.0/aapt2.exe` 生成，需要时重新下载同版本后执行 `decodefile.py` / `decode.py` 即可复原。
- 截图规格：原始像素尺寸（横屏 1920×1080@280dpi；竖屏 900×1600@320dpi），未压缩、未修改。
- 竖屏键盘态：MuMu 内置输入法 `nemu-vinput-pack` 在该实例请求窗口高度为 0 不出键盘（见 `ui-dumps/win*.txt`），D67 / `q3_20`–`q3_22` 为临时安装开源 Simple Keyboard 验证；测后已卸载并还原为搜狗输入法。
