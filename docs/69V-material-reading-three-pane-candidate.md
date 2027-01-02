# 69V 编辑工作台宽屏材料阅读三栏（独立候选）

- 原冻结 a2f8eef37df1f9baaefa95e8d61e9ca8fb01661f、原 109 证据 CSV SHA256 BC379CCD23F8E7698FABD0BF64EDF5318898BDAEBA8B41C34D66B4A751FA864F 保持原样；严格验收仍 0/109、0/218。
- 本候选基于已验收的 69U 7b064f15da487211a623ee0e2e405f7d282dfd66；源码+测试 commit 12f176a250d6161784f84cfe699465affa1e39cd，tree 4b6792cdb1c59648b0dfaff566cdb836088e7003。独立分支 work/material-reading-three-pane-20270102，未合并主分支、未推送、未发布或部署。

## 真实设计差异与实现

冻结内容投影 -78/-79/-80 的真实阅读/分屏在两主题共6张稳定截图中核实：-78 现有阅读实际是目录被材料替代的双栏；-79 QTextField 分屏保留全部五行原表；-80 真实材料分屏保留两组、12题，材料组位于首屏以下。模板独立材料索引、章节、完整外层 viewport/字体并不等同，不能伪造或判为严格像素通过。原冻结6图归档 Library libfile_fde3_f-d9b67ecdf9288191a8e7b6e59ac296e1_3ff19058bffc8191853cb2dd5fdfac3b，SHA256 2BBD58959642D32648F8FDA5B2CFD2539FF34ADFEF076F9DB6B702E1BEC812B9。

本候选仅处理 -78 布局：实际编辑容器 ≥1120 时，阅读材料同时保留目录、只读材料、题目编辑；230px 目录、至少 270px 材料、12px 分隔、至少 420px 编辑。原 901–1119 双栏、≤900 互斥 overlay 保持，按 ResizeObserver 的实际容器宽度及界面缩放响应，不把外部 viewport 当容器。分隔宽度使用独立 material-reading-three-pane UI preference；旧 splitter 默认宽度、约束和 key 不变。保留题卡/材料组件稳定 key、现有题选择/材料组滚动逻辑、完整题目字段和表格，不改字体、权限、评分、历史或章节。

## 实际验收

- Vitest 三文件 60/60，TypeScript noEmit exit0（无 stdout），生产 Vite 668 模块 exit0；原组件覆盖 130% 缩放拖动、取消恢复、键盘上下限、独立 key、组件非零 scrollTop=42 保留及无材料题关闭阅读。
- 实际 Edge light/dark，各自 fresh 6卷42题未发布合成草稿、独立 Kestrel。真实 viewport1179/实际容器1155 三栏，初始材料宽462；实际键盘 Home270、End493、ArrowRight286、指针拖40→326；真实容器1120三栏、1119/901旧双栏、900旧 overlay、390 viewport/366容器旧 overlay，回1155恢复326。文本焦点全断点保留，实际目录选择同材料第2题仍保留阅读。
- 原5行表格，包括标题行与4数据行，完整显示，不裁剪或重写。短原始合成材料真实滚动值为0（未溢出），因此真实验收只证明0保持；非零42证明来自组件测试，非实际设备滚动。
- 两主题各7真实PNG共14。每主题回读原6卷 DTO/6 contentHash 全部相等、两个新草稿仍未发布、records 0→0、无 business draft。实际仅登录和3次此独立 UI preference POST；无其它业务写、外网或运行时异常。
- 浅色功能全过后首次自然关闭超时（12个同本次profile进程），精确profile/exe/CreationDate确认本人后仅关闭本次9个剩余进程，最终服务 PID33992/53048无监听、ownEdge0，原失败及后续关停证据保留。暗色实际CDP Browser.close 后自然成功，PID4812/53884退出，spawn13804退出，naturalRemaining0/ownedEdge0/listeners0/closedPids=[]。

## 归档及未验范围

Library libfile_fde3_f-6d6e868c483481918c53d3a9b34bea64_3ff19058bffc8191853cb2dd5fdfac3b，three-pane-candidate-dual-theme-complete.zip，1205244 字节、20项（内嵌浅色完整归档）；SHA256 58E12E9D7EB13BE201DDD8E0E873A69919954DB97DF4D6407B326E20C8946A3F。仅合成截图、精确源/资产清单、测试和真实交互/API/关闭证据，不含数据库、profile、账号凭据。未宣称逐像素通过、未测正式数据或设备，未重复全量 Web/Android/服务端回归。