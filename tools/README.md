# 工具目录

| 路径 | 用途 |
|---|---|
| contracts/ | 三端共享契约、JSON 向量及单测 |
| qbank-mcp/ | 旧独立 MCP 封装兼容，中心服务原生 /mcp 为推荐入口 |
| rendering/ | RaTeX / Typst 与字体资产下载、校验 |
| package/ | 发布目录和运行时组装脚本 |
| make_samples.js | 示例卷重建 |
| *.cs、mindmap/、qbank/、rescue/ | 专项数据生成、OCR、词库或旧数据修复；部分为历史工具，执行前核对输入输出，不直接对正式库运行 |

不提交临时产物、测试令牌、密码或媒体缓存。根部结构检查：`node tools/check-project-layout.mjs`。
