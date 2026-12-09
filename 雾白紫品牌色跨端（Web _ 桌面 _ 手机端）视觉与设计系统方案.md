# **雾白紫（Mist White & Violet）品牌色跨端视觉与设计系统方案**

# **一、 品牌色彩基因与设计哲学**

## **1.1 情绪与视觉定位**

"雾白紫"（Mist White & Violet / Haze Lavender）介于莫兰迪色系的低饱和克制与现代数字界面的通透呼吸感之间。

* **核心意象**：清晨薄雾笼罩的薰衣草田、磨砂玻璃后的柔光、云层透出的微暮天色。  
* **情绪关键词**：静谧（Serene）、通透（Translucent）、知性（Intellectual）、克制的高级感（Understated Luxury）。  
* **跨端核心法则**：以高明度、微带冷紫倾向的"晨雾白"作为大面积底层画布（60%），用掺入 25% 灰度的"烟霞紫"建立品牌视觉锚点（12%），辅以深邃的"暮霭深紫"承载核心信息与文字重心（5%），并通过材质透明度和微光高光（晨曦微金 3%）区分端侧交互质感。

# **二、 全局基础色板（Foundation Palette）**

## **2.1 品牌核心色与全阶色标（Brand Scale 50\~950）**

为了使工程师与设计师在跨端复杂界面中摆脱单一主色的局限，避免以生硬的黑白透明度遮罩导致色彩“发灰、发脏”，“雾白紫”构建了科学递进的 11 阶核心品牌色谱（Brand Scale）与 5 阶晨曦微金点缀色谱（Champagne Scale），严格维持色相（Hue 255°\~260°）的冷紫优雅倾向：

| 阶梯色阶 Token | 色彩名与意象 | HEX 编码 | RGB 数值 | 设计定位与推荐场景 |
| :---- | :---- | :---- | :---- | :---- |
| `violet-50` | 晨雾白 (Mist White) | `#F6F5F8` | `246, 245, 248` | 亮色模式全局默认画布底色（60% 基底），防眩光。 |
| `violet-100` | 云絮浅灰 (Cloud Lilac Light) | `#EDE9F3` | `237, 233, 243` | 桌面端侧边栏底色、嵌套卡片底色、骨架屏静止态。 |
| `violet-200` | 淡霞紫 (Pale Violet) | `#DCD7E8` | `220, 215, 232` | 幽灵按钮悬浮态、次级描边、开关关闭状态轨道。 |
| `violet-300` | 微岚紫 (Soft Haze) | `#C4B7DE` | `196, 183, 222` | 输入框 Hover 边框、弥散光晕次级过渡色。 |
| `violet-400` | 晴岚紫 (Bright Lavender) | `#B3A4DB` | `179, 164, 219` | 暗色模式品牌主色（Dark Primary），确保暗底不发灰。 |
| `violet-500` | **烟霞紫 (Haze Violet \- 核心主色)** | `#9D8EC7` | `157, 142, 199` | 亮色核心主色：主 CTA 按钮、选中指示器、品牌视觉锚点。 |
| `violet-600` | 丁香暮 (Deep Lavender) | `#8776B5` | `135, 118, 181` | 亮色主按钮 Hover 态、进度条渐变端点。 |
| `violet-700` | 远山紫 (Twilight Iris) | `#6F5FA0` | `111, 95, 160` | 亮色浅底正文强调色、文本超链接色（达到 4.5:1 对比度）。 |
| `violet-800` | 暮霭深紫 (Twilight Indigo \- 品牌重色) | `#3B3355` | `59, 51, 85` | 替代纯黑，用于一级标题、移动端高对比 CTA、全景 Toast。 |
| `violet-900` | 墨暮紫 (Midnight Violet) | `#221D33` | `34, 29, 51` | 暗色模式高层级容器（弹窗/下拉菜单）、亮色极深文字。 |
| `violet-950` | 极夜黑紫 (Abyssal Violet) | `#120F1C` | `18, 15, 28` | 手机端 OLED 暗黑主画布、暗色全屏遮罩底色。 |

### **晨曦微金点缀色阶（Champagne Accent Scale）**

用于 3% 权重内的精微质感锚点（VIP 特权、微光描边、选中勾选高光点）：

| 色阶 Token | 名称 | HEX | 定义说明 |
| :---- | :---- | :---- | :---- |
| `gold-100` | 金辉浅底 (Dawn Tint) | `#FBF6EE` | 尊享标签底色、亮色微金气泡容器 |
| `gold-300` | 柔金光 (Soft Champagne) | `#EED8B7` | 暗色模式微光高光线、金属质感过渡端点 |
| `gold-500` | **晨曦微金 (Dawn Champagne \- 核心高光)** | `#E2C89F` | 核心点缀色：徽章边框、会员星标、日期今日圆点 |
| `gold-700` | 暮金棕 (Twilight Bronze) | `#A88654` | 金色图标、描边与轮廓（图形 `3.39:1`）；**不可用于文字** |
| `gold-800` | 深金棕 (Deep Bronze) | `#8A6836` | **v1.4 新增**：亮色微金文字专用，`4.70:1`（雾白）/ `5.10:1`（纯白）/ `4.74:1`（金辉浅底） |
| `gold-900` | 深金夜 (Abyssal Bronze) | `#3D2E17` | 暗色模式 VIP 胶囊卡片底色 |

## **2.2 品牌特征光影与渐变系统（Atmosphere & Gradients）**

为打破机械灰阶与平面色块的僵硬感，“雾白紫”设计语言依托高通透微光渐变、双层柔性毛玻璃、高光描边（Rim Light）与含紫阴影，构建温润知性的数字化空间层次。

| 光影与材质类型 | 亮色模式参数 / 渐变配方 | 暗色模式参数 / 渐变配方 | 应用场景与视觉意图 |
| :---- | :---- | :---- | :---- |
| **弥散雾光渐变 (Mist Aurora)** | `linear-gradient(135deg, #F6F5F8 0%, #DCD7E8 55%, #C5B9E3 100%)` | `linear-gradient(135deg, #1B1729 0%, #251F38 60%, #3B3355 100%)` | 首屏 Hero 区域、重点活动 Banner、登录页全景氛围底图。 |
| **毛玻璃表面材质 (Frosted Glass)** | `rgba(246, 245, 248, 0.78)` \+ `backdrop-filter: blur(16px)` | `rgba(27, 23, 41, 0.82)` \+ `backdrop-filter: blur(18px)` | 悬浮导航栏、抽屉面板、弹出菜单、快捷控制中心。 |
| **微光渐变高光边 (Rim Light)** | `linear-gradient(180deg, rgba(255, 255, 255, 0.85) 0%, rgba(220, 215, 232, 0.40) 100%)` | `linear-gradient(180deg, rgba(179, 164, 219, 0.45) 0%, rgba(53, 46, 74, 0.20) 100%)` | 交互卡片外描边、悬停对话框边框，模拟自然天光漫射高光。 |
| **微光低层阴影 (Elevation Low)** | `0 2px 8px rgba(59, 51, 85, 0.05)` | `0 2px 8px rgba(0, 0, 0, 0.35)` | 静态容器卡片、输入框悬浮态、常规列表行。 |
| **微光中层阴影 (Elevation Mid)** | `0 8px 24px rgba(59, 51, 85, 0.08)` | `0 8px 24px rgba(0, 0, 0, 0.50)` | 悬浮操作浮条、下拉选择菜单、Hover 卡片浮起态。 |
| **微光高层阴影 (Elevation High)** | `0 16px 40px rgba(59, 51, 85, 0.14)` | `0 16px 40px rgba(0, 0, 0, 0.70)` | 模态对话框、全屏抽屉、全局轻量通知 Toast。 |

### **（1）环境光网格与多点弥散光晕（Ambient Mesh Gradients）**

为了在大屏 Web Hero 区域及移动端顶栏营造呼吸感，避免单一线性渐变的平板感，系统定义了多点弥散径向光波配方：

* **亮色环境光配方**：`background: radial-gradient(circle at 18% 22%, rgba(157, 142, 199, 0.18) 0%, transparent 45%), radial-gradient(circle at 82% 78%, rgba(220, 215, 232, 0.35) 0%, transparent 50%), radial-gradient(circle at 50% 50%, #F6F5F8 0%, #EDE9F3 100%);`  
* **暗色环境光配方**：`background: radial-gradient(circle at 20% 20%, rgba(179, 164, 219, 0.14) 0%, transparent 40%), radial-gradient(circle at 80% 80%, rgba(59, 51, 85, 0.40) 0%, transparent 55%), radial-gradient(circle at 50% 50%, #120F1C 0%, #1B1729 100%);`

### **（2）暗色模式专属五级实色基底海拔（Dark Mode Surface Elevation）**

解决行业内普遍采用“纯黑上叠加透明纯白（white alpha）”造成视觉雾化变脏的问题。“雾白紫”全面采用精准计算的紫阶实色（Solid Tinted Purple）定义 5 级表面海拔：

| 海拔层级 Token | 实色 HEX | 对应界面角色 | 微光边框与光学纵深规范 |
| :---- | :---- | :---- | :---- |
| `--surface-elevation-0` | `#120F1C` | 底座/全屏画布（手机端全屏基底、网页遮罩底部） | 无边框，极夜黑紫提供 OLED 像素级关断节能。 |
| `--surface-elevation-1` | `#1B1729` | 主工作区底色（Desktop / Web 主页面背景） | 低蓝光漫射紫，消除刺眼强光。 |
| `--surface-elevation-2` | `#221D33` | 侧边栏（Sidebar）、表格表头、底部导航栏 | 搭配 1px `#352E4A` 细微内侧描边。 |
| `--surface-elevation-3` | `#2A243D` | 独立卡片容器（Cards）、下拉菜单面板 | 阴影 `0 8px 24px rgba(0,0,0,0.50)` \+ 1px 细边框。 |
| `--surface-elevation-4` | `#342D4B` | 模态弹窗（Modals）、命令面板（Cmd+K）、Toast 浮层 | 顶部 1px `rgba(179, 164, 219, 0.40)` 微光高光边。 |

## **2.3 含紫中性色阶（Tinted Neutrals）**

所有中性灰均融入 2%\~4% 紫色色相偏移，确保在亮色与暗色模式下均不产生生硬的机械灰感。

| Token 名称 | 亮色模式 HEX | 暗色模式 HEX | 用途说明 |
| :---- | :---- | :---- | :---- |
| `neutral-900` | `#221D33` | `#F6F5F8` | 极深炭紫（暗色模式主背景 / 亮色模式最高对比文字） |
| `neutral-800` | `#2A2636` | `#ECE9F2` | 一级正文主色（满足 WCAG AAA 级对比度） |
| `neutral-600` | `#635D73` | `#A9A2BA` | 二级正文、副标题、辅助描述文案；浅紫底（`#EDE9F3` / `#F4F2F8`）上的辅助说明文字 |
| `neutral-500` | `#736C87` | `#938CA6` | **v1.3 新增**：雾白/纯白底上的辅助说明文字（`text-caption`、分组标题、分割线文案），`4.58:1` / `4.61:1` |
| `neutral-400` | `#A6A0B5` | `#7D7690` | 占位符（Placeholder）、禁用态文字、次要图标。**仅限 WCAG 豁免项**，必读小字须改用 `neutral-500` |
| `neutral-200` | `#E8E5F0` | `#352E4A` | 1px 极细分割线、输入框默认描边 |
| `neutral-100` | `#EFEDF4` | `#2B253E` | 嵌套容器底色、表格斑马纹、悬停底色 |

## **2.4 去荧光语义功能色（Semantic Colors）**

| 语义状态 | 亮色主色（色块/图标） | 亮色文字色 | 亮色浅底 | 暗色主色 | 暗色文字色 | 暗色深底 | 适用场景 |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| **成功 (Success)** | `#5D9685` | `#3F7163` | `#EBF3F0` | `#7BB5A3` | `#7BB5A3` | `#1F332D` | 完成提示、运行正常、校验通过 |
| **警告 (Warning)** | `#C99557` | `#8F6229` | `#F8F1E7` | `#E0B075` | `#E0B075` | `#382B1D` | 注意事项、待处理状态、临界提醒 |
| **错误 (Error)** | `#C25E70` | `#A8475B` | `#F7EAEB` | `#DE7E8F` | `#DE7E8F` | `#381E24` | 异常报错、危险操作、必填校验失败 |
| **信息 (Info)** | `#7082A6` | `#5A6C91` | `#EDF0F5` | `#8FA1C4` | `#8FA1C4` | `#212836` | 系统通知、引导提示、中性状态标签 |

> **v1.4 语义色双轨制**：语义色拆为「主色（色块/图标）」与「文字色」两套值。**凡语义色承载文字时必须使用文字色列**，主色列仅用于色块、图标、描边与图表。暗色模式主色本身已达 `5.28:1` 以上，故暗色两列同值。
>
> * 亮色文字色实测（需同时通过雾白 / 纯白 / 语义浅底三种背景）：成功 `4.96:1`、警告 `4.74:1`、错误 `4.82:1`、信息 `4.61:1`。
> * 暗色文字色实测（需同时通过画布 / 卡片 / 语义深底）：成功 `5.72:1`、警告 `6.95:1`、错误 `5.28:1`、信息 `5.67:1`。

# **三、 三端差异化落地方案（Web / 桌面端 / 手机端）**

同一套品牌色在不同屏幕尺寸、观看距离、环境光及交互方式下，需要调整**色彩面积比例、材质模糊度与对比度权重**。

## **3.1 Web 端（品牌官网、SaaS 门户、内容文档平台）**

* **视觉策略：大留白呼吸感 \+ 弥散光感背景**  
* **空间层级配比**：  
  * **全局画布**：使用晨雾白 `#F6F5F8` 铺满视口，避免刺眼纯白。  
  * **首屏 Hero 视觉**：采用品牌标志性"雾光弥散渐变"——从 `#F6F5F8` 过渡至 `#DCD7E8`，局部叠加低透明度烟霞紫光晕（`rgba(157, 142, 199, 0.18)`），营造空间纵深。  
  * **导航栏与浮层**：采用磨砂玻璃材质 `rgba(246, 245, 248, 0.78)` 配合 `backdrop-filter: blur(16px)` 与 `1px solid #E8E5F0` 底部细线。  
* **交互反馈规范**：  
  * **主按钮（Primary CTA）**：填充烟霞紫 `#9D8EC7`（文字 `#221D33`，`5.52:1`）或暮霭深紫 `#3B3355`（白字，高对比场景）；Hover 态向 `#B3A4DB` 过渡并叠加柔和投影 `0 8px 20px rgba(157, 142, 199, 0.28)`。  
  * **超链接与聚焦态**：文字链接使用 `#6F5FA0`（`5.06:1`）；键盘 Focus Ring 使用 `2px solid #6F5FA0` 实色外环并偏移 `2px`（焦点指示器需 ≥3:1，原 `rgba(157, 142, 199, 0.45)` 仅约 `1.5:1`）。

## **3.2 桌面端（Windows / macOS 原生应用、工作台、生产力软件）**

* **视觉策略：低疲劳度分层 \+ 窗口材质融合**  
* **空间层级配比**（桌面端用户长时间凝视屏幕，需压缩高饱和色面积，强化工作区与侧边栏的明度差）：  
  * **侧边导航栏（Sidebar）**：使用 `#EFEDF4`（云絮浅灰），与主工作区 `#F6F5F8` 形成克制的 4% 明度差，减少视觉割裂。  
  * **标题栏与亚克力/云母效果**：适配 macOS Vibrancy 或 Windows Mica 材质，底层透出微弱的 `#DCD7E8` 色调。  
  * **多面板与数据卡片**：卡片表面使用纯白 `#FFFFFF`（桌面端唯一允许局部使用纯白的层级），边框使用 `1px solid #E8E5F0`，让用户目光自然聚焦于核心编辑或监控区。  
* **高频交互与数据可视化**：  
  * **列表选中态**：采用 12% 透明度的烟霞紫填充 `rgba(157, 142, 199, 0.12)`，左侧搭配 `3px` 宽的 `#9D8EC7` 指示条，文字切换为 `#3B3355` 加粗。  
  * **图表与曲线色序**：主数据线 `#9D8EC7`（烟霞紫，须加 `1.5px` 描边 `#6F5FA0`）→ 对比线 `#5F7196`（碎冰蓝灰）→ 基准阈值线 `#8A6836`（暮金棕）→ 异常告警点 `#C25E70`（枯玫瑰红）。  
  * **桌面暗夜模式（Dark Mode）**：主画布 `#1B1729`（深渊紫黑），侧边栏 `#221D33`，卡片容器 `#2A243D`，主高亮色提亮至 `#B3A4DB` 以防暗底发灰。

## **3.3 手机端（iOS / Android 移动应用、小程序）**

* **视觉策略：户外高可读性 \+ 触控温润反馈**  
* **空间层级配比**（手机端屏幕小、户外强光场景多，需适当提高主色纯度与关键控件对比度）：  
  * **页面背景与卡片反转**：全局背景采用 `#F2F0F6`（略深于 Web 端的雾白），独立功能卡片使用 `#FFFFFF` 配合 `16px~20px` 大圆角，无需重阴影即可清晰区隔信息模块。  
  * **顶部导航与底部 TabBar**：背景 `rgba(246, 245, 248, 0.88)` \+ 高斯模糊 `blur(20px)`；底部选中图标使用高对比暮霭深紫 `#3B3355` 搭配烟霞紫 `#9D8EC7` 微光底托。  
* **移动端专属交互色彩**：  
  * **主行动按钮（Bottom CTA）**：v1.2 起 `#9D8EC7` 统一配深紫字 `#221D33`（`5.52:1`），户外强光下已可读，无需再为可读性牺牲品牌色。移动端核心提交/支付按钮可继续采用**暮霭深紫 `#3B3355` 配白字**（`11.73:1`）以强化操作层级，或采用渐变 `linear-gradient(135deg, #8B7AB8 0%, #6D5C9E 100%)`。  
  * **按压态（Active / Pressed）**：取消生硬的纯黑遮罩，点击瞬间叠加 `rgba(59, 51, 85, 0.08)` 的深紫微光反馈。  
  * **OLED 省电暗黑模式**：适配手机 OLED 屏幕，底层背景采用近纯黑的极夜紫 `#120F1C`，卡片层级使用 `#1E1A2B` 与 `#29243B`，主色使用柔光紫 `#B8AAE0`，兼顾省电与防眩光。

# **四、 三端设计规范对照总表**

| 设计维度 | Web 端 | 桌面端（Desktop） | 手机端（Mobile） |
| :---- | :---- | :---- | :---- |
| **主画布背景** | `#F6F5F8`（晨雾白） | `#F6F5F8`（工作区） / `#EFEDF4`（侧边栏） | `#F2F0F6`（微加深雾白，衬托白卡片） |
| **卡片容器表面** | `rgba(255,255,255,0.75)` 毛玻璃 | `#FFFFFF` \+ `1px solid #E8E5F0` | `#FFFFFF` 大圆角卡片（无重边框） |
| **主按钮（CTA）** | `#9D8EC7`（烟霞紫） | `#9D8EC7`（常规） / `#3B3355`（强调） | `#3B3355`（暮霭深紫，保障强光可读） |
| **模糊层（Blur）** | `blur(16px)` | 系统级 Mica / Vibrancy \+ `blur(12px)` | `blur(20px)`（适配状态栏与悬浮底栏） |
| **暗色模式基底** | `#221D33`（暮霭星空紫） | `#1B1729`（低蓝光护眼深紫） | `#120F1C`（OLED 极夜深紫） |
| **核心交互节奏** | 悬停光晕（Hover Glow）+ 渐变过渡 | 精准选中条（Active Bar）+ 键盘焦点环 | 按压微光（Touch Ripple）+ 触感反馈 |

# **五、 工程化设计令牌（Design Tokens / CSS Variables）**

以下标准 CSS 变量可直接用于跨端前端工程（Web / Electron / Tauri / React Native / Avalonia 等样式映射）：

```
:root {
  /* === 品牌色 10 阶完整色标 Brand Scale 50~950 === */
  --color-violet-50: #F6F5F8;
  --color-violet-100: #EDE9F3;
  --color-violet-200: #DCD7E8;
  --color-violet-300: #C4B7DE;
  --color-violet-400: #B3A4DB;
  --color-violet-500: #9D8EC7;       /* 亮色核心品牌主色 */
  --color-violet-600: #8776B5;
  --color-violet-700: #6F5FA0;
  --color-violet-800: #3B3355;       /* 暮霭深紫 */
  --color-violet-900: #221D33;
  --color-violet-950: #120F1C;       /* OLED 极夜黑紫 */

  /* === 晨曦微金点缀色阶 Champagne Scale === */
  --color-gold-100: #FBF6EE;
  --color-gold-300: #EED8B7;
  --color-gold-500: #E2C89F;         /* 晨曦微金核心点缀 */
  --color-gold-700: #A88654;         /* 图标/描边（图形 3.39:1），不可用于文字 */
  --color-gold-800: #8A6836;         /* v1.4 新增：亮色微金文字专用，4.70:1 */
  --color-gold-900: #3D2E17;

  /* === 表面海拔与容器 Surface Elevation === */
  --surface-elevation-0: #F6F5F8;
  --surface-elevation-1: #FFFFFF;
  --surface-elevation-2: #EDE9F3;
  --surface-elevation-3: #FFFFFF;
  --surface-elevation-4: #FFFFFF;
  --surface-glass: rgba(246, 245, 248, 0.78);
  --surface-backdrop: rgba(27, 23, 41, 0.45);

  /* === 边框与描边 Borders === */
  --border-subtle: #E8E5F0;
  --border-hover: #C4B7DE;
  --border-focus: #6F5FA0;          /* v1.4：原 #9D8EC7 仅 2.71:1，焦点指示器需 >=3:1 */
  --focus-ring-offset: 2px;

  /* === 文字层级 Typography === */
  --text-primary: #2A2636;
  --text-secondary: #635D73;
  --text-tertiary: #736C87;       /* v1.3 P0：辅助说明文字，4.58:1（勿用 --text-muted 承载必读小字） */
  --text-muted: #A6A0B5;          /* 占位符、禁用态文字（WCAG 豁免项） */
  --text-disabled: #C2BDD0;
  --text-on-brand: #221D33;        /* 方案A：品牌紫底上的文字（v1.2 由 #FFFFFF 修订，5.52:1） */
  --text-on-deep: #FFFFFF;         /* 暮霭深紫底上的文字（11.73:1） */

  /* === 语义功能色 Semantic（v1.4 双轨制：主色用于色块/图标，-text 用于文字） === */
  --color-success: #5D9685;
  --color-success-text: #3F7163;    /* 4.96:1 通过雾白/纯白/浅底三种背景 */
  --color-success-bg: #EBF3F0;
  --color-warning: #C99557;
  --color-warning-text: #8F6229;    /* 4.74:1 */
  --color-warning-bg: #F8F1E7;
  --color-error: #C25E70;
  --color-error-text: #A8475B;      /* 4.82:1 */
  --color-error-bg: #F7EAEB;
  --color-info: #7082A6;
  --color-info-text: #5A6C91;       /* 4.61:1 */
  --color-info-bg: #EDF0F5;

  /* === 按钮组件令牌 Button Tokens（方案A：品牌紫底 + 深紫文字） === */
  --btn-primary-bg: #9D8EC7;             /* 5.52:1 配 --btn-primary-fg */
  --btn-primary-bg-hover: #B3A4DB;       /* 7.16:1 */
  --btn-primary-bg-active: #C4B7DE;      /* 8.65:1 逐级提亮，见 6.1 修订说明 */
  --btn-primary-fg: #221D33;
  --btn-deep-bg: #3B3355;                /* 11.73:1 配 --btn-deep-fg */
  --btn-deep-bg-hover: #4E446E;          /* 8.84:1 */
  --btn-deep-bg-active: #2A243D;         /* 14.81:1 */
  --btn-deep-fg: #FFFFFF;

  /* === 高级组件交互状态 Tokens === */
  --tab-indicator-bg: #9D8EC7;
  --segmented-thumb-bg: #FFFFFF;
  --segmented-thumb-shadow: 0 2px 6px rgba(59, 51, 85, 0.12);
  --range-calendar-selection: rgba(157, 142, 199, 0.14);
  --command-palette-bg: rgba(246, 245, 248, 0.88);
  --kbd-key-bg: #FFFFFF;
  --kbd-key-border: #DCD7E8;
  --bottom-sheet-handle: #DCD7E8;

  /* === 光影渐变与动效 Effects & Motion === */
  --gradient-mist: linear-gradient(135deg, #F6F5F8 0%, #DCD7E8 55%, #C4B7DE 100%);
  --gradient-rim-light: linear-gradient(180deg, rgba(255, 255, 255, 0.85) 0%, rgba(220, 215, 232, 0.40) 100%);
  --shadow-low: 0 2px 8px rgba(59, 51, 85, 0.05);
  --shadow-mid: 0 8px 24px rgba(59, 51, 85, 0.08);
  --shadow-high: 0 16px 40px rgba(59, 51, 85, 0.14);
  --shadow-glow: 0 8px 20px rgba(157, 142, 199, 0.25);
  --ease-mist: cubic-bezier(0.22, 1, 0.36, 1);

  /* === 字体族与排印令牌 Typography Tokens === */
  --font-sans: "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --font-mono: "JetBrains Mono", "Roboto Mono", Menlo, Monaco, Consolas, monospace;
  --font-weight-regular: 400;
  --font-weight-medium: 500;
  --font-weight-semibold: 600;
  --font-weight-bold: 700;
  --line-height-tight: 1.2;
  --line-height-normal: 1.5;
  --line-height-relaxed: 1.75;

  /* === 几何圆角令牌 Radius Tokens === */
  --radius-xs: 4px;                  /* 标签、输入框内标 */
  --radius-sm: 6px;                  /* 紧凑按钮、气泡 Tooltip */
  --radius-md: 8px;                  /* 标准按钮、输入框、下拉菜单项 */
  --radius-lg: 12px;                 /* 桌面端工作区卡片、次级弹窗 */
  --radius-xl: 16px;                 /* Web 端主卡片、浮动控制面板 */
  --radius-2xl: 20px;                /* 移动端主功能卡片、Dialog */
  --radius-3xl: 24px;                /* 底部抽屉 Bottom Sheet 顶部双圆角 */
  --radius-full: 9999px;             /* 胶囊按钮、Tab 滑块、头像 */

  /* === 空间间距令牌 Spacing Tokens (4px 基准) === */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --space-10: 40px;
  --space-12: 48px;
  --space-16: 64px;
}

[data-theme="dark"] {
  /* === 暗色模式专属五级实色海拔 === */
  --surface-elevation-0: #120F1C;       /* OLED 极夜底座 */
  --surface-elevation-1: #1B1729;       /* 主工作区画布 */
  --surface-elevation-2: #221D33;       /* 侧栏/TabBar */
  --surface-elevation-3: #2A243D;       /* 卡片容器 */
  --surface-elevation-4: #342D4B;       /* 弹窗/命令面板 */
  --surface-glass: rgba(27, 23, 41, 0.82);
  --surface-backdrop: rgba(10, 8, 16, 0.70);

  /* === 暗色边框与品牌主色 === */
  --border-subtle: #352E4A;
  --border-hover: #4D436B;
  --border-focus: #B3A4DB;
  --color-violet-500: #B3A4DB;          /* 映射为高明度晴岚紫 */

  /* === 暗色文字层级 === */
  --text-primary: #ECE9F2;
  --text-secondary: #A9A2BA;
  --text-tertiary: #938CA6;       /* v1.3 P0：暗色辅助说明文字，4.61:1 */
  --text-muted: #7D7690;          /* v1.3 P0：暗色占位符由 #6E6782 修订（3.77:1，豁免项） */
  --text-disabled: #4E4861;
  --text-on-brand: #1B1729;        /* 晴岚紫底上的文字（7.70:1） */
  --text-on-deep: #221D33;         /* 雾白底（暗色 Deep CTA）上的文字 */

  /* === 暗色语义功能色（v1.4 新增；主色本身已达 5.28:1 以上，两列同值） === */
  --color-success: #7BB5A3;
  --color-success-text: #7BB5A3;    /* 5.72:1 */
  --color-success-bg: #1F332D;
  --color-warning: #E0B075;
  --color-warning-text: #E0B075;    /* 6.95:1 */
  --color-warning-bg: #382B1D;
  --color-error: #DE7E8F;
  --color-error-text: #DE7E8F;      /* 5.28:1 */
  --color-error-bg: #381E24;
  --color-info: #8FA1C4;
  --color-info-text: #8FA1C4;       /* 5.67:1 */
  --color-info-bg: #212836;

  /* === 暗色按钮组件令牌 === */
  --btn-primary-bg: #B3A4DB;             /* 7.70:1 */
  --btn-primary-bg-hover: #C4B7E6;       /* 9.38:1 */
  --btn-primary-bg-active: #9D8EC7;      /* 5.93:1 */
  --btn-primary-fg: #1B1729;
  --btn-deep-bg: #ECE9F2;
  --btn-deep-bg-hover: #FFFFFF;
  --btn-deep-bg-active: #DCD7E8;
  --btn-deep-fg: #221D33;

  /* === 暗色组件交互状态 === */
  --tab-indicator-bg: #B3A4DB;
  --segmented-thumb-bg: #342D4B;
  --segmented-thumb-shadow: 0 2px 8px rgba(0, 0, 0, 0.45);
  --range-calendar-selection: rgba(179, 164, 219, 0.18);
  --command-palette-bg: rgba(34, 29, 51, 0.92);
  --kbd-key-bg: #2A243D;
  --kbd-key-border: #4D436B;
  --bottom-sheet-handle: #4D436B;

  /* === 暗色光影与阴影 === */
  --shadow-low: 0 2px 8px rgba(0, 0, 0, 0.35);
  --shadow-mid: 0 8px 24px rgba(0, 0, 0, 0.50);
  --shadow-high: 0 16px 40px rgba(0, 0, 0, 0.70);
  --shadow-glow: 0 8px 24px rgba(179, 164, 219, 0.20);
}

@media (forced-colors: active), (prefers-contrast: more) {
  /* === 高对比度无障碍覆盖 High Contrast Overrides === */
  :root {
    --border-subtle: #3B3355;
    --border-hover: #120F1C;
    --border-focus: #120F1C;
    --text-secondary: #2A2636;
    --text-muted: #3B3355;
    --shadow-low: none;
    --shadow-mid: none;
    --shadow-high: none;
    --surface-glass: #FFFFFF;
  }
  [data-theme="dark"] {
    --border-subtle: #EDE9F3;
    --border-hover: #FFFFFF;
    --border-focus: #FFFFFF;
    --text-secondary: #ECE9F2;
    --text-muted: #DCD7E8;
    --surface-glass: #120F1C;
  }
}
```

# **六、 核心组件完整交互状态色值规范（Component States）**

为确保 Web、桌面端与手机端在交互反馈上保持一致的“通透、克制、微光感”，以下定义四大核心组件在亮色（Light）与暗色（Dark）模式下的全状态色值。

## **6.1 按钮组件（Buttons）**

| 按钮变体 | 交互状态 | 亮色模式（填充 / 文字 / 描边） | 暗色模式（填充 / 文字 / 描边） | 动效与阴影细节 |
| :---- | :---- | :---- | :---- | :---- |
| **主按钮 (Primary)** | Default | `#9D8EC7` / `#221D33` / 无 | `#B3A4DB` / `#1B1729` / 无 | 文字对比度 `5.52:1`；移动端强光场景可改用 Deep CTA `#3B3355`（`11.73:1`） |
|  | Hover | `#B3A4DB` / `#221D33` / 无 | `#C4B7E6` / `#1B1729` / 无 | 填充提亮，叠加柔和弥散投影 `0 6px 16px rgba(157, 142, 199, 0.30)` |
|  | Active | `#C4B7DE` / `#221D33` / 无 | `#9D8EC7` / `#1B1729` / 无 | 缩放 `scale(0.98)`，投影收敛 |
|  | Focus | 保持当前填充 / 外环描边 | 保持当前填充 / 外环描边 | 焦点环 `2px solid #6F5FA0` + 偏移 `2px`（v1.4；暗色 `#B3A4DB`） |
|  | Disabled | `#E8E5F0` / `#A6A0B5` / 无 | `#2B253E` / `#6E6782` / 无 | 禁止使用透明度降级，防止透出底层杂色 |
| **强调按钮 (Deep CTA)** | Default | `#3B3355` / `#FFFFFF` / 无 | `#ECE9F2` / `#221D33` / 无 | 适用于核心提交、购买与高对比主操作 |
|  | Hover | `#4E446E` / `#FFFFFF` / 无 | `#FFFFFF` / `#221D33` / 无 | 投影 `0 6px 18px rgba(59, 51, 85, 0.22)` |
|  | Active | `#2A243D` / `#FFFFFF` / 无 | `#DCD7E8` / `#221D33` / 无 | 触控瞬间叠加暮霭深紫微光反馈 |
|  | Focus | 保持当前填充 / 外环描边 | 保持当前填充 / 外环描边 | 外发光环 `0 0 0 3px rgba(59, 51, 85, 0.28)` |
|  | Disabled | `#E8E5F0` / `#A6A0B5` / 无 | `#2B253E` / `#6E6782` / 无 | 统一禁用态色阶 |
| **次要描边按钮 (Secondary)** | Default | `transparent` / `#3B3355` / `#DCD7E8` | `transparent` / `#ECE9F2` / `#352E4A` | 描边宽度 `1px` |
|  | Hover | `rgba(157, 142, 199, 0.10)` / `#3B3355` / `#9D8EC7` | `rgba(179, 164, 219, 0.12)` / `#FFFFFF` / `#B3A4DB` | 描边过渡为烟霞紫 |
|  | Active | `rgba(157, 142, 199, 0.20)` / `#2A2636` / `#8776B5` | `rgba(179, 164, 219, 0.22)` / `#FFFFFF` / `#C4B7E6` | 内部填充浓度加深 |
|  | Focus | 保持当前状态 / 外环描边 | 保持当前状态 / 外环描边 | 焦点环 `2px solid #6F5FA0` + 偏移 `2px`（v1.4） |
|  | Disabled | `transparent` / `#A6A0B5` / `#E8E5F0` | `transparent` / `#6E6782` / `#2B253E` | 描边降为极浅分割线色 |
| **幽灵文字按钮 (Ghost)** | Default | `transparent` / `#635D73` / 无 | `transparent` / `#A9A2BA` / 无 | 常用于工具栏图标、弹窗取消与次级入口 |
|  | Hover | `rgba(220, 215, 232, 0.45)` / `#3B3355` / 无 | `rgba(53, 46, 74, 0.65)` / `#ECE9F2` / 无 | 呈现轻柔的云絮灰紫胶囊底托 |
|  | Active | `rgba(220, 215, 232, 0.75)` / `#2A2636` / 无 | `rgba(53, 46, 74, 0.90)` / `#FFFFFF` / 无 | 底托不透明度提升 |
|  | Focus | 保持当前状态 / 外环描边 | 保持当前状态 / 外环描边 | 焦点环 `2px solid #6F5FA0` + 偏移 `2px`（v1.4） |
|  | Disabled | `transparent` / `#A6A0B5` / 无 | `transparent` / `#6E6782` / 无 | 无背景响应 |

> **方案 A 修订说明（v1.2）**：主按钮由「烟霞紫底 + 白字」改为「烟霞紫底 + 暮霭深紫字 `#221D33`」。
>
> * **修订原因**：原白字方案实测对比度仅 `2.95:1`，低于 WCAG AA 大字最低门槛 `3:1`，户外强光下几乎不可读。
> * **各状态实测**：亮色 Default `5.52:1`（AA）/ Hover `7.16:1`（AAA）/ Active `8.65:1`（AAA）；暗色 Default `7.70:1`（AAA）/ Hover `9.38:1`（AAA）/ Active `5.93:1`（AA）。
> * **Active 为何提亮而非压暗**：深紫字能搭配的最深填充约为 `#8E7EBB`（`4.53:1`）。若沿用「按下态比默认态更深」的常规做法（如 `#8776B5`），对比度会跌至 `4.09:1` 而不达标。因此亮色主按钮采用**逐级提亮**阶梯，按压感由 `scale(0.98)` 与投影收敛共同表达。暗色模式无此限制，仍为「Default 浅 → Active 深」。
> * **可选变体**：若产品要求按下态必须压暗，可改用「保持 `#9D8EC7` 填充 + 内阴影 `inset 0 2px 6px rgba(34, 29, 51, 0.18)` + `scale(0.98)`」，文字对比度维持 `5.52:1`。
> * **连带影响**：`--text-on-brand` 语义令牌同步由 `#FFFFFF` 改为 `#221D33`，并新增 `--text-on-deep: #FFFFFF` 供暮霭深紫底使用；按钮组件令牌见第五章。

## **6.2 输入框与表单控件（Inputs & Form Controls）**

| 交互状态 | 亮色模式（背景 / 描边 / 输入文字 / 占位符） | 暗色模式（背景 / 描边 / 输入文字 / 占位符） | 视觉与光效规范 |
| :---- | :---- | :---- | :---- |
| **Default (默认)** | `#FFFFFF` / `#E8E5F0` / `#2A2636` / `#A6A0B5` | `#221D33` / `#352E4A` / `#ECE9F2` / `#7D7690` | 桌面端/Web 端若置于纯白卡片内，底色改用 `#F6F5F8` 区分层级 |
| **Hover (悬停)** | `#FFFFFF` / `#C4B9DE` / `#2A2636` / `#8C859E` | `#262038` / `#4D436B` / `#ECE9F2` / `#877F9C` | 描边向烟霞紫方向微调，提示可输入性 |
| **Focus (聚焦输入)** | `#FFFFFF` / `#6F5FA0` / `#2A2636` / `#A6A0B5` | `#2A243D` / `#B3A4DB` / `#FFFFFF` / `#7D7690` | 焦点描边 `#6F5FA0`（v1.4，`5.50:1`；原 `#9D8EC7` 仅 `2.71:1`），外层弥散光晕 `0 0 0 3px rgba(111, 95, 160, 0.22)`，光标色 `#9D8EC7` |
| **Filled (已填失焦)** | `#FFFFFF` / `#DCD7E8` / `#2A2636` / — | `#221D33` / `#3F3757` / `#ECE9F2` / — | 描边略深于空白默认态，增强表单已录入的稳定感 |
| **Error (校验报错)** | `#FDF8F9` / `#C25E70` / `#2A2636` / `#A6A0B5` | `#2B1B22` / `#DE7E8F` / `#ECE9F2` / `#7D7690` | Focus 时光晕变为 `0 0 0 3px rgba(194, 94, 112, 0.20)`，提示文案 `#A8475B`（v1.4 文字安全版，`5.37:1`） |
| **Disabled (禁用)** | `#EFEDF4` / `#E8E5F0` / `#A6A0B5` / `#C2BDD0` | `#181424` / `#2B253E` / `#6E6782` / `#4E4861` | 填充云絮浅灰，鼠标指针显示 `not-allowed` |

## **6.3 导航栏与菜单项（Navigation & Menus）**

覆盖 Web 顶部导航、桌面端侧边栏（Sidebar）与手机端底部标签栏（TabBar）：

| 交互状态 | 亮色模式（背景 / 文字 / 图标 / 指示器） | 暗色模式（背景 / 文字 / 图标 / 指示器） | 跨端细节说明 |
| :---- | :---- | :---- | :---- |
| **Default (未选中)** | `transparent` / `#635D73` / `#7E8CA6` / 无 | `transparent` / `#A9A2BA` / `#8A829E` / 无 | 图标采用碎冰蓝灰或灰岩紫，降低多菜单视觉噪点 |
| **Hover (悬停)** | `rgba(220, 215, 232, 0.40)` / `#3B3355` / `#3B3355` / 无 | `rgba(53, 46, 74, 0.55)` / `#ECE9F2` / `#ECE9F2` / 无 | 圆角 `8px` 柔和云絮灰紫底色过渡 |
| **Active / Selected (当前选中)** | `rgba(157, 142, 199, 0.14)` / **`#3B3355`** / `#9D8EC7` / `#9D8EC7` | `rgba(179, 164, 219, 0.16)` / **`#FFFFFF`** / `#B3A4DB` / `#B3A4DB` | **桌面端**：左侧 `3px` 宽烟霞紫圆角指示条**Web 端**：底部 `2px` 烟霞紫下划线**手机端**：图标底部叠加 `rgba(157, 142, 199, 0.22)` 胶囊光晕 |
| **Pressed (按压瞬间)** | `rgba(157, 142, 199, 0.22)` / `#2A2636` / `#8776B5` / `#8776B5` | `rgba(179, 164, 219, 0.24)` / `#FFFFFF` / `#C4B7E6` / `#C4B7E6` | 仅在点击/触摸按下瞬间触发 |
| **Focus (键盘导航)** | 保持当前状态 / 外环描边 | 保持当前状态 / 外环描边 | 焦点环 `2px solid #6F5FA0` + 偏移 `2px`（v1.4） |
| **Disabled (权限锁定)** | `transparent` / `#A6A0B5` / `#C2BDD0` / 无 | `transparent` / `#6E6782` / `#4E4861` / 无 | 可在右侧附带 `#E2C89F`（晨曦微金）VIP 锁标提示升级 |

## **6.4 数据图表与可视化状态（Data Visualization）**

适用于桌面端监控面板、Web 数据报表与移动端趋势卡片，确保多序列区分度与交互焦点清晰：

### **（1）多序列标准色序（Series Palette）**

1. **第一序列（核心主指标）**：`#9D8EC7`（烟霞紫）/ 暗色 `#B3A4DB` —— **必须叠加 `1.5px` 描边 `#6F5FA0`**（填充仅 `2.71:1`，低于图形 `3:1` 门槛）  
2. **第二序列（对比/基准指标）**：`#5F7196`（碎冰蓝灰）/ 暗色 `#95A5C2` / 描边 `#4A5A7C`（`4.51:1`）  
3. **第三序列（辅助维度）**：`#4E8575`（青瓷绿）/ 暗色 `#82BFA9` / 描边 `#3D6B5E`（`3.92:1`）  
4. **第四序列（高光/目标阈值）**：`#8A6836`（暮金棕）/ 暗色 `#EBD4AE` / 描边 `#70532A`（`4.70:1`）  
5. **第五序列（补充分类）**：`#9A7189`（暮云藕粉）/ 暗色 `#CFA9BF` / 描边 `#7D5A6E`（`3.79:1`）

> **v1.5 序列色修订**：序列 2~5 已按图形 `3:1` 门槛加深（序列 2 `3.12:1` → `4.51:1`、序列 3 `2.66:1` → `3.92:1`、序列 4 `1.49:1` → `4.70:1`、序列 5 `2.51:1` → `3.79:1`）。序列 1 保留品牌烟霞紫以维持品牌识别，但**必须叠加 `1.5px` 描边**补足对比度。完整色阶（含顺序色阶、发散色阶、超 5 序列降级策略）见 15.1~15.3。
>
> * **描边规则**：填充与背景对比度低于 `3:1` 时必须描边，描边色取同色相深两阶。
> * **与图标色的区分**：导航图标仍用 `#7E8CA6`（`3.12:1`，图形达标）；图表序列 2 改用更深的 `#5F7196`——折线比图标更细，需要更高对比度。两者不可混用。

### **（2）图表交互状态规范**

| 图表元素与状态 | 亮色模式色值 | 暗色模式色值 | 视觉呈现说明 |
| :---- | :---- | :---- | :---- |
| **面积图渐变填充 (Area Fill)** | 顶部 `rgba(157, 142, 199, 0.26)` → 底部 `rgba(246, 245, 248, 0.0)` | 顶部 `rgba(179, 164, 219, 0.28)` → 底部 `rgba(27, 23, 41, 0.0)` | 营造晨雾消散的通透层次 |
| **网格线与坐标轴 (Grid & Axis)** | 网格线 `#EFEDF4` / 轴刻度 `#635D73` | 网格线 `#2B253E` / 轴刻度 `#A9A2BA` | 水平网格采用 `1px dashed` 虚线弱化干扰 |
| **Hover 十字准星 (Crosshair)** | `1px dashed #9D8EC7` | `1px dashed #B3A4DB` | 跟随鼠标/手指滑动吸附数据点 |
| **Hover / Active 数据节点** | 外圈 `rgba(157, 142, 199, 0.28)` (`12px`) \+ 实心核 `#9D8EC7` \+ 中心白点 `#FFFFFF` | 外圈 `rgba(179, 164, 219, 0.32)` (`12px`) \+ 实心核 `#B3A4DB` \+ 中心深色点 `#1B1729` | 突出当前选中时间点，非选中序列透明度降为 `0.35`（Dimmed 态） |
| **柱状图 / 饼图 Hover 态** | 主色提亮 8% 或叠加 `0 4px 12px rgba(157, 142, 199, 0.30)` | 主色提亮 10% 并叠加微光外描边 | 非悬停柱体/扇区自动降为 `opacity: 0.45` |
| **悬浮提示框 (Tooltip)** | 背景 `rgba(59, 51, 85, 0.94)` \+ 文字 `#F6F5F8` \+ 描边 `rgba(220, 215, 232, 0.20)` | 背景 `rgba(42, 36, 61, 0.95)` \+ 文字 `#ECE9F2` \+ 描边 `#4D436B` | 亮色模式下采用反色“暮霭深紫”磨砂浮层，确保数据读数极度醒目 |
| **异常告警区域 / 阈值线** | 阈值线 `#C25E70` / 异常区间 `rgba(194, 94, 112, 0.10)` | 阈值线 `#DE7E8F` / 异常区间 `rgba(222, 126, 143, 0.14)` | 仅在超限、故障或预警区间触发 |

## **6.5 卡片与浮层容器（Cards, Modals & Popovers）**

| 容器类型与状态 | 亮色模式（背景 / 描边 / 阴影） | 暗色模式（背景 / 描边 / 阴影） | 交互规范与微质感 |
| :---- | :---- | :---- | :---- |
| **静态默认卡片** | `#FFFFFF` / `#E8E5F0` / `0 2px 8px rgba(59,51,85,0.05)` | `#2A243D` / `#352E4A` / `0 2px 8px rgba(0,0,0,0.35)` | 圆角 12px\~16px，桌面端工作区主承载形态。 |
| **可交互卡片 (Hover 态)** | `#FFFFFF` / `#C4B9DE` / `0 10px 28px rgba(59,51,85,0.10)` | `#2F2944` / `#4D436B` / `0 10px 28px rgba(0,0,0,0.55)` | 位移 `translateY(-3px)`，描边微泛烟霞紫光晕。 |
| **选中态卡片 (Selected)** | `rgba(157,142,199,0.06)` / `#9D8EC7` (2px) / `0 0 0 1px #9D8EC7` | `rgba(179,164,219,0.10)` / `#B3A4DB` (2px) / `0 0 0 1px #B3A4DB` | 右上角展示烟霞紫圆形勾选指示标。 |
| **模态弹窗与浮层 (Modal)** | `#FFFFFF` / `#DCD7E8` / `0 16px 40px rgba(59,51,85,0.16)` | `#221D33` / `#352E4A` / `0 16px 40px rgba(0,0,0,0.70)` | 弹窗顶部呈现 1px 微光渐变高光边。 |
| **遮罩层 (Backdrop Mask)** | `rgba(27, 23, 41, 0.45)` \+ `backdrop-filter: blur(8px)` | `rgba(10, 8, 16, 0.70)` \+ `backdrop-filter: blur(10px)` | 严禁用纯黑遮罩，必须带冷紫底调以契合品牌意境。 |

## **6.6 选择器、开关与标签（Switches, Checkboxes, Radios & Badges）**

| 组件类型 | 状态 / 变体 | 亮色模式色值（轨道 / 滑块 / 图标） | 暗色模式色值（轨道 / 滑块 / 图标） |
| :---- | :---- | :---- | :---- |
| **Switch 开关** | Off (关闭) / Hover | `#DCD7E8` (Hover: `#C4B9DE`) / 滑块 `#FFFFFF` | `#352E4A` (Hover: `#4D436B`) / 滑块 `#ECE9F2` |
|  | On (开启) / Focus | `#9D8EC7` / 滑块 `#FFFFFF` / 焦点环 `2px solid #6F5FA0` + 偏移 `2px` | `#B3A4DB` / 滑块 `#1B1729` / 焦点环 `2px solid #B3A4DB` + 偏移 `2px` |
|  | Disabled (禁用) | `#EFEDF4` / 滑块 `#C2BDD0` | `#251F36` / 滑块 `#4E4861` |
| **Checkbox & Radio** | Unchecked / Checked | 框 `#E8E5F0` → 选填 `#9D8EC7` / 勾选符 `#221D33` | 框 `#352E4A` → 选填 `#B3A4DB` / 勾选符 `#1B1729` |
| **语义标签 (Tags/Badges)** | Soft 柔光底 (默认) | 底 `rgba(157,142,199,0.12)` / 字 `#6F5FA0` / 无描边 | 底 `rgba(179,164,219,0.16)` / 字 `#C4B7E6` / 无描边 |
|  | Outline 描边型 | 底 transparent / 字 `#3B3355` / 描边 `#DCD7E8` | 底 transparent / 字 `#ECE9F2` / 描边 `#352E4A` |
|  | Solid 实色高亮 | 底 `#9D8EC7` / 字 `#221D33` / VIP点缀用 `#E2C89F` | 底 `#B3A4DB` / 字 `#1B1729` / VIP点缀用 `#EBD4AE` |

> **v1.6 修订（勾选符）**：Checkbox / Radio 的勾选符属图形，需 ≥`3:1`。亮色原为白符（`#FFFFFF` on `#9D8EC7`），实测仅 `2.95:1`，差 `0.05` 未达标；改深紫符 `#221D33` 后为 `5.52:1`，暗色 `#1B1729` on `#B3A4DB` 为 `7.70:1`。此决策与 v1.2 主按钮文字色一致——**烟霞紫 `#9D8EC7` 底上不使用纯白前景**。

## **6.7 表格与列表视图（Tables & Data Lists）**

| 表格元素与交互 | 亮色模式规范 | 暗色模式规范 | 视觉呈现细节 |
| :---- | :---- | :---- | :---- |
| **表头基底 (Header Row)** | 底色 `#F4F2F8` / 文字 `#3B3355` (加粗 10.5pt) | 底色 `#221D33` / 文字 `#ECE9F2` (加粗 10.5pt) | 底部带 1px 细线分隔，固定悬浮于视图顶端。 |
| **斑马纹交替行 (Zebra)** | 主行纯白 / 偶数行 `#FAF9FC` | 主行 `#2A243D` / 偶数行 `#262038` | 保持极浅对比，避免干扰长篇数据阅读。 |
| **行悬停 (Row Hover)** | 底色过渡为 `rgba(157, 142, 199, 0.06)` | 底色过渡为 `rgba(179, 164, 219, 0.08)` | 整行动效 150ms 线性渐入，右侧快捷按钮浮现。 |
| **多选高亮 (Row Selected)** | 底色 `rgba(157, 142, 199, 0.12)` \+ 左侧 3px `#9D8EC7` | 底色 `rgba(179, 164, 219, 0.15)` \+ 左侧 3px `#B3A4DB` | 指示条强化当前选中项边界。 |
| **批量操作浮条 (Action Bar)** | 底色 `rgba(59, 51, 85, 0.94)` / 文字白 / 投影 Mid | 底色 `rgba(42, 36, 61, 0.95)` / 文字白 / 投影 Mid | 屏幕底部中央悬浮胶囊，提供快捷批量处理。 |
| **加载骨架屏 (Skeleton)** | 基底 `#EFEDF4` / 扫光 `rgba(255, 255, 255, 0.65)` | 基底 `#2B253E` / 扫光 `rgba(53, 46, 74, 0.60)` | 采用雾光扫光渐变，1.8s 周期循环弥散流动。 |

## **6.8 全局反馈与进度指示（Toasts, Progress & Tooltips）**

| 反馈控件类型 | 亮色模式参数 | 暗色模式参数 | 动效与使用规范 |
| :---- | :---- | :---- | :---- |
| **全局轻通知 Toast** | 底色 `#3B3355` / 文字 `#F6F5F8` / 阴影 High | 底色 `#262038` / 描边 `#4D436B` / 文字白 | 屏幕顶部居中滑下，3000ms 自动柔和淡出消散。 |
| **进度条 (Progress Bar)** | 轨道 `#E8E5F0` / 填充 `linear-gradient(90deg, #9D8EC7, #8776B5)` | 轨道 `#352E4A` / 填充 `linear-gradient(90deg, #B3A4DB, #C4B7E6)` | 高度 4px\~6px，两端圆角，支持流动微光动画。 |
| **滑动条 (Slider)** | 已选段 `#9D8EC7` / 旋钮白 \+ 描边 `#9D8EC7` | 已选段 `#B3A4DB` / 旋钮白 \+ 描边 `#B3A4DB` | 拖拽中旋钮叠加弥散光晕，外径扩大 2px。 |
| **环形加载器 (Spinner)** | 轨道 `rgba(157,142,199,0.20)` / 旋转弧 `#9D8EC7` | 轨道 `rgba(179,164,219,0.22)` / 旋转弧 `#B3A4DB` | 匀速顺时针回旋，线端带有 50% 渐隐拖尾。 |
| **全局 Tooltip 气泡** | 底色 `rgba(59, 51, 85, 0.94)` / 文字 `#F6F5F8` | 底色 `rgba(42, 36, 61, 0.95)` / 文字 `#ECE9F2` | 悬停 200ms 后浮现，圆角 6px，文字 10pt。 |

## **6.9 选项卡、分段控制器与步骤条（Tabs, Segmented Controls & Steppers）**

| 组件形态与状态 | 亮色模式规范 | 暗色模式规范 | 交互与动效细节 |
| :---- | :---- | :---- | :---- |
| **胶囊分段控制器 (Segmented)** | 底座 `#EDE9F3` / 滑块纯白 `#FFFFFF` \+ 阴影 Low / 选中字 `#3B3355` | 底座 `#1B1729` / 滑块 `#2A243D` \+ 描边 `#352E4A` / 选中字 `#FFFFFF` | 滑块平滑弹性位移（cubic-bezier(0.22, 1, 0.36, 1)），未选中文字悬停加深为 `#3B3355`。 |
| **下划线式 Tab (Underline)** | 默认字 `#635D73` / 选中字 `#3B3355` / 指示条 `linear-gradient(90deg, #9D8EC7, #8776B5)` | 默认字 `#A9A2BA` / 选中字 `#ECE9F2` / 指示条 `linear-gradient(90deg, #B3A4DB, #C4B7E6)` | 指示条高度 2px，两端带 1px 细微圆角，切换时宽度跟随文本伸缩渐变滑动。 |
| **步骤条：已完成 (Completed)** | 节点圆底 `#9D8EC7` / 图标 `#221D33` / 连接线 `#9D8EC7` | 节点圆底 `#B3A4DB` / 图标深紫 `#1B1729` / 连接线 `#B3A4DB` | 勾选图标呈现完成状态，连接线为 2px 实线。 |
| **步骤条：当前进行 (Current)** | 外圈圆环 `#9D8EC7` (2px) \+ 内核白 \+ 中心实心紫点 / 外发光环 | 外圈圆环 `#B3A4DB` (2px) \+ 内核深底 \+ 中心晴岚紫点 | 外层叠加 3px 弥散脉冲呼吸光环（0 0 0 4px rgba(157,142,199,0.22)）。 |
| **步骤条：未开始/异常阻断** | 未开始：底 `#EDE9F3` / 字 `#635D73`；阻断：底 `#A8475B` / 字白 | 未开始：底 `#2B253E` / 字 `#938CA6`；阻断：底 `#DE7E8F` / 字深紫 | 未开始连接线为灰色虚线；阻断节点连接线断开并红光警示。未开始文字因底色较深需用 `neutral-600`（`5.25:1`）而非 `neutral-500`；阻断底色 v1.4 由 `#C25E70` 加深为 `#A8475B`（白字 `4.09:1` → `5.65:1`）。 |

## **6.10 日期选择器、下拉菜单与级联面板（DatePickers, Dropdowns & Comboboxes）**

| 组件与交互场景 | 亮色模式规范 | 暗色模式规范 | 视觉呈现细节 |
| :---- | :---- | :---- | :---- |
| **日历：今日锚点 (Today)** | 文字粗体 `#3B3355` \+ 底部点缀 4px 晨曦微金圆点 `#E2C89F` | 文字粗体 `#ECE9F2` \+ 底部点缀 4px 柔金圆点 `#EBD4AE` | 在未选中时以晨曦微金建立静谧定位，不喧宾夺主。 |
| **日历：区间跨度 (Range Span)** | 连贯矩形底色 `rgba(157, 142, 199, 0.14)` / 文字 `#3B3355` | 连贯矩形底色 `rgba(179, 164, 219, 0.18)` / 文字 `#ECE9F2` | 区间内无缝相连，两端首尾日衔接处自然平滑过渡。 |
| **日历：起止端点 (Start / End)** | 实心胶囊底色 `#9D8EC7` / 文字 `#221D33` / 投影 Low | 实心胶囊底色 `#B3A4DB` / 文字深紫 `#1B1729` / 投影 Low | 正圆或圆角胶囊形态，端点向内延伸与跨度背景相融合。 |
| **下拉菜单：面板与分组** | 面板纯白 / 描边 `#E8E5F0` / 分组标题文字 `#736C87` (9pt) | 面板 `#221D33` / 描边 `#352E4A` / 分组标题文字 `#938CA6` (9pt) | 阴影 Elevation Mid，分组之间采用 1px 分割线区隔。 |
| **下拉项：键盘聚焦/悬停态** | 底色 `rgba(157, 142, 199, 0.08)` / 文字 `#3B3355` / 勾选图标 `#9D8EC7` | 底色 `rgba(179, 164, 219, 0.12)` / 文字白 / 勾选图标 `#B3A4DB` | 圆角 6px，支持键盘上下方向键丝滑切换。 |

## **6.11 抽屉、侧边面板与命令面板（Drawers, Sheets & Command Palette Cmd+K）**

| 面板类型与层级 | 亮色模式规范 | 暗色模式规范 | 微质感与动效细节 |
| :---- | :---- | :---- | :---- |
| **命令面板 (Cmd+K 容器)** | 毛玻璃底色 `rgba(246, 245, 248, 0.88)` \+ `blur(24px)` / 描边 `#DCD7E8` | 毛玻璃底色 `rgba(34, 29, 51, 0.92)` \+ `blur(24px)` / 描边 `#4D436B` | 悬浮于屏幕上方居中，顶级阴影 Elevation High，顶部带微光高光边。 |
| **快捷键键帽徽章 (Kbd Key)** | 底色纯白 / 描边 `#DCD7E8` / 投影 0 1px 0 \#C4B7DE / 文字 `#635D73` | 底色 `#2A243D` / 描边 `#4D436B` / 投影 0 1px 0 \#1B1729 / 文字白 | 模拟物理键帽凹凸微质感，字号 10pt 等宽字体。 |
| **移动端底部抽屉 (Bottom Sheet)** | 面板纯白 / 顶部双圆角 24px / 抓手 Handle `#DCD7E8` (36×4px) | 面板 `#221D33` / 顶部双圆角 24px / 抓手 Handle `#4D436B` (36×4px) | 拖拽支持橡皮筋阻尼回弹，背景遮罩联动高斯模糊 8px。 |
| **桌面端抽屉侧栏 (Side Sheet)** | 底色 `#FFFFFF` / 左侧内描边 1px `#E8E5F0` / 阴影 High | 底色 `#221D33` / 左侧内描边 1px `#352E4A` / 阴影 High | 平滑自右侧划入（时长 260ms），表头带关闭图标与次级标题。 |

## **6.12 徽章、头像、分割线与空状态（Avatars, Dividers, Ratings & Empty States）**

| 组件类型 | 亮色模式规范 | 暗色模式规范 | 跨端呈现细节 |
| :---- | :---- | :---- | :---- |
| **头像默认底色 (Avatar)** | 渐变 `linear-gradient(135deg, #DCD7E8, #C4B7DE)` / 文字 `#3B3355` | 渐变 `linear-gradient(135deg, #352E4A, #4D436B)` / 文字 `#ECE9F2` | 无头像图片时的首字母默认底托，外圈带 2px 页面底色描边。 |
| **在线状态呼吸灯 (Status)** | 在线绿 `#5D9685` / 忙碌橙 `#B8803F` / 离线灰 `#8C859E` | 在线绿 `#7BB5A3` / 忙碌橙 `#E0B075` / 离线灰 `#6E6782` | 在线态可叠加 2.4s 呼吸光波缩放动画，直径 8px。v1.4：状态点属图形，需 ≥3:1，忙碌橙 `#C99557`（2.44:1）→ `#B8803F`（3.12:1）、离线灰 `#A6A0B5`（2.32:1）→ `#8C859E`（3.24:1）。 |
| **文字分割线 (Divider)** | 细线 1px `#E8E5F0` / 居中文案 `#736C87` (10pt) | 细线 1px `#352E4A` / 居中文案 `#938CA6` (10pt) | 文案两侧留白 12px，用于多登录方式分隔或模块划分。 |
| **空状态插画 (Empty States)** | 双色调插画：主构架线条 `#9D8EC7` \+ 铺地投影 `#DCD7E8` (30%) | 主构架线条 `#B3A4DB` \+ 铺地投影 `#352E4A` (40%) | 温润几何与极简线稿风，杜绝繁复杂色，下方搭配幽灵按钮重试。 |

# **七、 动效节奏与微交互规范（Motion & Micro-Interactions）**

“雾白紫”动效核心模拟“晨雾消散与凝结”的物理特质——起步迅速、中段柔和弥散、收尾极度克制，严禁任何机械生硬的回弹。

## **7.1 缓动曲线与响应时间矩阵**

| 交互动作级别 | 缓动函数曲线 | Web 响应时长 | 桌面端响应时长 | 手机端响应时长 |
| :---- | :---- | :---- | :---- | :---- |
| **微交互 (Micro)** | `cubic-bezier(0.2, 0, 0, 1)` | 150ms | 120ms | 180ms (触觉跟随) |
| **状态展开 (Expand)** | `cubic-bezier(0.22, 1, 0.36, 1)` | 250ms | 200ms | 280ms |
| **容器转场 (Modal/Page)** | `cubic-bezier(0.16, 1, 0.3, 1)` | 320ms | 260ms | 350ms |

## **7.2 渲染性能与毛玻璃动态降级准则**

* **GPU 硬件加速与防抖**：针对大面积使用 `backdrop-filter: blur()` 的导航栏与浮层，必须设置 `will-change: transform` 与独立图层提升，严禁在页面滚动事件中动态逐帧重算模糊半径。  
* **低算力端优雅降级**：若检测到终端开启“减少动态效果（prefers-reduced-motion）”或设备帧率低于 45fps，自动将毛玻璃模糊移除，优雅降级为纯色不透明容器（亮色 `#F6F5F8`，暗色 `#221D33` 并搭配 1px 实线描边）。

## **7.3 跨端微交互触发细节（Micro-Interaction Choreography）**

为确保 Web、桌面端与移动端用户获得连贯一致的高级触控与视觉反馈，定义以下四项微交互动作编排规范：

* **按钮点击弹性微缩与涟漪**：移动端与桌面端鼠标按压瞬间触发 `transform: scale(0.97)`，耗时 100ms 线性收缩；松手瞬间在 200ms 内回弹至 `scale(1.0)` 并向外扩散一道透明度从 0.25 降至 0 的冷紫微光涟漪（`rgba(157, 142, 199, 0)`）。  
* **开关滑块弹性阻尼**：开关在切换时滑块横向位移附带微量过冲动效（Overshoot 1.5px），采用缓动 `cubic-bezier(0.34, 1.56, 0.64, 1)`，时长 220ms，配合手机端微弱触感振动反馈（Haptic Light Feedback）。  
* **数字跳动与平滑滚轮**：仪表盘数据翻牌或金额变化时，单帧向上滑动淡出并由新数字自下方淡入，缓动采用 `cubic-bezier(0, 0, 0.2, 1)`，整体时长控制在 350ms 内完成，杜绝生硬闪烁。  
* **骨架屏弥散光波流动**：加载中骨架屏扫光并非机械的纯白渐变，而是融入 5% 烟霞紫微光的弥散渐变，沿 105° 角度以 1.8s 为周期匀速自左向右掠过，营造如晨曦拨开薄雾般的视觉流动感。

# **八、 无障碍与落地自检清单（QA Checklist）**

* **正文对比度校验**：所有正文（`#2A2636` 于 `#F6F5F8` / `#FFFFFF` 上）对比度均大于 **11.5:1**，远超 WCAG AAA 标准（7:1）。  
* **主色文字使用限制**：烟霞紫 `#9D8EC7` 仅用于大号标题、图标、色块填充或暗色模式文字，**严禁在浅色背景上直接作为 14px 以下小号正文颜色**（浅底小字需改用 `#6F5FA0` 或 `#3B3355`）。  
* **点缀色克制原则**：晨曦微金 `#E2C89F` 不可作为大面积背景铺设，仅作为徽章、分割高光或深紫底色上的文字/描边点缀。  
* **跨端暗色一致性**：确保 Web、桌面端、手机端在暗色模式下均采用"紫调深灰"而非纯黑（手机 OLED 端除外，采用 `#120F1C` 极夜紫兼顾能耗与品牌识别）。  
* **暗色微光阴影校准**：暗色模式下禁止仅使用黑色阴影，需在浮层阴影底层叠加微弱的极夜紫散光（例如 `rgba(0, 0, 0, 0.50)` 并辅以 1px `#352E4A` 微光外描边），以建立深色层级的空气纵深感。  
* **毛玻璃跨端抗锯齿与降级**：Windows Electron 与部分 Android WebView 对 backdrop-filter 支持不一致时，需强制生效纯色降级备选，防止文字与边框出现像素重影或发白锯齿。

# **九、 跨端字体排印、圆角与空间网格规范（Typography, Radius & Spacing）**

为确保“雾白紫”在不同屏幕尺度和操作系统原生渲染管线中维持高度统一的静谧通透感，设计系统将字体排印、圆角曲率与空间网格进行了严格的数学规约化。

## **9.1 跨端字体族与字阶比例（Type Scale）**

* **跨端字体回退栈（Font Stacks）**：  
  * **Web / SaaS 门户**：`"Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif`  
  * **桌面端（Windows）**：优先使用系统原生微软雅黑进阶版（`"Segoe UI", "Microsoft YaHei UI"`），消除低 DPI 屏下的文字发虚问题。  
  * **桌面端（macOS）/ 手机端（iOS）**：调用系统默认 `SF Pro Display / SF Pro Text` 与 `PingFang SC`，保持 Apple 原生人机交互的高级灰度。  
  * **手机端（Android）**：调用 `Roboto` 与 `Noto Sans CJK SC`。  
  * **等宽数据与金额（Tabular Nums）**：统一声明 `font-feature-settings: "tnum", "cv02"`，确保数据图表与表格金额在数值跳动时宽度严丝合缝、完全对齐。

完整字阶、字重与配套色彩对照如下表所示：

| 字阶 Token | 字号 / 行高 | 推荐字重 | 亮色文字色彩 | 暗色文字色彩 | 适用场景 |
| :---- | :---- | :---- | :---- | :---- | :---- |
| `text-display-2xl` | 40px / 48px | Bold (700) | `#3B3355` | `#ECE9F2` | Web 官网首屏 Hero 主标题、品牌数字广告 |
| `text-display-xl` | 32px / 40px | Bold (700) | `#3B3355` | `#ECE9F2` | 大屏运营看板核心指标、移动端重要引导页标题 |
| `text-heading-lg` | 24px / 32px | SemiBold (600) | `#3B3355` | `#ECE9F2` | 一级页面标题（Page Title）、大型模态框标题 |
| `text-heading-md` | 18px / 26px | SemiBold (600) | `#3B3355` | `#ECE9F2` | 卡片模块标题、抽屉侧栏标题、移动端顶栏标题 |
| `text-heading-sm` | 15px / 22px | Medium (500) | `#53486F` | `#DCD7E8` | 子分组标题、表格区块头部、列表项强调文字 |
| `text-body-base` | 14px / 22px | Regular (400) | `#2A2636` | `#ECE9F2` | 标准正文、长篇文档内容、表单输入框录入文字 |
| `text-body-sm` | 13px / 20px | Regular (400) | `#635D73` | `#A9A2BA` | 二级正文、副标题、表单 Label、列表辅助信息 |
| `text-caption` | 12px / 16px | Regular / Medium | `#736C87` | `#938CA6` | 帮助提示文案、时间戳、表单校验错误信息（v1.3 P0 修订：`4.58:1` / `4.61:1`） |
| `text-badge` | 11px / 14px | SemiBold (600) | `#6F5FA0` | `#C4B7E6` | 胶囊标签、未读计数红点数字、VIP 尊享微标 |
| `text-stat-mono` | 28px / 32px | Bold (700) | `#3B3355` \+ 晨曦微金点缀 | `#ECE9F2` \+ 柔金点缀 | 核心金额数、监控大屏百分比、带 `tnum` 等宽特性 |

## **9.2 跨端圆角与几何语言（Border Radius & Geometry）**

“雾白紫”品牌倡导温润去锐化，拒绝机械直角。各端界面遵循阶梯式“微润柔角”规范：

| 圆角阶梯 Token | 标准数值 | 对应组件体系 | 设计意图与跨端细节 |
| :---- | :---- | :---- | :---- |
| `--radius-sm` | `6px` | Tooltip 悬浮泡、表格内微型操作按钮、快捷键物理键帽 | 在微小尺寸下保持几何轮廓紧凑明晰，杜绝圆钝感。 |
| `--radius-md` | `8px` | 基础按钮、表单输入框、下拉菜单行悬停底托、Select 框 | 跨端基础可交互控件的基准圆角，呈现亲和知性触感。 |
| `--radius-lg` | `12px` | 桌面端工作区卡片、次级弹窗、下拉面板容器 | 适配桌面原生窗口的直角包容度，兼顾高密度信息排布。 |
| `--radius-xl` | `16px` | Web 端核心数据卡片、命令面板（Cmd+K）、模态对话框 | 大面积视觉容器的标准圆角，呼应弥散光晕的柔美曲线。 |
| `--radius-2xl` | `20px` | 手机端功能流卡片、移动端全景对话框 | 适配移动端硬件外壳圆角，营造一体化卵石温润质感。 |
| `--radius-3xl` | `24px` | 移动端底部抽屉（Bottom Sheet 顶部双圆角） | 强化移动端大面板自屏幕底部滑出时的包裹安全感。 |
| `--radius-full` | `9999px` | 分段控制器滑块、圆形头像、状态气泡、胶囊按钮 | 极简无棱角几何，作为视觉层级上的最高活跃度点缀。 |

## **9.3 空间留白与栅格节奏（Spacing & Grid）**

系统严格基于 4px 原子网格（Base 4 Grid）与 8px 复合步进构建，贯彻“60% 晨雾白呼吸留白”的空间法则：

| 响应式端侧 | 容器安全内边距 (Container Padding) | 卡片与模块间距 (Gutter / Gap) | 空间策略与留白律动 |
| :---- | :---- | :---- | :---- |
| **Web 端 (Desktop Wide)** | `48px ~ 64px` | `24px ~ 32px` | 强化横向大留白，背景大面积露出晨雾白与环境弥散光晕。 |
| **桌面端 (Desktop App)** | `24px ~ 32px` | `16px` | 生产力优先，高信息密度与紧凑栅格，减少无效鼠标位移。 |
| **手机端 (Mobile Phone)** | `16px ~ 20px` | `12px` | 竖向单列流，拇指热区与纵向信息节奏优先。 |

# **十、 多框架工程落地与主题配置指南（Framework Implementation）**

为了使前端、移动端与跨端原生工程师直接开箱即用，以下提供覆盖主流技术栈的配置骨架与代码实现模版。

## **10.1 Tailwind CSS v4 @theme 配置示例**

在现代前端工程中，通过 CSS 文件直接利用 Tailwind CSS v4 的 `@theme` 语法注入雾白紫完整令牌体系：

```css
@import "tailwindcss";

@theme {
  /* === 品牌核心色标 Brand Violet Scale === */
  --color-violet-50: #F6F5F8;
  --color-violet-100: #EDE9F3;
  --color-violet-200: #DCD7E8;
  --color-violet-300: #C4B7DE;
  --color-violet-400: #B3A4DB;
  --color-violet-500: #9D8EC7;
  --color-violet-600: #8776B5;
  --color-violet-700: #6F5FA0;
  --color-violet-800: #3B3355;
  --color-violet-900: #221D33;
  --color-violet-950: #120F1C;

  /* === 晨曦微金点缀色标 Champagne Accent Scale === */
  --color-gold-100: #FBF6EE;
  --color-gold-300: #EED8B7;
  --color-gold-500: #E2C89F;
  --color-gold-700: #A88654;
  --color-gold-900: #3D2E17;

  /* === 去荧光语义色 Semantic Colors === */
  --color-success: #5D9685;
  --color-warning: #C99557;
  --color-error: #C25E70;
  --color-info: #7082A6;

  /* === 几何圆角 Radius === */
  --radius-xs: 4px;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-xl: 16px;
  --radius-2xl: 20px;
  --radius-3xl: 24px;

  /* === 弥散阴影 Shadow === */
  --shadow-mist-low: 0 2px 8px rgba(59, 51, 85, 0.05);
  --shadow-mist-mid: 0 8px 24px rgba(59, 51, 85, 0.08);
  --shadow-mist-high: 0 16px 40px rgba(59, 51, 85, 0.14);
  --shadow-mist-glow: 0 8px 20px rgba(157, 142, 199, 0.25);
}
```

## **10.2 标准 W3C Design Tokens JSON 结构**

用于 Style Dictionary、Tokens Studio for Figma 及 CI/CD 自动同步编译多端代码：

```json
{
  "color": {
    "brand": {
      "violet": {
        "50": { "$value": "#F6F5F8", "$type": "color", "$description": "晨雾白，亮色全局画布" },
        "100": { "$value": "#EDE9F3", "$type": "color", "$description": "云絮浅灰，侧栏与骨架底色" },
        "500": { "$value": "#9D8EC7", "$type": "color", "$description": "烟霞紫，亮色品牌核心主色" },
        "800": { "$value": "#3B3355", "$type": "color", "$description": "暮霭深紫，核心CTA与一级文字" },
        "950": { "$value": "#120F1C", "$type": "color", "$description": "极夜黑紫，OLED暗黑画布" }
      },
      "gold": {
        "500": { "$value": "#E2C89F", "$type": "color", "$description": "晨曦微金，核心质感高光" }
      }
    }
  },
  "elevation": {
    "surface": {
      "0": { "$value": "{color.brand.violet.50}", "$type": "color" },
      "1": { "$value": "#FFFFFF", "$type": "color" },
      "2": { "$value": "{color.brand.violet.100}", "$type": "color" }
    }
  },
  "radius": {
    "md": { "$value": "8px", "$type": "dimension" },
    "lg": { "$value": "12px", "$type": "dimension" },
    "xl": { "$value": "16px", "$type": "dimension" }
  }
}
```

## **10.3 跨平台原生映射对照表（Avalonia / WPF / SwiftUI / Jetpack Compose）**

以下展示主流桌面端（Avalonia / WPF）及移动端（SwiftUI / Jetpack Compose）对雾白紫核心色谱的映射示例，实现全端视觉同源：

| 技术栈 / 目标平台 | 资源定义机制 | 核心代码映射示例 |
| :---- | :---- | :---- |
| **Avalonia UI / WPF** (跨平台桌面 / Windows) | ResourceDictionary XAML | `<SolidColorBrush x:Key="BrandMistWhite" Color="#F6F5F8"/>``<SolidColorBrush x:Key="BrandVioletPrimary" Color="#9D8EC7"/>``<SolidColorBrush x:Key="BrandTwilightIndigo" Color="#3B3355"/>``<CornerRadius x:Key="RadiusCard">12</CornerRadius>` |
| **SwiftUI** (iOS / macOS 原生) | Color Extension Swift | `extension Color {`  `static let mistWhite = Color(hex: "#F6F5F8")`  `static let hazeViolet = Color(hex: "#9D8EC7")`  `static let twilightIndigo = Color(hex: "#3B3355")`  `static let dawnChampagne = Color(hex: "#E2C89F")``}` |
| **Jetpack Compose** (Android 原生) | ColorScheme Kotlin | `val MistWhiteScheme = lightColorScheme(`  `background = Color(0xFFF6F5F8),`  `primary = Color(0xFF9D8EC7),`  `onPrimary = Color(0xFFFFFFFF),`  `surface = Color(0xFFFFFFFF),`  `onSurface = Color(0xFF2A2636)``)` |

---

# **十一、 图标系统与图形语言（Iconography & Graphic Language）**

现有方案对图标仅有零散提及（6.3 导航图标、6.12 头像），缺少独立规范。图标是跨端识别度仅次于色彩的第二视觉载体，必须与"温润去锐化"的品牌几何语言保持一致。

## **11.1 网格、线宽与端点规范**

| 规范维度 | 标准值 | 跨端差异与设计意图 |
| :---- | :---- | :---- |
| **设计网格** | `24×24px` 基准网格，2px 安全内边距 | 桌面端可缩至 `20px` / `16px`，手机端 TabBar 图标锁定 `24px` 或 `28px`。 |
| **线性图标线宽** | `1.5px`（默认） / `1.25px`（≥32px 大尺寸） / `2px`（≤16px 微型） | 严禁随图标尺寸等比缩放线宽，避免小图标糊成实心块。 |
| **端点与转角** | `stroke-linecap: round`、`stroke-linejoin: round` | 呼应 `--radius-*` 的微润柔角语言，杜绝直角与尖刺。 |
| **描边与填充混用** | 单个图标内不得同时出现"线性描边 + 实心填充"两种风格 | 保持整套图标的视觉重量一致，避免同屏图标"轻重不一"。 |
| **填充型图标** | 仅用于"已选中态"（如 TabBar 激活、收藏点亮） | 未选中态一律使用线性，形成明确的选中语义。 |
| **双色图标（Duotone）** | 主描边 `currentColor` + 次级色块 `opacity: 0.22` | 次级色块仅允许使用品牌紫或语义色，禁止引入色板外的第三色。 |

## **11.2 图标尺寸阶梯与色彩映射**

| 尺寸 Token | 像素值 | 适用组件 | 亮色默认色 | 暗色默认色 |
| :---- | :---- | :---- | :---- | :---- |
| `icon-xs` | `12px` | 内联文字图标、徽章内符号 | 继承文字色 | 继承文字色 |
| `icon-sm` | `16px` | 表格行内操作、输入框前后缀、Tag 前缀 | `#635D73` | `#A9A2BA` |
| `icon-md` | `20px` | 列表项图标、次级按钮、菜单项 | `#635D73` | `#A9A2BA` |
| `icon-lg` | `24px` | 工具栏按钮、导航图标、手机端 TabBar | `#635D73` | `#A9A2BA` |
| `icon-xl` | `32px` | 空状态主图标、引导页图标、卡片头部强调 | `#9D8EC7` | `#B3A4DB` |
| `icon-2xl` | `48px` | 空状态插画级图标、错误页主视觉 | `#C4B7DE` | `#4D436B` |

* **色彩铁律**：图标颜色一律通过 `currentColor` 继承父级文字色，仅在"品牌强调"与"语义状态"两类场景显式指定色值。这样可确保图标随主题切换、禁用态、选中态自动同步，避免出现"文字变灰但图标仍为彩色"的割裂。
* **语义图标配色**：成功 `#5D9685` / 警告 `#C99557` / 错误 `#C25E70` / 信息 `#7082A6`（暗色对应 `#7BB5A3` / `#E0B075` / `#DE7E8F` / `#8FA1C4`）。语义图标**必须与文字成对出现**，不得仅靠图标颜色传达状态（色觉障碍用户无法区分）。

## **11.3 图标与文字的间距律动**

图标与相邻文字的间距遵循 4px 网格：图标尺寸 `12px` → 间距 `4px`；`16px` → `6px`；`20px` → `8px`；`24px` → `10px`。按钮内图标与文字间距固定为 `8px`，图标与按钮边缘内边距遵循按钮自身 padding 的一半。

---

# **十二、 品牌标识、图像与插画规范（Brand Assets, Imagery & Illustration）**

## **12.1 品牌标识（Logo）用色与安全区**

| 场景 | 标识主色 | 辅助色 | 背景要求 |
| :---- | :---- | :---- | :---- |
| **亮色浅底（首选）** | `#3B3355` 暮霭深紫 | `#9D8EC7` 烟霞紫渐变点缀 | `#F6F5F8` 或 `#FFFFFF` |
| **暗色深底** | `#F6F5F8` 晨雾白 | `#B3A4DB` 晴岚紫 | `#1B1729` / `#120F1C` |
| **品牌主色底（反白）** | `#FFFFFF` | `#E2C89F` 晨曦微金点睛 | `#9D8EC7` 或 `#3B3355` |
| **单色印刷 / 传真** | `#221D33` 或纯黑 | 无 | 任意浅底 |

* **安全区（Clear Space）**：以标识高度的 `0.5×` 为最小留白单位，四周不得侵入任何文字、边框或其他图形。
* **最小尺寸**：Web 端标识高度不小于 `24px`（含图形标）；桌面端标题栏不小于 `16px`；手机端导航栏不小于 `20px`。低于最小尺寸时改用纯图形标（Symbol）而非完整字标。
* **禁用示例**：禁止对标识添加彩色描边、外发光、重投影；禁止在品牌色渐变上直接叠加低对比标识；禁止拉伸变形或旋转标识；禁止在 `#9D8EC7` 底上使用 `#F6F5F8` 标识（对比度仅 2.95:1，不可读）。

## **12.2 摄影与图片处理（Photo Treatment）**

为使第三方图片与品牌色和谐共处，规定统一的图片后处理滤镜配方：

* **紫调统一滤镜（Brand Tint）**：在图片上层叠加 `mix-blend-mode: soft-light` 的 `#C4B7DE`（浓度 12%~18%），或对图片执行 `filter: saturate(0.85) contrast(0.96)`，轻微降饱和以贴合莫兰迪克制感。
* **渐隐底边（Mist Fade）**：图片底部叠加 `linear-gradient(180deg, rgba(246,245,248,0) 0%, rgba(246,245,248,0.92) 100%)`，使图片自然融入晨雾白画布，避免硬边切割。
* **图片圆角**：遵循 `--radius-xl`（16px）至 `--radius-2xl`（20px），头像类使用 `--radius-full`。
* **暗色模式图片**：叠加 `rgba(18, 15, 28, 0.28)` 的极夜紫蒙版降低亮度，防止大图在暗底上刺眼。
* **占位图底色**：图片加载前使用 `#EDE9F3`（暗色 `#221D33`）作为占位，禁止使用纯灰。

## **12.3 插画语言（Illustration System）**

| 插画层级 | 构成方式 | 用色范围 | 应用场景 |
| :---- | :---- | :---- | :---- |
| **极简线稿（Line Art）** | `2px` 圆头描边，无填充或局部 8% 填充 | 描边 `#9D8EC7`，填充 `#DCD7E8` | 空状态、引导页、权限说明、错误页 |
| **几何弥散（Geometric Mist）** | 圆形与胶囊几何体 + 弥散光晕叠加 | 紫阶 + 至多 1 处晨曦微金 | 首屏 Hero、会员页、年度报告 |
| **双色图标插画** | 主体单色 + 阴影面单色 | 主 `#9D8EC7` / 辅 `#DCD7E8` | 功能介绍卡片、空状态 |
| **数据叙事插画** | 简化的图表形态 + 具象隐喻 | 图表序列色 | 数据看板空态、分析报告 |

* **配色纪律**：单幅插画中**最多使用 3 种色相**（紫阶内的多个明度视为同一色相），晨曦微金仅可出现 1 处作为视觉焦点。
* **禁止风格**：禁止使用高饱和扁平撞色插画（破坏克制感）、禁止使用真实照片与卡通人物混排、禁止带描边的拟物图标插画。

---

# **十三、 语义令牌分层架构与命名规范（Token Architecture）**

现有方案第五章直接给出扁平 CSS 变量，但缺少"基础令牌 → 语义令牌 → 组件令牌"的三层架构。分层架构的价值在于：**换肤、换端、换品牌色时只需修改语义层，组件层零改动**。

## **13.1 三层令牌模型**

```
┌─────────────────────────────────────────────────────────┐
│  L1 基础令牌 Primitive Tokens   （无业务含义，纯色值/数值）  │
│  --violet-500: #9D8EC7  |  --space-4: 16px             │
└───────────────────────────┬─────────────────────────────┘
                            ↓ 引用
┌─────────────────────────────────────────────────────────┐
│  L2 语义令牌 Semantic Tokens    （描述"角色"，与端无关）     │
│  --color-action-primary-bg  |  --color-text-body        │
└───────────────────────────┬─────────────────────────────┘
                            ↓ 引用
┌─────────────────────────────────────────────────────────┐
│  L3 组件令牌 Component Tokens   （绑定具体组件，可端侧覆写）  │
│  --btn-primary-bg  |  --table-header-bg                │
└─────────────────────────────────────────────────────────┘
```

**核心纪律**：组件样式**只允许引用 L2 语义令牌**，严禁直接引用 L1 基础色值（`var(--violet-500)`）。这样暗色模式切换只需覆写 L2 层，组件层代码一行不动。

## **13.2 语义令牌完整清单（亮色 / 暗色）**

```css
:root {
  /* ========== L1 基础令牌：品牌色阶（保持第五章定义不变） ========== */
  /* --violet-50 ~ --violet-950 / --gold-100 ~ --gold-900 / --neutral-* */

  /* ========== L2 语义令牌：背景与表面 ========== */
  --color-bg-canvas:          var(--violet-50);    /* 全局画布 */
  --color-bg-canvas-mobile:   #F2F0F6;             /* 手机端微加深画布 */
  --color-bg-surface:         #FFFFFF;             /* 卡片/弹窗表面 */
  --color-bg-surface-sunken:  var(--violet-100);   /* 下沉容器（侧栏/表头） */
  --color-bg-surface-raised:  #FFFFFF;             /* 浮起容器 */
  --color-bg-overlay:         rgba(27, 23, 41, 0.45);
  --color-bg-glass:           rgba(246, 245, 248, 0.78);

  /* ========== L2 语义令牌：文字 ========== */
  --color-text-primary:       var(--neutral-800);
  --color-text-secondary:     var(--neutral-600);
  --color-text-tertiary:      #736C87;             /* 修正：原 #A6A0B5 仅 2.32:1 */
  --color-text-placeholder:   var(--neutral-400);
  --color-text-disabled:      #C2BDD0;
  --color-text-inverse:       var(--violet-50);
  --color-text-brand:         var(--violet-700);   /* 浅底品牌文字 */
  --color-text-link:          var(--violet-700);   /* 修正：原 #7B6AA8 仅 4.33:1 */
  --color-text-accent-gold:   #8A6836;             /* 修正：原 #A88654 仅 3.12:1 */

  /* ========== L2 语义令牌：交互动作 ========== */
  --color-action-primary-bg:         var(--violet-700);   /* 白字安全 5.50:1 */
  --color-action-primary-bg-hover:   #685898;
  --color-action-primary-bg-active:  #5E4F8C;
  --color-action-primary-fg:         #FFFFFF;
  --color-action-emphasis-bg:        var(--violet-800);
  --color-action-emphasis-bg-hover:  #4E446E;
  --color-action-emphasis-bg-active: var(--violet-900);
  --color-action-secondary-bg:       transparent;
  --color-action-secondary-border:   var(--violet-200);
  --color-action-ghost-bg-hover:     rgba(220, 215, 232, 0.45);

  /* ========== L2 语义令牌：边框与焦点 ========== */
  --color-border-subtle:      var(--neutral-200);
  --color-border-strong:      #C4B7DE;
  --color-border-focus:       var(--violet-700);   /* 修正：需 >=3:1 图形对比 */
  --color-focus-ring:         rgba(111, 95, 160, 0.35);

  /* ========== L2 语义令牌：语义状态（文字安全版） ========== */
  --color-status-success-fg:  #3F7163;             /* v1.4：原 #4E8575 于浅底仅 3.77:1 */
  --color-status-warning-fg:  #8F6229;             /* 修正：原 #C99557 仅 2.44:1 */
  --color-status-error-fg:    #A8475B;             /* v1.4：原 #B04E62 于浅底仅 4.36:1 */
  --color-status-info-fg:     #5A6C91;
  --color-status-success-bg:  #EBF3F0;
  --color-status-warning-bg:  #F8F1E7;
  --color-status-error-bg:    #F7EAEB;
  --color-status-info-bg:     #EDF0F5;

  /* ========== L3 组件令牌（示例） ========== */
  --btn-primary-bg:           var(--color-action-primary-bg);
  --btn-primary-bg-hover:     var(--color-action-primary-bg-hover);
  --btn-primary-fg:           var(--color-action-primary-fg);
  --btn-radius:               var(--radius-md);
  --input-bg:                 #FFFFFF;
  --input-border:             var(--color-border-subtle);
  --input-border-focus:       var(--violet-500);
  --table-header-bg:          #F4F2F8;
  --table-row-hover-bg:       rgba(157, 142, 199, 0.06);
  --table-row-selected-bg:    rgba(157, 142, 199, 0.12);
  --nav-item-active-bg:       rgba(157, 142, 199, 0.14);
  --nav-item-active-fg:       var(--violet-800);
  --nav-item-indicator:       var(--violet-500);
  --card-bg:                  var(--color-bg-surface);
  --card-border:              var(--color-border-subtle);
  --card-radius:              var(--radius-lg);
  --card-shadow:              var(--shadow-low);
}

[data-theme="dark"] {
  --color-bg-canvas:          #1B1729;
  --color-bg-canvas-mobile:   #120F1C;
  --color-bg-surface:         #2A243D;
  --color-bg-surface-sunken:  #221D33;
  --color-bg-surface-raised:  #342D4B;
  --color-bg-overlay:         rgba(10, 8, 16, 0.70);
  --color-bg-glass:           rgba(27, 23, 41, 0.82);

  --color-text-primary:       #ECE9F2;
  --color-text-secondary:     #A9A2BA;
  --color-text-tertiary:      #938CA6;             /* 修正：原 #6E6782 于卡片上仅 2.77:1 */
  --color-text-placeholder:   #7D7690;
  --color-text-disabled:      #4E4861;
  --color-text-inverse:       #221D33;
  --color-text-brand:         #C4B7E6;
  --color-text-link:          #B3A4DB;
  --color-text-accent-gold:   #EBD4AE;

  --color-action-primary-bg:         #B3A4DB;
  --color-action-primary-bg-hover:   #C4B7E6;
  --color-action-primary-bg-active:  #9D8EC7;
  --color-action-primary-fg:         #1B1729;
  --color-action-emphasis-bg:        #ECE9F2;
  --color-action-emphasis-bg-hover:  #FFFFFF;
  --color-action-emphasis-bg-active: #DCD7E8;
  --color-action-secondary-border:   #352E4A;
  --color-action-ghost-bg-hover:     rgba(53, 46, 74, 0.65);

  --color-border-subtle:      #352E4A;
  --color-border-strong:      #4D436B;
  --color-border-focus:       #B3A4DB;
  --color-focus-ring:         rgba(179, 164, 219, 0.40);

  --color-status-success-fg:  #7BB5A3;
  --color-status-warning-fg:  #E0B075;
  --color-status-error-fg:    #DE7E8F;
  --color-status-info-fg:     #8FA1C4;
  --color-status-success-bg:  #1F332D;
  --color-status-warning-bg:  #382B1D;
  --color-status-error-bg:    #381E24;
  --color-status-info-bg:     #212836;

  --input-bg:                 #221D33;
  --input-border:             #352E4A;
  --table-header-bg:          #221D33;
  --table-row-hover-bg:       rgba(179, 164, 219, 0.08);
  --table-row-selected-bg:    rgba(179, 164, 219, 0.15);
  --nav-item-active-bg:       rgba(179, 164, 219, 0.16);
  --nav-item-active-fg:       #FFFFFF;
  --nav-item-indicator:       #B3A4DB;
}
```

## **13.3 命名规范（Naming Convention）**

| 层级 | 命名模式 | 示例 | 规则 |
| :---- | :---- | :---- | :---- |
| **L1 基础** | `--{类别}-{色相}-{阶梯}` | `--violet-500`、`--gold-300`、`--space-4` | 纯描述色值与数值，不含任何业务语义。 |
| **L2 语义** | `--color-{角色}-{属性}-{状态}` | `--color-action-primary-bg-hover` | 角色来自固定的 12 个词表（`bg`/`surface`/`text`/`border`/`action`/`status`/`focus`/`shadow`/`gradient`/`icon`/`chart`/`brand`）。 |
| **L3 组件** | `--{组件}-{部位}-{属性}-{状态}` | `--btn-primary-bg`、`--table-row-selected-bg` | 组件名使用小写连字符，与代码库组件名保持一致。 |

* **禁止行为**：禁止在 L2/L3 令牌名中出现具体色相词（如 `--text-violet`），否则换品牌色时语义层失效。
* **状态后缀统一词表**：`default`（可省略）/ `hover` / `active` / `focus` / `disabled` / `selected` / `error` / `loading`。

---

# **十四、 层级深度、Z-Index 与响应式断点（Layering & Breakpoints）**

现有方案定义了"表面海拔"（明度层级），但缺少**层叠顺序（Z-Index）**规范，这是跨端浮层错乱、遮罩失效的高频根因。

## **14.1 Z-Index 层级令牌**

| 层级 Token | 数值 | 承载元素 | 说明 |
| :---- | :---- | :---- | :---- |
| `--z-base` | `0` | 常规文档流内容 | — |
| `--z-raised` | `10` | 悬浮卡片、Sticky 表头 | 页面内局部提升 |
| `--z-nav` | `100` | 顶部导航栏、侧边栏、底部 TabBar | 固定导航层 |
| `--z-dropdown` | `200` | 下拉菜单、Select 面板、日期选择器 | 依附于导航之下 |
| `--z-sticky` | `300` | 表格吸顶行、页面内吸底操作条 | 滚动时保持可见 |
| `--z-drawer` | `400` | 侧边抽屉、底部抽屉（Bottom Sheet） | — |
| `--z-overlay` | `500` | 模态弹窗遮罩（Backdrop） | — |
| `--z-modal` | `510` | 模态弹窗本体 | 紧随遮罩之上 |
| `--z-popover` | `520` | 弹窗内浮出的 Tooltip / Popconfirm | 必须高于弹窗 |
| `--z-toast` | `600` | 全局 Toast 通知 | 最高层级，但不得遮挡系统级对话框 |
| `--z-tooltip` | `700` | 全局 Tooltip、命令面板（Cmd+K） | 顶级 |
| `--z-drag` | `800` | 拖拽中的元素、文件上传预览 | 拖拽态临时提升 |

* **纪律**：严禁在业务代码中硬编码 `z-index: 9999` 之类的魔法数字，一律使用上表令牌。新增层级须走设计系统评审。
* **层叠上下文隔离**：浮层容器必须创建独立层叠上下文（`isolation: isolate` 或 `transform: translateZ(0)`），防止子元素的 z-index 泄漏到父级之上造成"弹窗被表格吸顶行盖住"。

## **14.2 响应式断点与端侧适配**

| 断点 Token | 宽度范围 | 典型设备 | 布局策略 |
| :---- | :---- | :---- | :---- |
| `--bp-xs` | `< 480px` | 小屏手机 | 单列流，容器内边距 `16px` |
| `--bp-sm` | `480px ~ 767px` | 大屏手机 / 折叠屏内屏 | 单列流，容器内边距 `20px` |
| `--bp-md` | `768px ~ 1023px` | 平板竖屏 | 双列栅格，容器内边距 `24px` |
| `--bp-lg` | `1024px ~ 1439px` | 平板横屏 / 小笔记本 | 三列栅格，侧边栏可折叠 |
| `--bp-xl` | `1440px ~ 1919px` | 桌面显示器 | 完整布局，侧边栏固定 |
| `--bp-2xl` | `≥ 1920px` | 大屏 / 4K | 内容区限宽 `1440px`，两侧留白露出弥散光晕 |

* **流式与固定栅格**：Web 端采用 12 列流式栅格（列宽自适应 + 固定 Gutter），桌面应用采用固定像素栅格（`8px` 步进）。
* **内容限宽**：正文阅读区最大宽度 `760px`，数据表格区最大宽度 `1440px`，超出后横向滚动而非无限拉伸。
* **触控适配**：在 `--bp-md` 及以下断点，所有可交互元素最小点击区域为 `44×44px`（iOS HIG）/ `48×48dp`（Material），即使视觉尺寸更小也需通过透明内边距扩展热区。

---

# **十五、 数据可视化扩展色阶（Extended Data Visualization）**

第六章 6.4 仅定义了 5 个分类序列色，但实际数据产品还需要**顺序色阶**（热力图/密度图）、**发散色阶**（正负对比）和**超过 5 序列的分类方案**。

## **15.1 分类序列色（修正版，含对比度校验）**

原方案中第一序列 `#9D8EC7` 在雾白底上仅 `2.71:1`，低于 WCAG 非文本图形 `3:1` 要求；修正为带描边的双保险方案：

| 序列 | 亮色填充 | 亮色描边（1.5px） | 暗色填充 | 语义定位 | 亮色填充对比度 |
| :---- | :---- | :---- | :---- | :---- | :---- |
| **1** | `#9D8EC7` | `#6F5FA0` | `#B3A4DB` | 核心主指标 | 2.71 + 描边 5.06 |
| **2** | `#5F7196` | `#4A5A7C` | `#95A5C2` | 对比/基准指标 | 4.51 |
| **3** | `#4E8575` | `#3D6B5E` | `#82BFA9` | 辅助维度 | 3.92 |
| **4** | `#8A6836` | `#70532A` | `#EBD4AE` | 高光/目标阈值 | 4.70 |
| **5** | `#9A7189` | `#7D5A6E` | `#CFA9BF` | 补充分类 | 3.79 |

* **强制描边规则**：当图形填充色与背景对比度低于 `3:1` 时（如序列 1 的烟霞紫），**必须**叠加 `1.5px` 描边，描边色取同色相深两阶。
* **超过 5 序列的降级策略**：优先改用**分组 + 形状编码**（同一组内用实线/虚线/点划线区分），其次改用**小多图（Small Multiples）**拆分。禁止通过生成 10+ 种随机色相来区分序列。

## **15.2 顺序色阶（Sequential Scale）**

用于热力图、密度图、地图等单变量强度表达，**严格沿用品牌紫阶**，不引入新色相：

| 强度 | 0% | 20% | 40% | 60% | 80% | 100% |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| **亮色模式** | `#F6F5F8` | `#EDE9F3` | `#DCD7E8` | `#C4B7DE` | `#9D8EC7` | `#6F5FA0` |
| **暗色模式** | `#1B1729` | `#221D33` | `#2A243D` | `#342D4B` | `#4D436B` | `#6F5FA0` |

* **数值标注规则**：色块内叠加数值时，底色明度高于 `#C4B7DE`（含）使用 `#2A2636` 文字，更深则使用 `#FFFFFF`。顺序色阶上的白字在 `#9D8EC7` 上仅 `2.95:1`，**该档位禁止叠加白字**，须改用深色文字或外置标注。

## **15.3 发散色阶（Diverging Scale）**

用于正负对比（盈亏、增减、偏离基准）：

| 方向 | 强 | 中 | 弱 | 零点 | 弱 | 中 | 强 |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| **亮色模式** | `#5B9483` | `#8ABBA9` | `#C6DDD5` | `#F1F0F5` | `#E8C9D0` | `#D59AA7` | `#B04E62` |
| **暗色模式** | `#7BB5A3` | `#5B8F7E` | `#3E6357` | `#2A243D` | `#6B3A45` | `#A3546A` | `#DE7E8F` |

* **零点中性色**：使用 `#F1F0F5`（亮）/ `#2A243D`（暗）而非纯白/纯黑，保持紫调一致性。
* **正负语义方向**：中国金融场景遵循**涨红跌绿**惯例，即正值用暖色（`#B04E62` 系）、负值用冷色（`#5B9483` 系）。海外市场产品需在配置中反转映射，**不得硬编码**。

## **15.4 图表文字与图例规范**

| 元素 | 规范 |
| :---- | :---- |
| **坐标轴刻度文字** | `#635D73`（亮）/ `#A9A2BA`（暗），字号不小于 `11px`，必须开启 `tabular-nums` |
| **图例位置** | 默认置于图表下方或右侧，禁止覆盖在数据密集区上方 |
| **图例交互** | 点击图例可切换序列显隐；hover 图例时对应序列高亮、其余降为 `opacity: 0.35` |
| **数据标签** | 仅在数据点少于 12 个时直接标注，否则依赖 Tooltip |
| **空数据态** | 图表区展示极简线稿插画 + "暂无数据"文案，坐标轴保留但置灰 |
| **加载态** | 使用骨架屏而非旋转加载器，骨架形状与真实图表轮廓一致 |

---

# **十六、 代码与富文本展示色板（Code & Rich Text）**

方案定位包含"内容文档平台"，但缺少代码块、引用块、标记高亮等富文本元素的色彩规范。这些元素若沿用通用主题色会与品牌紫冲突。

## **16.1 代码块与语法高亮**

| 元素 | 亮色模式 | 暗色模式 | 说明 |
| :---- | :---- | :---- | :---- |
| **代码块底色** | `#F4F2F8` | `#1B1729` | 比画布略深（亮）或略浅（暗）以形成下沉感 |
| **代码块描边** | `1px solid #E8E5F0` | `1px solid #352E4A` | — |
| **行内代码底色** | `rgba(157, 142, 199, 0.12)` | `rgba(179, 164, 219, 0.16)` | 圆角 `--radius-xs` |
| **行内代码文字** | `#6F5FA0` | `#C4B7E6` | — |
| **行号** | `#635D73` | `#938CA6` | 等宽字体，不可选中。**v1.6 修订**：原 `#A6A0B5` / `#4E4861` 仅 `2.27:1` / `2.02:1`（后者已接近不可见）。亮色**不可**用 `neutral-500` `#736C87`——代码块底 `#F4F2F8` 比雾白深，其上仅 `4.48:1` 差一线，故与注释同用 `neutral-600`（`5.65:1`）；暗色用 `neutral-500`（`5.45:1`）以保持行号弱于注释（亮度比 `1.31`） |
| **当前行高亮** | `rgba(157, 142, 199, 0.10)` | `rgba(179, 164, 219, 0.12)` | 左侧 `2px` 烟霞紫指示条 |
| **选中代码高亮** | `rgba(157, 142, 199, 0.22)` | `rgba(179, 164, 219, 0.28)` | — |

**语法高亮 Token（Syntax Palette）**：

| 语法角色 | 亮色 | 暗色 | 备注 |
| :---- | :---- | :---- | :---- |
| 关键字 / 保留字 | `#7E4F8F` | `#C4B7E6` | 品牌紫深化 |
| 字符串 | `#4E8575` | `#82BFA9` | 青瓷绿 |
| 数字 / 常量 | `#8A6836` | `#EBD4AE` | 暮金棕 |
| 函数 / 方法名 | `#5F7196` | `#95A5C2` | 碎冰蓝灰 |
| 类型 / 类名 | `#9A7189` | `#CFA9BF` | 暮云藕粉 |
| 注释 | `#635D73` | `#A9A2BA` | 斜体，弱化。**v1.6 修订**：原 `#8C859E` / `#6E6782` 仅 `3.17:1` / `3.27:1`——注释是要读的内容而非装饰，须 ≥`4.5:1`；现为 `5.65:1` / `7.13:1`，与代码前景 `#2A2636` / `#ECE9F2` 仍保持 `2.34` / `2.04` 倍亮度差，"弱化"层级不塌 |
| 运算符 / 标点 | `#635D73` | `#A9A2BA` | — |
| 变量 / 标识符 | `#2A2636` | `#ECE9F2` | 默认前景 |

* **字体**：代码统一使用 `--font-mono`，字号 `13px`，行高 `1.6`，必须启用连字（`font-variant-ligatures: normal`）但禁用花式连字。

## **16.2 富文本元素**

| 元素 | 亮色规范 | 暗色规范 |
| :---- | :---- | :---- |
| **引用块（Blockquote）** | 左侧 `3px` `#9D8EC7` 竖线 + 底色 `#FAF9FC` + 文字 `#635D73` | 左侧 `3px` `#B3A4DB` + 底色 `#221D33` + 文字 `#A9A2BA` |
| **文字高亮标记（Mark）** | 底色 `#FBF6EE`（金辉浅底）+ 文字 `#2A2636` + 底部 `2px` `#E2C89F` 下划线 | 底色 `rgba(238, 216, 183, 0.20)` + 文字 `#ECE9F2` + 下划线 `#EBD4AE` |
| **删除线（Del）** | 文字 `#A6A0B5` + 删除线 `#C4B7DE` | 文字 `#6E6782` + 删除线 `#4D436B` |
| **链接（Link）** | `#6F5FA0` + 悬停下划线 `#9D8EC7` | `#B3A4DB` + 悬停下划线 `#C4B7E6` |
| **分隔线（HR）** | `1px` `#E8E5F0`，上下各 `24px` 间距 | `1px` `#352E4A` |
| **表格（文档内）** | 表头 `#F4F2F8` / 边框 `#E8E5F0` | 表头 `#221D33` / 边框 `#352E4A` |
| **代码内联键盘键（Kbd）** | 见 6.11 键帽规范 | 见 6.11 键帽规范 |

---

# **十七、 系统级集成与端侧适配（System Integration）**

方案第三章讨论了三端视觉策略，但缺少与操作系统原生机制的集成规范。这是"看起来像网页套壳"与"像原生应用"的分水岭。

## **17.1 状态栏、导航栏与安全区**

| 端侧 | 元素 | 规范 |
| :---- | :---- | :---- |
| **iOS** | 状态栏文字 | 亮色背景下使用深色文字（`UIStatusBarStyleDarkContent`）；深色背景使用浅色文字 |
| **iOS** | 顶部安全区 | 背景必须延伸至状态栏下方（`edgesForExtendedLayout`），使用毛玻璃材质而非硬色块 |
| **iOS** | 底部 Home Indicator 区 | 底部 TabBar 背景需延伸至安全区外，避免 Home Indicator 区域出现割裂色块 |
| **iOS** | 动态岛 / 灵动岛 | 全屏内容（如视频、沉浸式阅读）需预留 `safeAreaInsets.top`，不得被遮挡 |
| **Android** | 状态栏 | 开启边到边（Edge-to-Edge），状态栏透明 + 图标颜色随背景明暗自动切换 |
| **Android** | 导航栏 | 浅色主题下导航栏使用 `#F6F5F8` 并禁用强制对比度护栏；手势导航条区域留白 `16dp` |
| **Android** | 折叠屏 | 折叠铰链区（`displayFeatures`）两侧内容需留出 `16dp` 避让，禁止内容跨越铰链 |
| **通用** | 沉浸式内容 | 滚动时导航栏由透明渐变为毛玻璃，过渡需 `200ms`，禁止硬切 |

## **17.2 桌面端窗口与系统控件**

| 元素 | Windows | macOS | 说明 |
| :---- | :---- | :---- | :---- |
| **标题栏** | 使用 `Mica` 材质，底色调 `#DCD7E8`；标题文字 `#2A2636` | 使用 `Vibrancy` 材质（`.sidebar` 样式），底色调 `#EDE9F3` | 桌面端标题栏文字不使用品牌紫，保持中性 |
| **窗口控件按钮** | 跟随系统原生尺寸与位置，不重绘 | 保留原生红黄绿三色，禁止改为品牌紫（破坏用户肌肉记忆） | 关闭/最小化/最大化按钮属于系统级语义，不得品牌化 |
| **窗口圆角** | Windows 11 原生圆角 `8px` | 原生圆角 | 不自定义，避免与系统窗口管理冲突 |
| **右键菜单** | 使用系统原生菜单样式 | 使用系统原生菜单样式 | 仅在菜单项图标与分隔线上做品牌化 |
| **滚动条** | 使用细滚动条（`scrollbar-width: thin`），轨道透明，滑块 `#C4B7DE`（hover `#9D8EC7`） | 系统原生 overlay 滚动条 | 桌面端可常显，手机端必须 overlay 自动隐藏 |
| **文本选区** | 选区底色 `rgba(157, 142, 199, 0.28)`，选中文字 `#2A2636` | 同左 | 使用 `::selection` 统一覆盖 |
| **光标色** | `#9D8EC7`（暗色 `#B3A4DB`） | 同左 | 使用 `caret-color` |
| **系统托盘图标** | 单色 `#3B3355` / 深色模式 `#F6F5F8` | 同左 | 托盘图标必须提供单色版本，不可依赖彩色 |
| **拖放反馈** | 拖拽目标高亮：`2px dashed #9D8EC7` + 底色 `rgba(157,142,199,0.08)` | 同左 | — |

## **17.3 打印与导出（Print & Export）**

| 场景 | 规范 |
| :---- | :---- |
| **打印样式** | 强制白底黑字，移除所有背景色、渐变、阴影与毛玻璃；链接保留并附上 URL 脚注 |
| **打印页眉页脚** | 使用 `#2A2636` 文字，不使用品牌紫（多数打印机色彩还原不稳定） |
| **PDF 导出** | 保留品牌色与渐变，但毛玻璃必须降级为不透明实色（PDF 不支持 `backdrop-filter`） |
| **图片导出（图表）** | 使用 `@2x` 分辨率，背景使用 `#F6F5F8` 而非透明（防止在深色聊天软件中不可读） |
| **深色模式导出** | 默认导出亮色版本；若用户明确选择深色，需在文件名标注 `-dark` |

---

# **十八、 密度模式与无障碍焦点管理（Density & A11y Focus）**

## **18.1 密度模式（Density Modes）**

桌面生产力软件常需支持高信息密度，方案应提供密度切换能力而非固定单一密度：

| 密度模式 | 行高 | 控件高度 | 卡片内边距 | 适用场景 |
| :---- | :---- | :---- | :---- | :---- |
| **Compact 紧凑** | `32px` | `28px` | `12px` | 数据密集表格、后台管理系统、专业工具 |
| **Default 标准** | `40px` | `36px` | `16px` | 绝大多数场景的默认选择 |
| **Comfortable 宽松** | `48px` | `44px` | `20px` | 移动端、触屏设备、无障碍增强模式 |

* **实现方式**：密度通过 CSS 变量 `--density-*` 统一缩放，**不得**通过 `transform: scale()` 或 `zoom` 实现（会导致文字渲染发虚、点击热区错位）。
* **移动端约束**：手机端强制使用 `Comfortable` 密度，最小可点击高度 `44px`，即使产品整体为紧凑风格也不得低于此值。

## **18.2 焦点管理与键盘导航**

| 规范项 | 要求 |
| :---- | :---- |
| **焦点可见性** | 任何可通过键盘聚焦的元素必须有可见焦点环，禁止使用 `outline: none` 且不提供替代方案 |
| **焦点环样式** | `2px solid` + `2px` 偏移，亮色使用 `#6F5FA0`（对比度 5.06:1），暗色使用 `#B3A4DB` |
| **焦点环圆角** | 跟随元素自身圆角（`outline-offset` 配合 `border-radius`） |
| **焦点陷阱** | 模态弹窗打开时焦点必须锁定在弹窗内（Focus Trap），关闭后焦点返回触发元素 |
| **Tab 顺序** | 严格遵循视觉顺序，禁止使用正数 `tabindex` 改变顺序 |
| **跳过链接** | 页面顶部提供"跳至主要内容"链接，聚焦时可见 |
| **快捷键** | 命令面板统一 `Cmd/Ctrl + K`；`Esc` 关闭最上层浮层；表格支持方向键导航 |
| **减少动态效果** | 响应 `prefers-reduced-motion: reduce`，将所有位移/缩放动画降级为纯透明度变化或直接移除 |
| **屏幕阅读器** | 图标按钮必须有 `aria-label`；状态变化使用 `aria-live` 区域通知；装饰性图标标记 `aria-hidden="true"` |

## **18.3 色觉障碍友好性**

| 色觉类型 | 受影响颜色 | 补偿策略 |
| :---- | :---- | :---- |
| **红绿色盲（Deuteranopia / Protanopia）** | 成功绿 vs 错误红 | 语义状态必须同时使用**图标 + 文字 + 颜色**三重编码，禁止仅靠红绿区分 |
| **蓝黄色盲（Tritanopia）** | 碎冰蓝灰 vs 烟霞紫 | 图表序列 1 与序列 2 需同时使用实线/虚线区分 |
| **全色盲（Achromatopsia）** | 所有色相 | 关键信息必须有明度差异或文字标注 |

* **强制规则**：任何"仅通过颜色传达的信息"都是缺陷。校验方式：将界面截图转为灰度后，所有状态仍应可辨识。

---

# **十九、 色彩搭配禁忌与正确示例（Do's & Don'ts）**

## **19.1 十条色彩红线（严禁）**

| # | 禁忌行为 | 原因 | 正确做法 |
| :---- | :---- | :---- | :---- |
| 1 | 在 `#9D8EC7` 烟霞紫底上直接使用白色文字 | 对比度仅 `2.95:1`，低于 WCAG AA 大字最低 `3:1` | 改用 `#221D33` 深紫字（`5.52:1`）或加深底色至 `#6F5FA0`（`5.50:1`） |
| 2 | 使用 `#A6A0B5` 作为 12px 正文或帮助说明文字 | 对比度仅 `2.32:1`，完全不可读 | 改用 `#736C87`（`4.58:1`）或 `#635D73`（`5.78:1`） |
| 3 | 使用 `#C99557` 警告色直接写在雾白底上 | 对比度仅 `2.44:1` | 改用 `#8F6229`（`4.90:1`），原色仅用于图标或色块 |
| 4 | 将晨曦微金 `#E2C89F` 用作大面积背景或浅底文字 | 对比度仅 `1.49:1`，近乎不可见 | 仅用于徽章描边、图标点缀、深紫底上的文字（`7.26:1`） |
| 5 | 使用纯黑 `#000000` 作为文字色或遮罩色 | 破坏品牌紫调，产生生硬机械感 | 使用 `#221D33` 或 `#3B3355` |
| 6 | 使用纯灰（`#808080` 等）作为中性色 | 与品牌色相冲突，导致界面"发脏" | 严格使用含紫偏移的 `neutral-*` 色阶 |
| 7 | 在浅底上使用 `#9D8EC7` 作为小号文字 | 对比度 `2.71:1` | 浅底品牌文字一律使用 `#6F5FA0` 或更深 |
| 8 | 使用透明度降低来表现禁用态（如 `opacity: 0.4`） | 会透出底层杂色，产生脏污感 | 使用实色禁用态（`#E8E5F0` 底 + `#A6A0B5` 字） |
| 9 | 图表使用超过 5 种色相区分序列 | 序列过多无法辨识，且必然出现对比度不足 | 改用分组 + 线型编码，或拆分为小多图 |
| 10 | 在同一界面同时出现品牌紫与高饱和第三方品牌色 | 破坏克制感，产生色彩打架 | 第三方 logo 置于中性色容器内，或统一降低饱和度 |

## **19.2 正确搭配速查（对比度已验证）**

| 场景 | 前景 | 背景 | 对比度 | 等级 |
| :---- | :---- | :---- | :---- | :---- |
| 正文 | `#2A2636` | `#F6F5F8` | `13.53:1` | AAA |
| 正文（卡片内） | `#2A2636` | `#FFFFFF` | `14.70:1` | AAA |
| 二级正文 | `#635D73` | `#F6F5F8` | `5.78:1` | AA |
| 辅助说明（修正） | `#736C87` | `#F6F5F8` | `4.58:1` | AA |
| 链接（修正） | `#6F5FA0` | `#F6F5F8` | `5.06:1` | AA |
| 主按钮文字 | `#FFFFFF` | `#6F5FA0` | `5.50:1` | AA |
| 强调按钮文字 | `#FFFFFF` | `#3B3355` | `11.73:1` | AAA |
| 烟霞紫按钮文字 | `#221D33` | `#9D8EC7` | `5.52:1` | AA |
| 微金点缀于深紫 | `#E2C89F` | `#3B3355` | `7.26:1` | AAA |
| 暗色正文 | `#ECE9F2` | `#1B1729` | `14.57:1` | AAA |
| 暗色辅助（修正） | `#938CA6` | `#2A243D` | `4.61:1` | AA |
| 暗色主按钮文字 | `#1B1729` | `#B3A4DB` | `7.70:1` | AAA |

---

# **二十、 设计系统治理、版本与迁移（Governance, Versioning & Migration）**

## **20.1 版本管理**

| 版本类型 | 变更范围 | 示例 | 发布要求 |
| :---- | :---- | :---- | :---- |
| **Patch（x.y.Z）** | 修正文案、补充示例、修正错误色值 | 将 `#C4B9DE` 笔误修正为 `#C4B7DE` | 无需评审，直接发布 |
| **Minor（x.Y.0）** | 新增令牌、新增组件变体，不破坏现有接口 | 新增 `--z-drag` 层级令牌 | 设计 + 前端双方确认 |
| **Major（X.0.0）** | 删除/重命名令牌、改变现有色值、调整组件行为 | 主按钮底色由 `#9D8EC7` 改为 `#6F5FA0` | 需提供迁移指南与至少一个大版本的过渡期 |

* **令牌弃用流程**：标记为 `@deprecated` → 保留至少 1 个 Major 版本 → 在弃用版本中打印控制台警告 → 下一 Major 版本移除。
* **变更日志**：每次发布记录变更类型、影响范围、迁移方式，并附上视觉对比截图。

## **20.2 设计工具与代码同步**

| 环节 | 工具建议 | 同步机制 |
| :---- | :---- | :---- |
| **设计侧** | Figma Variables 或 Tokens Studio | 令牌以 W3C Design Tokens JSON 为单一事实来源 |
| **构建侧** | Style Dictionary | 从 JSON 编译生成 CSS 变量、Swift、Kotlin、XAML 等多端产物 |
| **校验** | CI 中执行对比度校验脚本 | 任何新增色值组合自动校验对比度，不达标则 CI 失败 |
| **文档** | 从令牌自动生成色板与组件文档 | 避免文档与代码不同步 |

## **20.3 存量项目迁移指南**

| 迁移阶段 | 动作 | 风险控制 |
| :---- | :---- | :---- |
| **阶段 1：盘点** | 扫描代码库中所有硬编码色值，按使用频次排序 | 只读扫描，不改动代码 |
| **阶段 2：建立映射** | 将硬编码色值映射到最近的语义令牌，无法映射的标记为待决策 | 输出映射表供评审 |
| **阶段 3：低风险替换** | 先替换出现频次最高且语义明确的色值（背景、正文、边框） | 每批不超过 50 处，逐批回归测试 |
| **阶段 4：组件令牌化** | 将组件内的直接色值引用改为 L3 组件令牌 | 配合视觉回归测试（截图比对） |
| **阶段 5：暗色模式** | 补齐 `[data-theme="dark"]` 覆写层 | 先在单一页面验证再全量推开 |
| **阶段 6：清理** | 移除不再使用的旧色值与过渡样式 | 确认无引用后删除 |

* **视觉回归测试**：迁移前后对关键页面做截图比对，差异超过阈值需人工确认。
* **灰度发布**：优先在非核心页面（如设置页、关于页）试点，验证无误后再推广到核心链路。

---

# **附录 A、 对比度实测矩阵与色值修订建议**

以下数据基于 WCAG 2.1 相对亮度公式实测计算，供落地时直接引用。

## **A.1 现有方案色值实测结果**

| 前景 | 背景 | 对比度 | 等级 | 判定 |
| :---- | :---- | :---- | :---- | :---- |
| `#2A2636` | `#F6F5F8` | `13.53:1` | AAA | ✅ 通过 |
| `#2A2636` | `#FFFFFF` | `14.70:1` | AAA | ✅ 通过 |
| `#635D73` | `#F6F5F8` | `5.78:1` | AA | ✅ 通过 |
| `#635D73` | `#FFFFFF` | `6.28:1` | AA | ✅ 通过 |
| `#A6A0B5` | `#F6F5F8` | `2.32:1` | — | ❌ **不通过**，需修订 |
| `#9D8EC7` | `#F6F5F8` | `2.71:1` | — | ❌ **不通过**（作文字时） |
| `#FFFFFF` | `#9D8EC7` | `2.95:1` | — | ❌ **不通过**，需修订 |
| `#FFFFFF` | `#8776B5` | `3.97:1` | AA大字 | ⚠️ 仅可用于 ≥18px 大字 |
| `#FFFFFF` | `#6F5FA0` | `5.50:1` | AA | ✅ 通过 |
| `#FFFFFF` | `#3B3355` | `11.73:1` | AAA | ✅ 通过 |
| `#3B3355` | `#F6F5F8` | `10.80:1` | AAA | ✅ 通过 |
| `#6F5FA0` | `#F6F5F8` | `5.06:1` | AA | ✅ 通过 |
| `#7B6AA8` | `#F6F5F8` | `4.33:1` | AA大字 | ⚠️ 未达方案自称的 4.5:1 |
| `#53486F` | `#F6F5F8` | `7.66:1` | AAA | ✅ 通过 |
| `#A88654` | `#F6F5F8` | `3.12:1` | AA大字 | ⚠️ 仅可用于大字 |
| `#E2C89F` | `#F6F5F8` | `1.49:1` | — | ❌ **不通过**，禁止作文字 |
| `#E2C89F` | `#3B3355` | `7.26:1` | AAA | ✅ 通过（深底点缀） |
| `#5D9685` | `#F6F5F8` | `3.14:1` | AA大字 | ⚠️ 仅可用于大字 |
| `#C99557` | `#F6F5F8` | `2.44:1` | — | ❌ **不通过**，需修订 |
| `#C25E70` | `#F6F5F8` | `3.77:1` | AA大字 | ⚠️ 仅可用于大字 |
| `#7082A6` | `#F6F5F8` | `3.56:1` | AA大字 | ⚠️ 仅可用于大字 |
| `#ECE9F2` | `#1B1729` | `14.57:1` | AAA | ✅ 通过 |
| `#A9A2BA` | `#1B1729` | `7.13:1` | AAA | ✅ 通过 |
| `#6E6782` | `#2A243D` | `2.77:1` | — | ❌ **不通过**（卡片上） |
| `#B3A4DB` | `#1B1729` | `7.70:1` | AAA | ✅ 通过 |
| `#1B1729` | `#B3A4DB` | `7.70:1` | AAA | ✅ 通过 |
| `#7BB5A3` | `#1B1729` | `7.48:1` | AAA | ✅ 通过 |
| `#DE7E8F` | `#1B1729` | `6.23:1` | AA | ✅ 通过 |
| `#E0B075` | `#1B1729` | `8.86:1` | AAA | ✅ 通过 |

## **A.2 关键修订建议（优先级排序）**

### **优先级 P0：主按钮文字对比度（影响全端核心转化路径）**

**问题**：6.1 原定义主按钮为 `#9D8EC7` 底 + `#FFFFFF` 字，实测仅 `2.95:1`，低于 WCAG AA 大字最低门槛 `3:1`，在户外强光下几乎不可读。

**✅ 已于 v1.2 采纳方案 A 并落地**：6.1 主按钮规范与第五章 CSS 令牌均已修订完成。

| 方案 | 主按钮 Default | Hover | Active | 文字色 | 对比度 | 状态 |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| **方案 A：保留品牌色，改深色文字** | `#9D8EC7` | `#B3A4DB` | `#C4B7DE` | `#221D33` | `5.52:1` | ✅ **已采纳** |
| **方案 B：加深底色，保留白字** | `#6F5FA0` | `#685898` | `#5E4F8C` | `#FFFFFF` | `5.50:1` | 未采纳（备选） |

方案 A 保留 `#9D8EC7` 作为品牌视觉锚点的核心价值，同时解决可读性问题。若产品定位为金融/政务等对可读性要求极高的场景，可改用方案 B。

**已落地的具体改动**：

* 6.1 主按钮 Default / Hover / Active 三行文字色由 `#FFFFFF` 改为 `#221D33`，填充阶梯改为 `#9D8EC7` → `#B3A4DB` → `#C4B7DE`。
* 第五章 `--text-on-brand` 由 `#FFFFFF` 改为 `#221D33`，新增 `--text-on-deep: #FFFFFF`。
* 第五章新增 `--btn-primary-*` 与 `--btn-deep-*` 按钮组件令牌（亮色 + 暗色共 16 个）。
* 6.1 表格下方新增方案 A 修订说明，含 Active 逐级提亮的设计依据与可选变体。
* 顺带修正 6.1 暗色 Active 的笔误色值 `#9E8EC9` → `#9D8EC7`。

### **优先级 P0：辅助文字与占位符**

**✅ 已于 v1.3 落地**。

| 元素 | 原值 | 原对比度 | 落地值 | 新对比度 | 适用说明 |
| :---- | :---- | :---- | :---- | :---- | :---- |
| `text-caption` 辅助说明 | `#A6A0B5` | `2.32:1` | **`#736C87`** | `4.58:1` | 12px 帮助文案、时间戳必须使用此值 |
| 占位符 Placeholder | `#A6A0B5` | `2.32:1` | `#A6A0B5`（保留） | `2.32:1` | 占位符不属于必读内容，WCAG 豁免；但需保证输入后文字为 `#2A2636` |
| 暗色辅助文字（卡片上） | `#6E6782` | `2.77:1` | **`#938CA6`** | `4.61:1` | 暗色模式下放置在 `#2A243D` 卡片上的辅助文字 |
| 暗色占位符 | `#6E6782` | — | **`#7D7690`** | `3.77:1` | 暗色占位符可略深 |

**已落地的具体改动**：

* 2.4 中性色阶新增 `neutral-500`（亮 `#736C87` / 暗 `#938CA6`），`neutral-400` 暗色值改为 `#7D7690` 并标注"仅限 WCAG 豁免项"。
* 第五章新增 `--text-tertiary`（亮 `#736C87` / 暗 `#938CA6`），暗色 `--text-muted` 修订为 `#7D7690`。
* 9.1 `text-caption`、6.10 下拉分组标题（9pt）、6.12 分割线居中文案（10pt）三处必读小字改用 `neutral-500`。
* 6.9 步骤条"未开始"文字改用 `neutral-600` `#635D73`（`5.25:1`）——其底色 `#EDE9F3` 比雾白深，`#736C87` 在其上仅 `4.16:1` 不达标。
* 6.2 输入框 Default / Focus / Error 三行暗色占位符由 `#6E6782` 改为 `#7D7690`；禁用态保持 `#6E6782` / `#4E4861` 不变（豁免项）。

> **实施要点**：`--text-muted` 与 `--text-tertiary` 的职责必须严格区分——前者只用于占位符与禁用态（豁免项），**凡用户需要阅读的小字一律用 `--text-tertiary`**。这是本次 P0 修订的核心纪律。

### **优先级 P1：语义色文字版**

**✅ 已于 v1.4 落地**。

| 语义 | 色块/图标用（原值） | 文字用（落地值） | 最差对比度 | 校验背景 |
| :---- | :---- | :---- | :---- | :---- |
| 成功 | `#5D9685`（3.14:1） | **`#3F7163`** | `4.96:1` | 雾白 / 纯白 / `#EBF3F0` |
| 警告 | `#C99557`（2.44:1） | **`#8F6229`** | `4.74:1` | 雾白 / 纯白 / `#F8F1E7` |
| 错误 | `#C25E70`（3.77:1） | **`#A8475B`** | `4.82:1` | 雾白 / 纯白 / `#F7EAEB` |
| 信息 | `#7082A6`（3.56:1） | **`#5A6C91`** | `4.61:1` | 雾白 / 纯白 / `#EDF0F5` |

> **⚠️ 对 v1.1 原建议值的修正**：v1.1 曾建议成功用 `#4E8575`、错误用 `#B04E62`，但按"需同时通过三种背景"复算后二者均不达标——`#4E8575` 于 `#EBF3F0` 上仅 `3.77:1`、`#B04E62` 于 `#F7EAEB` 上仅 `4.36:1`。v1.4 已加深为 `#3F7163` 与 `#A8475B`。**语义文字色的校验必须覆盖语义浅底，不能只按雾白底计算**，这是本次修订暴露出的方法论问题。

**已落地的具体改动**：

* 2.4 语义色表扩为 8 列，拆出「亮色文字色」「暗色文字色」两列，并补充双轨制说明。
* 第五章新增 `--color-*-text` 四个文字安全令牌；**暗色块新增全部语义色令牌**（原方案暗色块完全没有语义色令牌，是一处缺口）。
* 第十三章 `--color-status-*-fg` 同步更新为 `#3F7163` / `#A8475B`。
* 6.2 输入框错误提示文案 `#C25E70` → `#A8475B`（`5.37:1`）。
* 6.9 阻断节点底色 `#C25E70` → `#A8475B`，使白字由 `4.09:1` 升至 `5.65:1`。
* 6.12 状态呼吸灯：忙碌橙 `#C99557` → `#B8803F`、离线灰 `#A6A0B5` → `#8C859E`（状态点属图形，需 ≥3:1）。

### **优先级 P1：链接色与金色文字**

**✅ 已于 v1.4 落地**。

| 元素 | 原值 | 原对比度 | 落地值 | 新对比度 |
| :---- | :---- | :---- | :---- | :---- |
| 超链接（3.1 节） | `#7B6AA8` | `4.33:1` | **`#6F5FA0`** | `5.06:1`（雾白）/ `5.50:1`（纯白） |
| 微金文字（`gold-700`） | `#A88654` | `3.12:1` | **`#8A6836`** | `4.70:1`（雾白）/ `5.10:1`（纯白）/ `4.74:1`（金辉浅底） |
| 焦点环（6.1/6.2/6.3/6.6） | `rgba(157,142,199,0.40)` | 约 `1.5:1` | **`2px solid #6F5FA0` + 偏移 `2px`** | `5.06:1`（雾白）/ `4.59:1`（`#EDE9F3`） |

**已落地的具体改动**：

* 2.2 金色阶新增 `gold-800` `#8A6836` 作为亮色微金文字专用档；`gold-700` `#A88654` 重新定位为"图标/描边专用（图形 `3.39:1`），不可用于文字"。第五章同步新增 `--color-gold-800`。
* 3.1 超链接 `#7B6AA8` → `#6F5FA0`。
* 焦点环统一改为实色 + 偏移：3.1、6.1（Primary / Secondary / Ghost 三行）、6.2、6.3、6.6 共 7 处。第五章 `--border-focus` 由 `#9D8EC7` 改为 `#6F5FA0`，新增 `--focus-ring-offset: 2px`。
* 6.2 输入框 Focus 描边 `#9D8EC7` → `#6F5FA0`（输入框的焦点指示器就是描边本身，原值仅 `2.71:1`）。
* 暗色焦点环保持 `#B3A4DB`（`7.70:1`）不变。

> **注意区分**：`rgba(157, 142, 199, …)` 在全文出现 30 余次，但**只有 7 处是焦点指示器**，其余均为装饰性填充、投影与光晕（如 Hero 光晕、悬停底色、阴影），不涉及 3:1 要求，已保持不变。

### **优先级 P2：图表序列色**

**✅ 已于 v1.5 落地**。15.1 的修正版色板已回写至 6.4 与 3.1，消除"修正表与组件规范不一致"的问题。

| 序列 | 原值 | 原对比度 | 落地值 | 新对比度 | 描边 |
| :---- | :---- | :---- | :---- | :---- | :---- |
| 1 核心主指标 | `#9D8EC7` | `2.71:1` | `#9D8EC7`（保留） | 填充 `2.71:1` + 描边 `5.06:1` | **强制** `#6F5FA0` |
| 2 对比/基准 | `#7E8CA6` | `3.12:1` | **`#5F7196`** | `4.51:1` | `#4A5A7C` |
| 3 辅助维度 | `#6BA392` | `2.66:1` | **`#4E8575`** | `3.92:1` | `#3D6B5E` |
| 4 高光/阈值 | `#E2C89F` | `1.49:1` | **`#8A6836`** | `4.70:1` | `#70532A` |
| 5 补充分类 | `#B892A8` | `2.51:1` | **`#9A7189`** | `3.79:1` | `#7D5A6E` |

**已落地的具体改动**：

* 6.4（1）多序列标准色序五项全部更新，并补齐描边值。
* 6.4 新增序列色修订说明：强制描边规则、与图标色的区分、超 5 序列降级策略指向 15.1~15.3。
* 3.1 图表与曲线色序同步（对比线 `#7E8CA6` → `#5F7196`、基准阈值线 `#E2C89F` → `#8A6836`）。
* 顺带归一 6.4 第四序列暗色的小写笔误 `#ebd4ae` → `#EBD4AE`。
* 附录 B.2 `slate-500` 重新定位为"仅用于图标"，与图表序列 2 解耦。

> **⚠️ 遗留的图表类问题**：6.4「Hover / Active 数据节点」的**中心白点 `#FFFFFF` 位于实心核 `#9D8EC7` 上，对比度 `2.95:1`**，差 `0.05` 未达图形 `3:1`。该白点属装饰性强调（不承载信息），未纳入本次修订；若需严格达标，可改为 `#221D33` 或移除中心点。

---

# **附录 B、 色值归一对照表（野生色值清理）**

方案正文与 CSS 令牌块中共出现 **83 种色值**，其中 **37 种未在第二章色板中定义**，属于"野生色值"。这类色值在多团队协作中极易造成实现不一致，建议按下表归一。

## **B.1 疑似笔误，建议直接归一**

| 出现位置 | 野生色值 | 归一为 | 说明 |
| :---- | :---- | :---- | :---- |
| 6.2 输入框 Hover 描边 | `#C4B9DE` | `#C4B7DE` | 与 `violet-300` 仅 G/B 通道差 3，疑似笔误 |
| 6.6 开关 Off Hover | `#C4B9DE` | `#C4B7DE` | 同上 |
| 2.2 弥散雾光渐变终点 | `#C5B9E3` | `#C4B7DE` | 与 `violet-300` 接近，统一为标准色阶 |
| 6.1 按钮 Active | `#7361A3` | 纳入为 `violet-650` 或归一到 `#6F5FA0` | 若采用附录 A 方案 B，此值可作为 Hover 态 |
| 6.1 暗色按钮 Active | `#9E8EC9` | `#9D8EC7` | 与 `violet-500` 仅差 1，疑似笔误 |
| 3.3 手机端暗色主色 | `#B8AAE0` | `#B3A4DB` | 与 `violet-400` 接近，统一为标准色阶 |
| 3.3 手机端暗色卡片 | `#1E1A2B` / `#29243B` | `#221D33` / `#2A243D` | 归一到标准海拔色阶 |
| 3.3 手机端 CTA 渐变 | `#8B7AB8` → `#6D5C9E` | `#7E6CAD` → `#6F5FA0` | 端点对比度由 `3.77:1` 提升至 `4.53:1` |

## **B.2 建议正式纳入色板的色值**

以下色值在正文中有明确定位且被多次使用，建议补入第二章色板，避免"用了但没定义"：

| 建议 Token | HEX | 使用位置 | 定位说明 |
| :---- | :---- | :---- | :---- |
| `violet-250` | `#C4B7E6` | 6.1/6.3/6.6 暗色高亮 | 暗色模式下的高亮紫，介于 `violet-300` 与 `violet-400` 之间 |
| `violet-750` | `#4D436B` | 暗色边框 hover、键帽投影（12 处） | 暗色交互描边主色，使用频次最高 |
| `neutral-650` | `#4E4861` | 暗色禁用文字（4 处） | 暗色禁用态文字 |
| `neutral-300` | `#C2BDD0` | 禁用态文字（4 处） | 亮色禁用态文字 |
| `slate-500` | `#7E8CA6` | 导航图标（3 处） | 碎冰蓝灰，**仅用于图标**（图形 `3.12:1`）。图表序列 2 已于 v1.5 改用更深的 `#5F7196` |
| `violet-85` | `#F2F0F6` | 手机端画布（2 处） | 手机端微加深雾白 |
| `violet-45` | `#FAF9FC` | 表格斑马纹偶数行 | 极浅紫白 |
| `violet-75` | `#F4F2F8` | 表头底色、代码块底色 | 介于 `violet-50` 与 `violet-100` 之间 |
| `elevation-2-5` | `#262038` | 暗色 hover 底、斑马纹（3 处） | 暗色中间态底色 |
| `elevation-3-5` | `#2F2944` | 暗色卡片 hover（1 处） | 暗色卡片悬浮态 |
| `gold-400` | `#EBD4AE` | 暗色柔金（3 处） | 暗色模式下的微金高光 |
| `neutral-450` | `#8C859E` | 输入框 hover 占位符、导航图标（3 处） | 中间灰紫 |
| `neutral-500` | `#8A829E` | 暗色导航图标 | 暗色图标默认色 |
| `status-error-bg-light` | `#FDF8F9` | 输入框报错底色 | 极浅错误底 |
| `status-error-bg-dark` | `#2B1B22` | 暗色输入框报错底色 | 暗色错误底 |
| `elevation-0-5` | `#181424` | 暗色禁用输入框底色 | 暗色最深交互底 |

## **B.3 语义色系扩展（图表序列专用）**

| 建议 Token | 亮色 | 暗色 | 定位 |
| :---- | :---- | :---- | :---- |
| `series-2` | `#5F7196` | `#95A5C2` | 碎冰蓝灰（已加深） |
| `series-3` | `#4E8575` | `#82BFA9` | 青瓷绿（已加深） |
| `series-4` | `#8A6836` | `#EBD4AE` | 暮金棕（已加深） |
| `series-5` | `#9A7189` | `#CFA9BF` | 暮云藕粉（已加深） |

---

# **附录 C、 落地自检清单（补充项）**

在第八章基础上新增以下校验项，建议纳入 CI 自动化检查：

## **C.1 色彩与对比度**

- [ ] 所有文字与背景组合对比度 ≥ `4.5:1`（正文）或 ≥ `3:1`（≥18px 大字 / 图形元素）
- [ ] 主按钮文字对比度 ≥ `4.5:1`（当前方案不达标，须先修订）
- [ ] 语义色文字使用 `-text` 版本而非 `-fg` 版本
- [ ] 无硬编码色值（`#[0-9A-Fa-f]{3,8}`）出现在业务组件中
- [ ] 禁用态使用实色而非透明度
- [ ] 焦点环对比度 ≥ `3:1`
- [ ] 灰度模式下所有状态仍可辨识（色觉障碍校验）

## **C.2 令牌与架构**

- [ ] 组件样式仅引用 L2/L3 令牌，无 L1 基础色值直接引用
- [ ] 暗色模式覆写完整（`[data-theme="dark"]` 覆盖所有语义令牌）
- [ ] 无 `z-index` 魔法数字
- [ ] 密度模式通过 CSS 变量实现，未使用 `transform: scale()` 或 `zoom`
- [ ] 无色值笔误（参考附录 B.1）

## **C.3 跨端一致性**

- [ ] 三端同一语义角色的色值一致（除方案明确规定的端侧差异）
- [ ] 手机端可点击元素 ≥ `44×44px`
- [ ] 毛玻璃在不支持 `backdrop-filter` 的环境有实色降级
- [ ] 打印样式移除了背景色、渐变与阴影
- [ ] 系统级控件（窗口按钮、右键菜单）未被品牌化改造
- [ ] 安全区（状态栏、Home Indicator、折叠屏铰链）已正确避让

## **C.4 无障碍**

- [ ] 所有图标按钮有 `aria-label`
- [ ] 模态弹窗实现焦点陷阱，关闭后焦点归位
- [ ] 响应 `prefers-reduced-motion`
- [ ] 语义状态具备图标 + 文字 + 颜色三重编码
- [ ] Tab 顺序符合视觉顺序，无正数 `tabindex`

---

## **修订记录**

| 版本 | 日期 | 变更内容 |
| :---- | :---- | :---- |
| **v1.0** | — | 原始方案（第一章至第十章） |
| **v1.1** | 2026-12-08 | 新增第十一至二十章及附录 A/B/C：图标系统、品牌资产与插画、语义令牌分层架构、Z-Index 与断点、数据可视化扩展色阶、代码与富文本色板、系统级集成、密度与无障碍焦点、色彩禁忌、治理与迁移；补充对比度实测矩阵与 37 处野生色值归一建议 |
| **v1.2** | 2026-12-08 | **采纳附录 A.2 方案 A 修复主按钮对比度缺陷**：6.1 主按钮文字色 `#FFFFFF` → `#221D33`（`2.95:1` → `5.52:1`），填充阶梯改为逐级提亮；第五章 `--text-on-brand` 同步修订并新增 `--text-on-deep`，新增 16 个按钮组件令牌；修正 6.1 暗色 Active 笔误 `#9E8EC9` → `#9D8EC7` |
| **v1.3** | 2026-12-08 | **落地附录 A.2 剩余 P0 项 + 5 处同类缺陷**：① 3.1 / 3.3 主 CTA 叙述、6.6 Badge Solid、6.9 步骤条已完成图标、6.10 日历起止端点，共 5 处"白字配烟霞紫"统一改 `#221D33`；② 新增 `neutral-500`（`#736C87` / `#938CA6`）与 `--text-tertiary` 承载必读小字，9.1 `text-caption`、6.10 分组标题、6.12 分割线文案改用之；③ 6.9 步骤条未开始改 `#635D73`；④ 暗色占位符 `#6E6782` → `#7D7690` |
| **v1.4** | 2026-12-08 | **落地 P1 语义色文字版 + 链接/金色/焦点环**：① 2.4 语义色表扩为 8 列双轨制，新增文字色列（`#3F7163` / `#8F6229` / `#A8475B` / `#5A6C91`），并**修正 v1.1 原建议值 `#4E8575`、`#B04E62` 在语义浅底上不达标的问题**；② 暗色块补齐全部语义色令牌（原缺失）；③ 2.2 新增 `gold-800` `#8A6836` 作微金文字专用档；④ 链接 `#7B6AA8` → `#6F5FA0`；⑤ 焦点环 7 处统一为 `2px solid #6F5FA0` + 偏移 `2px`，`--border-focus` 同步修订；⑥ 6.9 阻断底色加深、6.12 状态点两色加深至图形 `3:1` |
| **v1.5** | 2026-12-08 | **落地 P2 图表序列色**：6.4 五项序列色与 3.1 图表色序回写 15.1 修正值（序列 2~5 加深至 `3.79:1`~`4.70:1`，序列 1 强制描边）；归一 `#ebd4ae` 小写笔误；B.2 `slate-500` 与图表序列 2 解耦。**至此附录 A.2 的 P0/P1/P2 全部落地** |
| **v1.6** | 2026-12-08 | **落地次要问题清单第 1、2、5 项**：① 16.1 代码注释 `#8C859E` / `#6E6782` → `#635D73` / `#A9A2BA`（`3.17:1` / `3.27:1` → `5.65:1` / `7.13:1`）——注释属必读内容；② 16.1 代码行号 `#A6A0B5` / `#4E4861` → `#635D73` / `#938CA6`（`2.27:1` / `2.02:1` → `5.65:1` / `5.45:1`）；③ 6.6 Checkbox 勾选符由白符改 `#221D33` / `#1B1729`（`2.95:1` → `5.52:1` / `7.70:1`），与 v1.2 主按钮决策一致。**全部复用既有 token，未新增色值**；`#8C859E` / `#4E4861` 在输入框 hover 占位符、状态点、禁用态中的同值不同角色用法未受影响 |

> **剩余待办**：附录 A.2 的 P0/P1/P2 已全部落地。次要问题清单原记为 6 处，v1.6 复核时按各自实际背景重算，**更正为 9 个细项**（拆出 Switch 关闭态滑块与删除线线条两项）。已落地 3 项，剩余 6 项按优先级排列如下：
>
> | 优先级 | 位置 | 现状 | 缺口 | 说明 |
> | :---- | :---- | :---- | :---- | :---- |
> | **待决策 A** | 16.2 删除线文字 | 亮 `#A6A0B5` / 暗 `#6E6782` | `2.32:1` / `2.77:1` vs `4.5:1` | 改 `#736C87` / `#938CA6` 即可达标，无技术障碍 |
> | **待决策 A** | 16.2 删除线线条 | 亮 `#C4B7DE` / 暗 `#4D436B` | `1.73:1` / `1.64:1` vs `3:1`（图形） | 亮需加深至 `#8776B5`（`3.66:1`）、暗至 `#7D7690`（`3.43:1`）；**副作用**：线条加深后视觉重量上升，会干扰阅读 |
> | **待决策 B** | 6.6 Switch 关闭态滑块 | 白滑块 on 轨道 `#DCD7E8` | **`1.41:1`** vs `3:1`（全文档最低值） | **换色无法解决**：浅滑块更差（`#F6F5F8` 仅 `1.30:1`），加深轨道至 `#9D8EC7` 又会使关闭态形似开启态。仅能加描边/投影或关闭态轨道改中性灰 |
> | 待决策 C | 6.4 数据节点中心白点 | `#FFFFFF` on `#9D8EC7` | `2.95:1` vs `3:1` | 装饰性（不承载信息），可改 `#221D33` 或移除中心点 |
> | 待决策 C | 6.6 Switch 开启态滑块 | `#FFFFFF` on `#9D8EC7` | `2.95:1` vs `3:1` | 改 `#221D33` 即 `5.52:1`，与 Checkbox 同法 |
> | **建议不做** | 6.6 Badge VIP 金点缀 | `#E2C89F` on `#9D8EC7` | `1.82:1` vs `3:1` | 能达标的仅 `#3D2E17`（`4.45:1`）/ `#221D33`（`5.52:1`），但深色会彻底丢失"金色"识别。保金色须改结构：移至 `#3B3355` 深紫底（`#E2C89F` on `#3B3355` = `7.26:1`）或改为描边/外发光 |
>
> **建议**：A 组（删除线）改动小但有视觉副作用，B 组（Switch 关闭态）是唯一需改结构而非改色值的一项，C 组可搭车。

