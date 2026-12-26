# M0 · 合成材料与 A4 对折排版原型

本目录只包含技术探针，不是 M6 业务实现，不启动服务、不接触任何题库、账号或用户数据，也不写入源数据库。

## Windows 实测步骤

先构建桌面端并确保打包的 `QBank.Rendering.dll`、`rendering/bin/typst.exe`、`render-svg.exe`、两份 `NotoSansSC` 字体齐全。检查本机 `dotnet`、`pdfinfo`、`pdftotext` 命令；如已安装 `pdftoppm` 会额外导出栅格预览。运行：

```powershell
.\tools\experiments\study-render-m0\verify.ps1 -DesktopOutput <桌面构建输出目录>
```

脚本复制探针到唯一临时目录，执行已有 `TypstPaperRenderer` 和 RaTeX、生成独立对折样本并检查 PDF 文本、A4 尺寸、逐页 SVG 坐标；输出目录包含 PDF、SVG、合成源数据与日志。这些输出不会进入学习同步与备份。

## 边界

- 合成两份来源的问题仅组装为内存 `PaperSource` 供底层渲染器验证，没有在数据库中伪造跨卷试卷。检查 52 行跨页表格、13 段文本、3 道题、图片与公式，答题版答案文本不泄露。
- 对折用固定合成 JSON 包含 15 普通行和预拆分的第 16 组（四段），验证同一页左右行组、A4 折线 105mm、上下边距 18mm、16mm 中缝。不包含超长内容自动分段算法、正式打印对折及三端联合验收。
- 暂缺 Typst 的情形只在独立对象上验证 `RENDERER_UNAVAILABLE`，不移除真实安装资源。
- 不包含 M6 的跨卷来源权限、修订校验、导出作业 API、材料指纹合并、真实设备系统打印。
