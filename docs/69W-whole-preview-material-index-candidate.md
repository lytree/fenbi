# 69W 独立整卷预览材料索引（独立候选）

原冻结 a2f8eef37df1f9baaefa95e8d61e9ca8fb01661f、原 109 CSV SHA256 BC379CCD23F8E7698FABD0BF64EDF5318898BDAEBA8B41C34D66B4A751FA864F 保持；严格验收仍 0/109、0/218。候选基于 69V 0ac6143461382e88ce5f7d910ba65c06fb369fbb；源码+测试 47d8182ecd5a2ba8fd6c150b6aa313e57ea4b6d9，tree bae745056217eb108a6335cf3498c6bcffdfe622，独立 work/whole-preview-material-index-20270102。未合并 V1.X、未推送、未发布或替换。

## 真实差异与范围

原冻结 -80 材料分屏保留两组、12题，但首屏下方实际 y1264、1984，用户没有独立材料索引。仅 standalone 整卷预览且材料分屏开启时，按实际启用题、现有 chaptersOf 和章内 groupsOf 生成真实材料范围及摘要；禁用题不纳入，不造原型未知章节，不改题目、材料、评分、权限、历史或正式版规则。实际宽度 ≥1120 时左 220px sticky 索引、右侧保留至少 888px；窄屏紧凑索引默认收起，可展开后选择材料。复用独立 previewFocus/scrollToCard，重复选择亦定位该组首题，原底部题号导航、原普通单列及其它预览入口保留。完整原表格和所有题不裁剪。

## 实测

- Vitest 5文件 81/81（首轮 80/81，唯一旧 paperpane 正式版测试夹具没有同一 serverGid 的真实发布状态，69U 正确隐藏；仅补 locked publishBase 4行，原 href/rel/Esc/不发布断言不变，原失败日志保留）。TypeScript noEmit exit0、无 stdout；Vite668模块构建 exit0。
- 独立 fresh 合成 6卷42题，实际 -80 的专属未发布12题卷包含真实第5–9题及10–12题两材料组。浅、深真实 viewport1179 对应 wrapper1129，左 sticky 索引/右正文、真实原材料第一组表全部5行；索引点击第1组实际 scrollTop 1113/1109 且首题q5聚焦；真实上滚超过100后重复点击恢复约1120，点第2组实际 1800/1804 并聚焦q10。完整12题、底部导航、真实材料和原章一直保留。
- 实际容器1120保持左索引，1119紧凑折叠；390 viewport 对应容器356，可展开点首材料，实际滚动1237/1225至q5并收起。返回宽屏、关闭预览，原编辑第1题仍聚焦，未改变编辑选题或稿件。
- 每主题实际服务端回读全部6卷 DTO/6 contentHash 完全一致，两个草稿均未发布，records 0→0；浏览器唯一 POST 为合成登录，无业务写、外网或 JS 异常。未点击正式外链。
- 实际每主题10 PNG，共20：每主题首张参考尺寸1179×1006双捕捉 hash 稳定；其余18张交互截图是各状态单次真实采集，不声称逐张已双hash。原模板完整 viewport/font/章节及渲染并非同态，严格像素验收未通过。
- 两次 CDP Browser.close 后自然关闭，浅 PID20388 / 51138、深 PID16228 / 54057 均退出、监听0、naturalRemaining0、ownedEdge0、closedPids=[]；无真实用户、正式8787、设备或真实题库历史操作。

## 证据

Library libfile_fde3_f-6f40574de39881918c17cb58d79ba20e_3ff19058bffc8191853cb2dd5fdfac3b，whole-preview-material-index-dual-theme.zip，1753693 字节、48项；SHA256 F66B99D344013A62B47985A9EB8C0064077C37FC02F9DFE04C98199A3B5D38C5。含真实两主题原图/交互几何及非零滚动、API只读证明、关停、首轮失败及已通过测试/构建、精确源及资产清单；不含数据库、profile 或账户凭据。未重复全量三端验收，未变更冻结验收状态。