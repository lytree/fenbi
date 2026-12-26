# 第六阶段 P0 · 空间场景离线风险验证

这是**独立测试样机**，不是正式学习端页面，也不表示 G1/G2/G3/G4 已经交付。实验目录中的五个静态文件只由 Android instrumented-test assets 打包，主 APK、Web 正式包和桌面正式包均不带合成样机入口。材料找数专项暂缓。

- `assets/visual-review-p0/scene.js`：v1 正方体展开图的无外部依赖语义校验与确定性变换。六面、树形铰链、无循环/重复面、完整折叠后 8 个顶点和 12 条双邻接边。方向箭头在面局部坐标中随折叠旋转，无镜像替代。版本不匹配、外部资源或未支持场景拒绝。
- `fixture.js`：原创合成六面与内生方向符号，不读取题库、个人作答或第三方图片。
- `index.html`、`player.js`、`player.css`：原生 SVG 正交投影实验，触摸、鼠标、键盘、折叠进度、选面、观察角度与复位。不启动产品服务，不写入答案、成绩、墨迹或浏览器业务存储；CSP 禁止网络、任意脚本与外部资源。不提供加载真实题目、GLB/OBJ、任意纹理、编辑发布或 DB 同步能力。
- `canReviewVisual` 是**纯规则原型**：可修改答案时拒绝、普通及专项已锁定才允许、整卷已交卷才允许。正式生产入口仍需宿主和服务端同时校验所有者、真实会话状态、场景及题目版本；不能单凭客户端布尔值授权。
- `transformPoint` 是归一化原图裁剪/翻转/90度旋转数学基线，不构成 G1 原图工具 UI。完整 G1 还需真实题图输入、叠加、描线、撤销重做和生产锁定入口。

## 固定验收方式

从仓库根目录运行（均仅使用合成样例）：

```powershell
node tools/contracts/tests/visual-scene-p0.test.mjs
node tools/qa/visual-review-p0-edge.mjs
dotnet run --project tests/QBank.Desktop.VisualReviewP0.Tests -- tools/experiments/visual-review-p0/assets/visual-review-p0
```

Edge 验收为独立临时 profile 的真实 headless Edge；桌面验收为 offscreen WinForms + 真实 WebView2，并非产品桌面学习端入口。两者实际执行鼠标、折叠、选面、复位、30 秒连续更新与 20 次卸载/重开，证据与性能记录放独立临时目录。外部资源请求必须为零。

Android 使用独立测试包 `com.lytree.qbank.bankqa` + 仪测 APK，明确参数 `visualP0=true` 才能执行 `com.lytree.qbank.VisualSceneP0EvidenceTest`，禁止普通正式包运行。测试不创建试卷、作答或成绩。Android 主 APK 的 `assets/visual-review-p0/` 必须为零文件，仪测 APK 必须包含全部五个资源。只在测试设备上安装和启动。

本轮风险验证使用 SVG 投影（真实矢量渲染而非 WebGL/Three.js）；六面合成例的首开和 FPS 只适合评估这条最小路径。下一阶段需带受控图片纹理检验、更复杂模型、通用几何核、低端真机、实际业务入口、真实版号及持久化/同步/成绩不变的联合验收。
