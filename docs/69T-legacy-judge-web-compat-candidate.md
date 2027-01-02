# 旧版 judge 判断题 Web 语义兼容（独立候选）
基线 a2f8eef37df1f9baaefa95e8d61e9ca8fb01661f；功能/测试候选 1cf16d1756148ee3b4a7b717ca264abcc9cdbb39（tree 1cf07c6f4cde63f69138239344bf93de8218e582）。本记录未合并 V1.X、未发布、未替换服务。
- 只在前端判分语义、自动判分、题型标签及判断选项符号中令 judge 与 truefalse 同义。原始类型、序列化、快照/私有指纹、已形成历史成绩不变；不改服务端、Android 或历史重算。
- 四个定向 Vitest 文件真实 73/73；TypeScript、生产 Vite 668 模块/106 资产构建通过。初次 67/69 是新增即时反馈测试未显式使用即时反馈配置；保留旧测试记录，另加默认确认后反馈及 truefalse 对照。
- 旧合成 raw judge A/A 实际 Web 自评 0/2、correct=false；原历史指纹 d541c81eb3d77ceb20302d33a82a016c10e6b7decc040bb6b76c3e395c870108。此前五题导航未到可操作状态；单题第一次复验因 QA 动态正则转义导致复合等待恒假，没有提交，也不能证明持续禁用。
- 独立新合成单题（明确原始 judge，A/B，标准 A，2 分）通过真实 API 发布、真实 Edge 进入唯一题、自然加载完成后真实 pointer 选择 A、真实提交与复盘。六次实际采样显示首次暂态禁用、第四次正常启用，无删除 DOM 锁定或注入应用状态。
- 新记录 web-web-90468872-444b-4247-b609-b6bc26afa83c，原始 type judge、A、correct=true、2/2，快照指纹 1942dcc9caf2a11de90b66f0281503ff7881dae6f80bd7e6357d3412e6f81c05；旧记录 before/after 同字段完全一致，仍 0/2 且原指纹不变。
- 真实两张答题/复盘截图、零 JS 异常与外部网络请求，独立服务 PID 35072 / port 56700 与 Edge 已退出。仅合成测试，不接正式服务、数据或付费 AI。
- QA 无秘密证据 ZIP SHA256 C67DAEDE107B2A2840D9D48087685913A4C0859C49A8632AF0744A87FCA204C8（31 项；保留前两次失败与本次成功）；73/73 及 TypeScript/构建候选证据 SHA256 9966FE400784E17281CC3FA90AE7CB689DA62FB3156FE784F3C33A127C12B135。
- 不计为 109 个视图严格逐像素通过。原 docs/64-fenbi-109-evidence.csv SHA256 BC379CCD23F8E7698FABD0BF64EDF5318898BDAEBA8B41C34D66B4A751FA864F 不变。
