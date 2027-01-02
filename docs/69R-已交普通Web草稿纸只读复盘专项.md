# 69R 已交普通 Web 草稿纸的只读复盘专项

2027-01-01，基线 `a546b99a81be85702c5f5b4ca5705a9f57d47d24`。docs65 §4.3 规定草稿按题保存且复盘只读。本批先做源级核对，确认能利用既有冻结的普通 Web 答案字段，无需新增私有草稿存储或传输合同。

- 既有真实源路径：普通 Web `LearningExam` 草稿仅存 `ExamResponse.scratch`，`persistExamDraft` 已保存该值；交卷 `learning-session.ts` 以 `normalizedSubmissionResponse` 生成每题 `answerStateJson`（数值填空也保留其它字段），`saveSubmittedRecord` 按当前账号/recordGid 克隆已交逐题记录，普通中心 push 已沿既有答案 JSON 传输，`RecordStore.ApplyAnswer`/`ToDto` 已原样保留该字段，`normalizeLearningAnswer` 已返回逐题答案状态。判分只读取既有正式答案结构，不读取 scratch。本批没有改变任何上述生产数据路线。
- 新功能仅从当前已授权、已载入的普通 Web 已交记录，精确 recordGid/session、纸卷范围、正常题卷练习/考试、明确 `web-local-v1` 生产标记、题GID与位置唯一匹配、逐题真实 `hasSnapshot` 且无私有原稿的 `answerState.scratch` 读取。缺字段、旧/模糊、当前题库、未完成、严格申论/数学、私有纸质卷、来源标记不符或重复、已被后续服务端版本替换的旧来源均不展示；本地已有原文但无可信快照标记也不补推。不存在新查询缓存、输入草稿/本地存储回退、追加上传或修改评分/记录。
- 已有合法普通草稿以“草稿纸（不计分）”折叠显示，纯文本原样保留空格、换行，不解析HTML；只有合法现有答案状态结构及100,000字符内非空草稿显示，超限或坏数据安全省略，不自动截断/迁移真实数据。Android笔迹已有独立记录绑定，当前 `AnswerState` 没有普通Web scratch 字段，未新增跨端草稿映射或历史推断。
- 实际定向 Web 2 文件12/12，既有记录返回对象/序列化字符串、真实 LearningReport 默认折叠及纯文本、原答案/得分不变、未交/私有/严格/缺快照/歧义/旧来源/坏数据隐藏；TypeScript 编译通过。合成数据测试，无真实个人草稿读取，无服务/数据库/传输新测试；不宣称所有旧本地或Android草稿可复盘，也未进行全量109视觉。
- 独立候选不合并、不推送，未触正式8787、真实记录、MuMu0、V2.X、付费AI。