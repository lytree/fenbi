# 69U 旧判断题编辑兼容及未发布草稿预览（独立候选）

- 冻结基准：a2f8eef37df1f9baaefa95e8d61e9ca8fb01661f，不改其 ref、原 109 验收 CSV（SHA256 BC379CCD23F8E7698FABD0BF64EDF5318898BDAEBA8B41C34D66B4A751FA864F）。
- 上一 Web 评分兼容候选：69be14aac352a5e2eaf0c8e95ea07ab73f8757df；此前真实旧 A/A 0 分历史不重算，新 raw judge A/A 实际 2/2。
- 本次独立源码候选：8dd5d0fb94eb42d7a15aa7e17ecea0850e14c58b，tree 73937ca035fe7416b008b5362c406cf08d0e6b60。9 个源码/测试路径。未合并 V1.X、未推送、未发布或替换正式环境。

## 真实发现及修复

1. 冻结模板精确内容投影对照中，旧 raw judge 编辑目录出现 undefined，整卷预览显示 judge。复用已有语义判断，目录、题型选项和预览显示与 truefalse 一致；不增加枚举 key 或改变原类型、序列化、快照与历史。
2. 未发布草稿曾显示“正式版”外链，属误导性 UI，不宣称为权限漏洞。仅当前同一 serverGid 的单一真实发布状态 locked/download 显示；draft、未知、缺失、不同 gid 或重复条目不显示。保持所有后端权限、原合法预览路径；本次不点击任何外链。
3. 对既有恰好 A/B 两选项的 legacy judge，启用选择和编辑。别名仅读态投影；未知原答案/非标准选项保留并警示，不在挂载时转换。用户明确选择 B 仅改 answer，明确编辑 A 文本仅改目标 option.text。canonical truefalse 与普通单选/多选保留原行为。

## 实测

- 7 个定向 Vitest 文件共 147/147；TypeScript noEmit exit 0；Vite 668 模块生产构建 exit 0，独立 QA 实际资产 103 文件。初次 146/147 的新增测试 selector “设置题型”不存在，改为真实产品 aria “作答类型”后全部通过，原失败日志保留。
- 实际 Edge + 独立 Kestrel/SQLite，合成种子 6 卷 42 题、0 records。整卷 12 题两个旧判断题实际显示“判断题”和 ✓/✗，未发布正式版链接不存在。原混合卷旧判断题 A/B 控件真实可用，A 已选择，无新增项，无打开页面自动写草稿。
- 第一次真实点击 B 成功回读答案 B、raw judge 及原选项保持，但 QA 错误预期自动保存单卷 5 题，实际是整个套卷 42 题，依法止测并保存两张真实稳定图、失败和关闭记录。
- 后续全新种子第二次实际：点击 B 后，逐项对照真实 6 份 API 来源到全部 42 个 wire question（只目标答案变），并与前次独立实际完整草稿精确匹配（除 savedAt）。再在实际 A 文本字段输入合成文本，整个完整草稿除目标 option.text 外完全相等。两次自动保存真实回读，未发布。
- 最终原 6 卷 editor DTO 全部 deepEqual，6 个 contentHash 一致，两新卷仍未发布；records 0→0；真实浏览器请求仅 login + 两次 web-state POST，无其它业务写、外网或 JS 异常。两真实截图稳定（-78、-80），不是严格像素验收；原 109 仍 0/109、0/218。
- 本次本人服务 PID 38572 退出，端口 62633 监听 0，独立 Edge 进程 0。初次失败服务 PID 32752、58148、独立 Edge 同样完全关闭。无正式 8787/PostgreSQL、真实用户、原题库历史或设备操作。

## 证据

- Library: libfile_fde3_f-499293d771048191b9d4f907f1887d8d_3ff19058bffc8191853cb2dd5fdfac3b 
- ZIP raw-editor-candidate-actual-acceptance-complete.zip，365870 字节、30 项；SHA256 17573587E9EF37E6916E08F7231CD7E6BA1B53CB4040D14D1CDB05C604FC9893。含准确源码/资产清单、两次初始失败证明、最终真实 JSON/API/两图、关停、测试及生产构建日志；不含数据库、浏览器 profile 或真实账号凭据。
- 目前未重跑 Android/桌面、全量 109 或正式版服务；合法 locked/download 仅组件合成矩阵验证。
