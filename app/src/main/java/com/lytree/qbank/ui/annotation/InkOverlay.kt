package com.lytree.qbank.ui.annotation

import com.lytree.qbank.ui.*

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.AttributeSet
import android.util.Log
import android.view.MotionEvent
import android.view.View
import com.lytree.qbank.data.db.QBankDb
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.hypot
import kotlin.math.roundToInt

/**
 * 题目遮盖层（可写）。
 *
 * 需求来自刷题场景：做题时想在题干/选项上圈画、写算式 —— 手边没有触控笔时也得能写，
 * 而且写着写着不能把下面的选项点掉、不能把题翻过去。所以这一层不是「透明的浮层」，
 * 而是**盖在题目上的一张可写薄纸**：
 *
 * 1. **遮盖**——[shade] 决定纸的厚度（关 / 浅 / 中 / 深四档，夜间自动换成深色纸）。
 *    盖上去题目文字仍在、但明显淡了一层，一眼能看出「现在是写画模式」。
 * 2. **全拦截 + 右侧拖拽条**——[writeMode] 打开时，这一层吞掉所有触摸（手指、笔都算），
 *    事件不会再穿透到选项和 ViewPager2：写字不会误选、不会翻页。
 *    唯一的例外是屏幕右边缘那条拖拽条（淡轨道 + 胶囊手柄）：落在那里不画线，而是滚动下面的
 *    题目容器（见 [scrollTargetResolver]）——长题干折行多，写画时也得能翻下去。
 * 3. **手指直接写**——不再需要「允许手指绘制」开关，没笔也能写；多指（掌托）不会打断笔迹。
 * 4. **只在写画时可见**——笔迹只画在遮盖层上：[writeMode] 打开才铺纸、画笔迹；
 *    点「确认」（[writeMode] = false）退出后整层不再绘制，题目上不留标记。
 *    笔迹数据仍在（换题往返、重进写画都能看到），只是普通做题视角始终是干净的卷面。
 * 5. **跟随作答记录持久化**——笔迹存 [QBankDb] 的 `record_inks` 表，按「本次作答记录 + 目标」
 *    维度存取：换一轮练习是另一套圈画，同一记录里每个目标只保留最新一份批注；
 *    撤销 / 清空即时落库，切题往返、退出重进都还在。
 * 6. **内容锚定、材料与题目分开**——笔迹不是「钉在屏幕上」，而是钉在题目卡或材料块上
 *    （[anchorSource] 给出每块内容在本层里的位置与命中区）。滚动卷面、切浏览模式、
 *    答题页重新排版，笔迹都跟着那道题 / 那份材料走；材料块上的圈画不再按题干定位而偏移。
 *    题目用 [TargetKind.QUESTION]（target = 题目 id），材料用 [TargetKind.MATERIAL]
 *    （target = 当前题 id），存储与锚点都分开。
 * 7. **按笔换色**——每一笔自己记颜色（[PenColors]），当前笔色可在工具条上循环切换，
 *    也可在设置页统一指定。
 */
class InkOverlay @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0
) : View(context, attrs, defStyleAttr) {

    /**
     * 屏幕密度。
     *
     * 绘制路径上每帧要拿它换算 px（笔宽、橡皮圈、拖拽条命中区），原来每处都写
     * `density` —— 那是 View.getResources() 再取 DisplayMetrics 字段的
     * 两层间接调用，`drawStroke` 的内层循环里每段要摸一次。缓存成字段后循环里只剩一次乘法。
     *
     * 声明在所有依赖它的属性之前：Kotlin 属性按文本顺序初始化，放到后面会拿到 0。
     * 显示大小（density）变了系统会重建 Activity，本 View 跟着重建，不会用到旧值。
     */
    private val density = context.resources.displayMetrics.density

    /** 遮盖档位：关 / 浅 / 中 / 深（日间铺白、夜间铺黑，值越大题目越淡） */
    enum class Shade(val label: String, val alpha: Int) {
        NONE("关", 0),
        LIGHT("浅", 24),
        MEDIUM("中", 58),
        DEEP("深", 110);

        fun next(): Shade = entries[(ordinal + 1) % entries.size]
    }

    /**
     * 当前工具：笔 / 橡皮。
     *
     * 橡皮按「整笔擦除」实现——手指划过的笔迹整条清掉，不做像素级局部擦。
     * 好处是数据模型不变（还是一条条笔迹），撤销 / 换色 / 落库都不用特殊照顾；
     * 对圈画做题这种「一笔就是一道线」的场景，整笔擦反而更顺手。
     */
    enum class Tool { PEN, ERASER }

    /**
     * 笔迹归属的两类目标：题目 / 材料。
     *
     * 材料题的圈画如果也按题干锚定，材料块一换版式就会整体偏移，甚至串到题目上；
     * 所以材料单独一类，存储与锚点都跟题目分开。
     */
    enum class TargetKind(val dbValue: String) {
        QUESTION("question"),
        MATERIAL("material")
    }

    /**
     * 一份笔迹目标在本层坐标系里的位置。
     *
     * 笔迹存的是「相对这块内容左上角」的内容坐标，画的时候再加上 [x]/[y]：
     * 卷面一滚，内容的位置变了，笔迹自然跟着走，不需要像旧实现那样手工平移每一笔。
     *
     * [width]/[height] 是命中区域（[contains]），用来判断这一笔落在题目上还是材料上；
     * 同一落点命中多个锚点时取面积最小的那个，材料块盖在题目卡里也能写到材料上。
     */
    class Anchor(
        val kind: TargetKind,
        val targetId: Long,
        val x: Float,
        val y: Float,
        val width: Float,
        val height: Float
    ) {
        /** 题目锚点的便捷写法（材料用完整构造函数 + [TargetKind.MATERIAL]） */
        constructor(questionId: Long, x: Float, y: Float, width: Float, height: Float) :
            this(TargetKind.QUESTION, questionId, x, y, width, height)

        /**
         * 命中区（本层坐标）：默认为内容矩形。
         *
         * 材料正文在独立的滚动容器里时，内容可能比可视区高（甚至滚到屏幕外），
         * 命中区要裁到容器可视范围，否则下方题目的落点会被算成材料。
         * 绘制仍用 [x]/[y]（内容原点），所以滚动后笔迹照样跟着材料走。
         */
        private var hitLeft = x
        private var hitTop = y
        private var hitRight = x + width
        private var hitBottom = y + height

        val area: Float get() =
            (hitRight - hitLeft).coerceAtLeast(0f) * (hitBottom - hitTop).coerceAtLeast(0f)

        /** 把命中区裁到 [left]/[top]/[right]/[bottom]（通常是滚动容器的可视范围） */
        fun hitRegion(left: Float, top: Float, right: Float, bottom: Float): Anchor {
            hitLeft = left
            hitTop = top
            hitRight = right
            hitBottom = bottom
            return this
        }

        fun contains(px: Float, py: Float): Boolean =
            hitRight > hitLeft && hitBottom > hitTop &&
                px >= hitLeft && px <= hitRight && py >= hitTop && py <= hitBottom
    }

    /** 一笔：若干采样点 + 每点的压感 + 这一笔的颜色（内容坐标） */
    private class Stroke {
        val points = ArrayList<FloatArray>()   // [x, y, width]  width = 压感 × 速度合成的粗细系数
        var color: Int = 0                     // 0 = 旧数据，按默认红笔渲染

        /** 笔锋用：上一个采样点的时间与粗细系数（只活在本次书写期间，不落库） */
        var lastTime: Long = 0L
        var lastWidth: Float = 1f

        /**
         * 按粗细分档的 Path 缓存（内容坐标，不含锚点偏移）。
         *
         * 一笔写完之后点数不再变，但 `onDraw` 会因为滚动、橡皮圈移动、换色、分屏拖动反复触发。
         * 原来每次都按点逐段 `canvas.drawLine`：一条 500 点的笔迹，一次重绘就是 500 次绘制调用，
         * 几十条笔迹的卷面滚起来全花在这上面。这里把线段按粗细分进 [STROKE_TIERS] 条 Path，
         * 重绘时每档只发一次 `drawPath`。
         *
         * 偏移量（dx/dy）不写进 Path，由调用方 `translate` 再画 —— 同一笔可能被不同锚点位置复用。
         */
        private var tiers: Array<Path?>? = null

        /** 点数变化后调用；下次绘制时重建 */
        fun invalidateTiers() {
            tiers = null
        }

        fun tierPaths(): Array<Path?> {
            tiers?.let { return it }
            val built = arrayOfNulls<Path>(STROKE_TIERS)
            for (i in 1 until points.size) {
                val a = points[i - 1]
                val b = points[i]
                // 取两端系数的均值，与逐段绘制时的口径完全一致
                val tier = tierOf((a[2] + b[2]) * 0.5f)
                val path = built[tier] ?: Path().also { built[tier] = it }
                // 每段独立起笔：同档里不相邻的线段不会被连成一条假线
                path.moveTo(a[0], a[1])
                path.lineTo(b[0], b[1])
            }
            tiers = built
            return built
        }
    }

    /** 一份目标（题目或材料）的笔迹集合；从库里懒加载，读过（哪怕是空）都缓存着，滚动时不重复查库 */
    private class Doc(val kind: TargetKind, val targetId: Long) {
        val strokes = ArrayList<Stroke>()
    }

    private val docs = HashMap<String, Doc>()
    private var current: Stroke? = null
    private var activePointerId = MotionEvent.INVALID_POINTER_ID

    // ---------------- 预取与节流落库 ----------------

    /**
     * 没落库的笔迹：key = kind:targetId，值是**抬手 / 撤销那一刻的快照**。
     *
     * 同一次作答里连着写很多笔时，后来的快照直接覆盖前一份，真正写库只有一次；
     * 快照带自己的 [PendingWrite.recordId]，换记录前没写出去的也不会串到新记录上。
     */
    private class PendingWrite(
        val recordId: Long,
        val kind: TargetKind,
        val targetId: Long,
        val strokes: List<Stroke>
    )

    private val pendingWrites = HashMap<String, PendingWrite>()
    private var writeScheduled = false
    private var firstDirtyAt = 0L
    private var lastDirtyAt = 0L
    private val mainHandler = Handler(Looper.getMainLooper())
    private var ioExecutor: ExecutorService? = null
    /** 同一时刻只跑一次预取；跑完之后没覆盖到的锚点由下一次绘制再触发 */
    private var prefetchInFlight = false
    /** 读取代次：换记录 / [reload] 会让在途的预取结果整体作废 */
    private var loadGeneration = 0

    /** 撤销下来的笔迹：重做按逆序放回；一落新笔、一换目标就作废（标准撤销/重做语义） */
    private val redoStack = ArrayList<Stroke>()

    /** 橡皮正在擦：落点画一枚淡淡的圈，让人知道「现在是在擦，不是笔没水」 */
    private var erasing = false
    private var eraserX = -1f
    private var eraserY = -1f
    /** 撤销 / 清空 / 落库的目标（最近一次落笔的题目或材料） */
    private var activeKind = TargetKind.QUESTION
    private var activeTargetId = 0L

    /**
     * 当前作答记录 id：笔迹按「记录 + 目标」存，换一轮练习就是另一套圈画。
     *
     * 答题页一进来就会建/取草稿记录并赋给这里；0 表示还没记录（笔迹只在内存里，不落库）。
     */
    var recordId: Long = 0L
        set(value) {
            if (field == value) return
            // 旧记录还没落库的笔迹先写出去；快照自己带 recordId，不会写到新记录上
            flush()
            field = value
            loadGeneration++
            prefetchInFlight = false
            docs.clear()
            current = null
            redoStack.clear()
            invalidate()
            onStrokeCountChanged?.invoke(strokeCount)
            prefetch()
        }
    /** 当前这一笔落下时，它所属的题目卡在本层里的位置（内容坐标 → 本层坐标的平移量） */
    private var strokeOriginX = 0f
    private var strokeOriginY = 0f

    private val prefs = context.getSharedPreferences(PenColors.PREFS, Context.MODE_PRIVATE)

    var practiceShade = false

    /** 遮盖纸的档位，跨题目 / 跨页面记住上次选择 */
    var shade: Shade = Shade.entries.getOrElse(prefs.getInt(KEY_SHADE, Shade.LIGHT.ordinal)) { Shade.LIGHT }
        set(value) {
            if (field == value) return
            field = value
            prefs.edit().putInt(KEY_SHADE, value.ordinal).apply()
            invalidate()
            onShadeChanged?.invoke(value)
        }

    /** 当前笔色：新写的每一笔用它。设置页与工具条读写的是同一份偏好 */
    var penColor: Int = PenColors.load(context)
        set(value) {
            if (field == value) return
            field = value
            PenColors.save(context, value)
            invalidate()
        }

    /** 当前工具：笔 / 橡皮。工具条上两个图标互斥高亮 */
    var tool: Tool = Tool.PEN
        set(value) {
            if (field == value) return
            field = value
            current = null
            erasing = false
            invalidate()
            onToolChanged?.invoke(value)
        }

    /** 是否处于写画模式：true = 铺遮盖纸 + 拦截触摸 + 显示笔迹；false = 整层不画（卷面干净） */
    var writeMode: Boolean = false
        set(value) {
            if (field == value) return
            field = value
            activePointerId = MotionEvent.INVALID_POINTER_ID
            current = null
            erasing = false
            barDragging = false
            barTarget = null
            barLeftEdge = false
            isEnabled = value
            // 笔色只在设置页改：每次进写画都重读一次，设置里刚换的颜色马上生效
            if (value) {
                penColor = PenColors.load(context)
                // 进写画模式就把屏幕上的目标笔迹补进缓存，之后每一步绘制都不再等 IO
                prefetch()
            }
            invalidate()
        }

    /** 夜间模式：遮盖纸与笔迹换深色 */
    var night: Boolean = false
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /** 撤销按钮回调 */
    var onStrokeCountChanged: ((Int) -> Unit)? = null
    /** 遮盖档位切换回调（工具条按钮文案跟着变） */
    var onShadeChanged: ((Shade) -> Unit)? = null
    /** 工具切换回调（工具条换高亮） */
    var onToolChanged: ((Tool) -> Unit)? = null

    /**
     * 内容锚点来源：返回当前屏幕上每一块可写内容（题目 / 材料）的归属、原点与命中区。
     *
     * 接了它 = 笔迹跟着内容走，且落笔时按命中区自动决定写的是题目还是材料；
     * 不接（返回 null / 空表）= 退回旧行为，按屏幕坐标画当前目标。
     */
    var anchorSource: (() -> List<Anchor>)? = null

    /** 同页可见多题时，其他题卡只用于拦截误触。 */
    var restrictToBoundQuestion = false

    private fun visibleAnchors(): List<Anchor> {
        val anchors = anchorSource?.invoke().orEmpty()
        return if (restrictToBoundQuestion) anchors.filter { it.targetId == activeTargetId } else anchors
    }

    // ---------------- 滚动通道（题目与材料各自的右边缘） ----------------

    /**
     * 写画模式下手按住右边缘这条轨道，就能滚动题目。
     *
     * 这一层本来吞掉所有触摸，长题干折行多的时候根本翻不下去，只能先「完成」再滚、再进写画。
     * 轨道是唯一的裂缝：落点在轨道上就当滚动条使，其余位置一律画线。
     */
    var scrollTarget: View? = null

    /**
     * 按落点决定滚哪个容器（分屏页左材料 / 右题目各一个），优先于 [scrollTarget]。
     * 参数是触摸点在本层坐标系里的 x、y。
     */
    var scrollTargetResolver: ((Float, Float) -> View?)? = null

    /** 轨道底部让位（px）：给悬浮工具条 / 底部按钮留出空间，避免轨道画到它们背后 */
    var scrollBarBottomInset: Int = 0
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /**
     * 轨道顶部让位（px）：写画工具条压在本层最上面（还带 elevation，画上来也会被它盖住），
     * 轨道从上往下让出这一条，拖拽条才是整根看得见的。
     */
    var scrollBarTopInset: Int = 0
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /** 分屏时在材料栏右边缘绘制独立手柄，避免占用正文的书写区。 */
    var materialScroll: androidx.core.widget.NestedScrollView? = null
        set(value) {
            if (field == value) return
            if (barDragging && barLeftEdge) endBarDrag()
            field = value
            handleHLeft = 0f
            invalidate()
        }

    /** 控制题目栏的滚动热区，材料栏独立判断。 */
    var railVisible: Boolean = true
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /**
     * 右侧可滚边缘的宽度（px），按屏幕自适应：宽屏 / 平板 34dp 够手指按；
     * 竖屏手机 22dp —— 题面正文的右边留白本身就有 22dp，拖拽条占的是这条留白，
     * 不会伸进题目文字里抢写字的手势。
     */
    var barTouchWidth: Float = if (resources.configuration.screenWidthDp >= WIDE_SCREEN_DP) {
        34f * density
    } else {
        22f * density
    }

    private var barTarget: View? = null
    /** 滚动过程中的位移参照物（滚动容器的第一个子视图） */
    private var barAnchor: View? = null
    private var barPointerId = MotionEvent.INVALID_POINTER_ID
    private var barLastY = 0f
    private var barAccum = 0f
    private var barDragging = false
    /** 正在拖的是左边那条手柄（分屏页材料栏） */
    private var barLeftEdge = false

    /** 上一帧画出来的手柄（左右各一根，本层坐标）：判断手指是捏在手柄上，还是按在轨道空白处 */
    private var handleTopRight = Float.NaN
    private var handleHRight = 0f
    private var handleTopLeft = Float.NaN
    private var handleHLeft = 0f

    /** 捏着手柄拖：按「手指在轨道上的比例」换算滚动位置，而不是 1:1 平移 */
    private var barGrabProportional = false
    /** 捏住时手指相对手柄顶端的位置，拖动过程中保持不变，手柄才不会跳 */
    private var barGrabDy = 0f

    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = PenColors.DEFAULT
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        strokeWidth = 4f
    }

    private val shadePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }

    /** 橡皮落点圈 */
    private val eraserPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }

    /** 橡皮的作用半径：手指粗细，划过就把整笔带走 */
    private val eraserRadius get() = 12f * density

    /** 右侧滚动轨道 / 滑块的画笔 */
    private val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    /** 拖拽条手柄上的三道短横纹 */
    private val gripPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val barRect = RectF()

    init {
        isEnabled = false   // 默认不拦截，笔迹照常显示
    }

    /** 换绑到某一题：只影响撤销 / 清空 / 落库的默认目标，画面上所有可见目标的笔迹照画 */
    fun bindQuestion(questionId: Long) = bindTarget(TargetKind.QUESTION, questionId)

    /** 换绑到某份材料（[materialId] 是当前题 id） */
    fun bindMaterial(materialId: Long) = bindTarget(TargetKind.MATERIAL, materialId)

    private fun bindTarget(kind: TargetKind, targetId: Long) {
        if (activeKind == kind && activeTargetId == targetId) return
        activeKind = kind
        activeTargetId = targetId
        current = null
        redoStack.clear()
        invalidate()
        onStrokeCountChanged?.invoke(strokeCount)
    }

    /**
     * 丢掉笔迹缓存，后台重新预取。
     *
     * 同一份内容可能在本页不可见时被别的页面改过（资料分析独立分屏页、页面重建），
     * 回来时要重读；但重读是**一次后台查询**（[prefetch] 按记录整批取），
     * 不是绘制时按锚点逐个查库——先把没落库的写出去，再刷新缓存。
     */
    fun reload() {
        flush()
        loadGeneration++
        prefetchInFlight = false
        docs.clear()
        current = null
        redoStack.clear()
        invalidate()
        onStrokeCountChanged?.invoke(strokeCount)
        prefetch()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        // 笔迹只画在遮盖层上：退出写画模式（确认）后整层不再绘制，题目上看不到标记；
        // 数据仍在缓存与库里，重新进写画就原样回来。
        if (!writeMode) return
        drawShade(canvas)

        val anchors = visibleAnchors()
        if (anchors.isEmpty()) {
            if (restrictToBoundQuestion) {
                drawScrollBar(canvas)
                return
            }
            // 没接内容锚点（或有页面暂不支持）：退回屏幕坐标，和旧版本行为一致
            activeDoc()?.let { doc ->
                for (s in doc.strokes) drawStroke(canvas, s, 0f, 0f)
            }
        } else {
            // 绘制只读缓存：缓存里没有的目标按「暂时没有笔迹」画，顺手在后台补取，
            // 补完再 invalidate 重画——绝不在这一帧里查库
            var missing: ArrayList<Anchor>? = null
            for (a in anchors) {
                val doc = docs[keyOf(a.kind, a.targetId)]
                if (doc == null) {
                    if (a.targetId != 0L) (missing ?: ArrayList<Anchor>(4)).add(a)
                    continue
                }
                if (doc.strokes.isEmpty()) continue
                for (s in doc.strokes) drawStroke(canvas, s, a.x, a.y)
            }
            missing?.let { prefetch(it) }
        }
        // 正在写的那一笔：点已经换算成内容坐标，画的时候抬回屏幕
        current?.let { drawStroke(canvas, it, strokeOriginX, strokeOriginY) }
        // 橡皮落点：一枚空心圈跟着走，擦没擦到一眼看得出来
        if (erasing) drawEraserRing(canvas)
        // 轨道最后画：始终压在纸和笔迹之上，写画时才看得见
        if (writeMode) drawScrollBar(canvas)
    }

    /** 遮盖纸：日间铺一层白、夜间铺一层黑，厚度由 [shade] 决定 */
    private fun drawShade(canvas: Canvas) {
        if (practiceShade && writeMode) {
            canvas.drawColor(Color.argb(44, 0, 0, 0))
            return
        }
        val alpha = if (writeMode) shade.alpha else 0
        if (alpha <= 0) return
        shadePaint.color = if (night) {
            Color.argb(alpha, 0, 0, 0)
        } else {
            Color.argb(alpha, 255, 255, 255)
        }
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), shadePaint)
    }

    private fun drawStroke(canvas: Canvas, s: Stroke, dx: Float, dy: Float) {
        if (s.points.isEmpty()) return
        val p = s.points
        strokePaint.color = visibleColor(if (s.color == 0) PenColors.DEFAULT else s.color)

        // 起点画一个圆点：单点也要看得见（点一下就是一个句点）
        strokePaint.style = Paint.Style.FILL
        strokePaint.strokeWidth = baseWidth * (0.4f + 0.6f * p[0][2])
        canvas.drawPoint(p[0][0] + dx, p[0][1] + dy, strokePaint)
        if (p.size == 1) return

        // 之后逐段连线，粗细随压感
        strokePaint.style = Paint.Style.STROKE

        // 正在写的这一笔：点数每帧都在变，建缓存也用不上，维持逐段画（书写手感一点不能变）
        if (s === current) {
            for (i in 1 until p.size) {
                val a = p[i - 1]
                val b = p[i]
                // 取两端系数的均值：相邻两段不会突然一粗一细，笔锋是「渐变」出来的
                strokePaint.strokeWidth = baseWidth * (0.4f + 0.6f * (a[2] + b[2]) * 0.5f)
                canvas.drawLine(a[0] + dx, a[1] + dy, b[0] + dx, b[1] + dy, strokePaint)
            }
            return
        }

        // 已写完的笔迹：走分档 Path 缓存，滚动 / 重绘时每档只发一次绘制命令
        val tiers = s.tierPaths()
        val save = canvas.save()
        canvas.translate(dx, dy)
        for (i in tiers.indices) {
            val path = tiers[i] ?: continue
            strokePaint.strokeWidth = baseWidth * (0.4f + 0.6f * tierWidthCoef(i))
            canvas.drawPath(path, strokePaint)
        }
        canvas.restoreToCount(save)
    }

    /** 橡皮落点圈：只画轮廓，不挡下面的字 */
    private fun drawEraserRing(canvas: Canvas) {
        eraserPaint.strokeWidth = 1.5f * density
        eraserPaint.color = if (night) 0x99FFFFFF.toInt() else 0x59000000
        canvas.drawCircle(eraserX, eraserY, eraserRadius, eraserPaint)
    }

    private val baseWidth get() = 4f * density

    /**
     * 夜间卷面是深色的，黑笔 / 深色笔写上去等于没写。
     * 亮度太低时按比例往白抬，抬到刚好看得清，颜色的色相仍保留。
     */
    private fun visibleColor(color: Int): Int {
        if (!night) return color
        val r = Color.red(color)
        val g = Color.green(color)
        val b = Color.blue(color)
        val lum = (0.299f * r + 0.587f * g + 0.114f * b) / 255f
        if (lum >= 0.5f) return color
        val f = (0.5f - lum) / 0.5f * 0.85f
        return Color.rgb(
            (r + (255 - r) * f).toInt().coerceIn(0, 255),
            (g + (255 - g) * f).toInt().coerceIn(0, 255),
            (b + (255 - b) * f).toInt().coerceIn(0, 255)
        )
    }

    // ---------------- 内容锚点 ----------------

    /**
     * 当前目标的位置。取不到就退回 (0,0)——旧页面 / 极端布局下
     * 至少还能写，只是不跟着内容滚。
     */
    private fun originOfActive(): FloatArray {
        val id = activeTargetId
        if (id != 0L) {
            anchorSource?.invoke()
                ?.firstOrNull { it.kind == activeKind && it.targetId == id }
                ?.let { return floatArrayOf(it.x, it.y) }
        }
        return floatArrayOf(0f, 0f)
    }

    /**
     * 落点属于哪份内容：命中多个锚点时取面积最小的（材料块在题目卡里，取更精确的材料）；
     * 没命中任何矩形时取最近的一块，写在题卡边缘也不会丢到屏幕坐标上。
     */
    private fun pickAnchor(x: Float, y: Float): Anchor? {
        val anchors = anchorSource?.invoke().orEmpty().filter { it.targetId != 0L }
        if (anchors.isEmpty()) return null
        var best: Anchor? = null
        for (a in anchors) {
            if (!a.contains(x, y)) continue
            if (best == null || a.area < best.area) best = a
        }
        if (best != null) return best
        return anchors.minByOrNull { distanceTo(it, x, y) }
    }

    /** 点到矩形的最短距离平方（只比大小，不用开方） */
    private fun distanceTo(a: Anchor, x: Float, y: Float): Float {
        val dx = when {
            x < a.x -> a.x - x
            x > a.x + a.width -> x - (a.x + a.width)
            else -> 0f
        }
        val dy = when {
            y < a.y -> a.y - y
            y > a.y + a.height -> y - (a.y + a.height)
            else -> 0f
        }
        return dx * dx + dy * dy
    }

    // ---------------- 滚动手柄：绘制 ----------------

    /** 轨道上下边界（本层坐标）；空间不够时返回 null */
    private fun barRange(): Pair<Float, Float>? {
        val d = density
        // 顶边：让过写画工具条（它有 elevation，画上来也会被盖住），再留一点空隙
        val top = maxOf(10f * d, scrollBarTopInset.toFloat() + 6f * d)
        val bottom = height - scrollBarBottomInset.toFloat()
        return if (bottom - top > 80f * d) top to bottom else null
    }

    /** 某一侧（左/右边缘）该反映哪个容器的滚动进度 */
    private fun barTargetAt(x: Float): View? =
        scrollTargetResolver?.invoke(x, height / 2f) ?: scrollTarget

    private fun drawScrollBar(canvas: Canvas) {
        val range = barRange() ?: return
        val d = density
        if (railVisible) drawRail(canvas, width - 11f * d, barTargetAt(width - 1f), false, range)
        materialScroll?.let { scroll ->
            drawRail(canvas, materialEdge(scroll) - 16f * d, scroll, true, range)
        }
    }

    // 两个页面的分屏容器都与遮盖层对齐，左栏宽度随中缝拖动变化。
    private fun materialEdge(scroll: View) = ((scroll.parent as? View)?.right ?: scroll.right).toFloat()

    /**
     * 画一根拖拽条：一条淡轨道 + 一颗比轨道宽的胶囊手柄。
     *
     * 手柄比轨道宽、还带三道短横纹，是刻意做成「能捏住拖的条」的样子——
     * 以前这里只有一根 3.5dp 的细线，竖屏干脆不画，用户完全不知道右边能拖。
     * 手柄长度按滚动进度走（滚得动多长、现在在哪儿一眼看得出来），
     * 夹在 [HANDLE_MIN_DP]～[HANDLE_MAX_DP] 之间，太长像系统滚动条、太短捏不住。
     */
    private fun drawRail(
        canvas: Canvas,
        cx: Float,
        t: View?,
        leftEdge: Boolean,
        range: Pair<Float, Float>
    ) {
        if (t == null || (!t.canScrollVertically(1) && !t.canScrollVertically(-1))) {
            rememberHandle(leftEdge, Float.NaN, 0f)
            return
        }

        val d = density
        val (top, bottom) = range
        val railH = bottom - top
        val trackW = 3.5f * d
        val handleW = (if (leftEdge) 32f else 8f) * d

        // 轨道底
        barPaint.color = if (night) 0x1FFFFFFF else 0x14000000
        barRect.set(cx - trackW / 2f, top, cx + trackW / 2f, bottom)
        if (!leftEdge) canvas.drawRoundRect(barRect, trackW / 2f, trackW / 2f, barPaint)

        // 手柄：位置 / 长度按实际滚动进度算，滚不动时退化成一根短柄提示「这里能拖」
        val offset = scrollOffsetOf(t)
        val extent = scrollExtentOf(t)
        val total = scrollRangeOf(t)
        var handleH = HANDLE_MIN_DP * d
        var fraction = 0f
        if (offset != null && extent != null && total != null && total > 0 && extent > 0) {
            handleH = (railH * extent / total).coerceIn(HANDLE_MIN_DP * d, HANDLE_MAX_DP * d)
            val span = (total - extent).coerceAtLeast(1)
            fraction = (offset.toFloat() / span).coerceIn(0f, 1f)
        }
        handleH = if (leftEdge) 40f * d else handleH.coerceAtMost(railH)
        val handleTop = top + (railH - handleH) * fraction
        val dragging = barDragging && barLeftEdge == leftEdge
        // 记下手柄位置：手指按下时要判断是捏在手柄上（按比例拖）还是按在轨道上（1:1 拖）
        rememberHandle(leftEdge, handleTop, handleH)

        barPaint.color = when {
            leftEdge -> if (dragging) 0xFF507BE0.toInt() else 0xE639424D.toInt()
            dragging -> if (night) 0xCCFFFFFF.toInt() else 0xCCF04C4C.toInt()
            night -> 0x99FFFFFF.toInt()
            else -> 0x4D000000
        }
        barRect.set(cx - handleW / 2f, handleTop, cx + handleW / 2f, handleTop + handleH)
        canvas.drawRoundRect(barRect, handleW / 2f, handleW / 2f, barPaint)
        if (leftEdge) {
            canvas.drawRect(cx, handleTop, barRect.right, barRect.bottom, barPaint)
            gripPaint.color = Color.WHITE
            for (i in -1..1) {
                val y = handleTop + handleH / 2f + i * 6f * d
                canvas.drawRoundRect(cx - 6f * d, y - d, cx + 8f * d, y + d, d, d, gripPaint)
            }
            return
        }

        // 三道短横纹：给手柄一个「可以捏住拖」的图形线索；手柄太短就不画，免得糊成一团
        if (handleH >= GRIP_MIN_H_DP * d) {
            gripPaint.color = when {
                dragging -> if (night) 0x66000000 else 0x99FFFFFF.toInt()
                night -> 0x66000000
                else -> 0x99FFFFFF.toInt()
            }
            val lineW = 3f * d
            val lineH = 0.9f * d
            val gap = 2.6f * d
            val cy = handleTop + handleH / 2f
            for (i in -1..1) {
                val y = cy + i * gap - lineH / 2f
                barRect.set(cx - lineW / 2f, y, cx + lineW / 2f, y + lineH)
                canvas.drawRoundRect(barRect, lineH / 2f, lineH / 2f, gripPaint)
            }
        }
    }

    // ---------------- 滚动手柄：滚动 ----------------

    /** 记下某一侧手柄这一帧画在哪（手指按下时按这个判断「捏住手柄」） */
    private fun rememberHandle(leftEdge: Boolean, top: Float, h: Float) {
        if (leftEdge) {
            handleTopLeft = top
            handleHLeft = h
        } else {
            handleTopRight = top
            handleHRight = h
        }
    }

    /** 落点是否在左/右边缘的滚动手柄上（工具条背后不算） */
    private fun isOnBar(x: Float, y: Float): Boolean {
        val onRight = railVisible && x >= width - barTouchWidth
        val onLeft = handleHLeft > 0 && materialScroll?.let {
            val edge = materialEdge(it)
            x in (edge - 44f * density)..edge &&
                y in handleTopLeft..(handleTopLeft + handleHLeft)
        } == true
        if (!onRight && !onLeft) return false
        val (top, bottom) = barRange() ?: return false
        return y >= top - 12f * density &&
            y <= bottom + 12f * density
    }

    private fun beginBarDrag(e: MotionEvent): Boolean {
        barLeftEdge = !railVisible || e.x < width - barTouchWidth
        val target = if (barLeftEdge) materialScroll else scrollTargetResolver?.invoke(width - 1f, e.y)
            ?: scrollTarget
        barTarget = target
        barAnchor = (target as? android.view.ViewGroup)?.getChildAt(0)
        barPointerId = e.getPointerId(0)
        barLastY = e.y
        barAccum = 0f
        barDragging = target != null &&
            (target.canScrollVertically(1) || target.canScrollVertically(-1))
        // 按在**手柄**上就按比例拖：拖动条本身要跟手，长材料一屏滚不完，
        // 1:1 平移的话手柄永远追不上手指，看着像拖坏了。按在轨道空白处仍然是 1:1 平移。
        val hTop = if (barLeftEdge) handleTopLeft else handleTopRight
        val hH = if (barLeftEdge) handleHLeft else handleHRight
        barGrabProportional = hH > 0f && !hTop.isNaN() &&
            e.y >= hTop && e.y <= hTop + hH
        barGrabDy = if (barGrabProportional) e.y - hTop else 0f
        current = null
        invalidate()
        return true
    }

    /**
     * 捏着手柄拖：把手指在轨道上的位置换算成「该滚到哪」，再按差值 scrollBy。
     *
     * 手柄自己的长度要算进去（`railH - handleH` 才是它能走的行程），否则拖到底手柄悬在半空、
     * 拖到顶滚不到头。返回 false = 这次不是捏手柄，交给 1:1 平移那条老路子。
     */
    private fun dragBarProportionally(t: View, y: Float): Boolean {
        if (!barGrabProportional) return false
        barLastY = y
        barAccum = 0f
        val hH = if (barLeftEdge) handleHLeft else handleHRight
        val (top, bottom) = barRange() ?: return false
        val usable = (bottom - top) - hH
        val total = scrollRangeOf(t) ?: return false
        val extent = scrollExtentOf(t) ?: return false
        val span = total - extent
        if (usable <= 1f || span <= 0) return false
        val fraction = ((y - barGrabDy - top) / usable).coerceIn(0f, 1f)
        val desired = (fraction * span).toInt()
        val cur = scrollOffsetOf(t) ?: return false
        val delta = desired - cur
        if (delta != 0) t.scrollBy(0, delta)
        invalidate()
        return true
    }

    /**
     * 手指位移换算成滚动量。
     *
     * 接了内容锚点之后不用再挪笔迹——笔迹是钉在题目卡上的，内容一滚就跟着走；
     * 只有在没接锚点的老页面上，才继续用「手工平移」那套兜底。
     */
    private fun dragBar(e: MotionEvent) {
        val t = barTarget ?: return
        val idx = e.findPointerIndex(barPointerId)
        if (idx < 0) return
        val y = e.getY(idx)
        if (dragBarProportionally(t, y)) return
        barAccum -= y - barLastY          // 手指下滑 = 内容上移 = scrollBy 负值
        barLastY = y
        val step = barAccum.toInt()
        if (step == 0) return
        barAccum -= step

        val anchored = anchorSource != null
        // 用容器自己的滚动偏移量算真实位移：滚到顶 / 底时 scrollBy 会被夹住，
        // 按请求量平移笔迹会越描越偏；computeVerticalScrollOffset 是给滚动条用的估算值，也不能用。
        val before = if (anchored) null else contentOffset(t)
        t.scrollBy(0, step)
        val after = if (anchored) null else contentOffset(t)
        if (!anchored) {
            val moved = if (before != null && after != null) after - before else step
            if (before == null || after == null) {
                // 锚点子视图被回收（整卡滚出屏幕），换下一个继续跟
                barAnchor = (t as? android.view.ViewGroup)?.getChildAt(0)
            }
            if (moved != 0) shiftInk(-moved.toFloat())
        }
        invalidate()
    }

    /**
     * 内容已经滚出去多少像素（向下滚为正）。
     *
     * ScrollView / NestedScrollView 滚动时移动的是画布，子视图的 top 不变，只能看 [View.getScrollY]；
     * RecyclerView 则是真的挪动子视图，scrollY 恒为 0，只能看首个可见项的 top。
     */
    private fun contentOffset(t: View): Int? {
        if (t is android.widget.ScrollView) return t.scrollY
        if (t is androidx.core.widget.NestedScrollView) return t.scrollY
        val a = barAnchor ?: return null
        return if (a.parent === t && a.isAttachedToWindow) -a.top else null
    }

    /** 只有「没接锚点」的老页面才需要：把已有笔迹整体平移，让它跟着内容走 */
    private fun shiftInk(dy: Float) {
        if (dy == 0f) return
        val doc = activeDoc() ?: return
        for (s in doc.strokes) for (p in s.points) p[1] += dy
        current?.let { for (p in it.points) p[1] += dy }
    }

    private fun endBarDrag() {
        barDragging = false
        barGrabProportional = false
        barGrabDy = 0f
        barTarget = null
        barAnchor = null
        barPointerId = MotionEvent.INVALID_POINTER_ID
        if (anchorSource == null) activeDoc()?.let { persist(it) }   // 老页面上平移过的笔迹要落库，否则重进又回原位
        invalidate()
    }

    // ---------------- 滚动进度读取 ----------------
    // computeVerticalScroll* 是 View 的 protected 方法，RecyclerView / NestedScrollView 各自重写过，
    // 反射调用会正常走虚分派，拿到的是它们算好的像素值（没有公开 API 可用）。

    private fun scrollOffsetOf(v: View?): Int? =
        if (v != null && v === materialScroll) v.scrollY else invokeScrollInt(v, OFFSET_M)
    private fun scrollExtentOf(v: View?): Int? =
        if (v != null && v === materialScroll) v.height - v.paddingTop - v.paddingBottom else invokeScrollInt(v, EXTENT_M)
    private fun scrollRangeOf(v: View?): Int? =
        if (v != null && v === materialScroll) materialScroll?.getChildAt(0)?.height else invokeScrollInt(v, RANGE_M)

    private fun invokeScrollInt(v: View?, m: java.lang.reflect.Method?): Int? {
        if (v == null || m == null) return null
        return try {
            m.invoke(v) as? Int
        } catch (_: Throwable) {
            null
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        // 写画模式下吞掉一切触摸：既不穿透到选项，也不让父容器翻页 / 滚动
        if (!isEnabled || !writeMode) return false

        // 正在拖右侧轨道：这一手势全程只滚内容，不落笔
        if (barDragging) {
            when (event.actionMasked) {
                MotionEvent.ACTION_MOVE -> dragBar(event)
                MotionEvent.ACTION_POINTER_UP -> {
                    if (event.getPointerId(event.actionIndex) == barPointerId) endBarDrag()
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> endBarDrag()
            }
            return true
        }

        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                if (event.pointerCount > 1) return true
                // 右边缘轨道：不画线，交给滚动
                if (isOnBar(event.x, event.y)) return beginBarDrag(event)
                // 橡皮：整笔擦掉划过的笔迹，不产生新线
                if (tool == Tool.ERASER) {
                    beginErase(event)
                    return true
                }
                // 落点决定这一笔归属于题目还是材料：材料区写材料、题目区写题目，
                // 之后所有点都换算成「那块内容」的相对坐标，滚动 / 换版式都不会串位
                val hit = pickAnchor(event.x, event.y)
                if (restrictToBoundQuestion && hit?.targetId != activeTargetId) return true
                parent?.requestDisallowInterceptTouchEvent(true)
                activePointerId = event.getPointerId(0)
                val origin = if (hit != null) {
                    bindTarget(hit.kind, hit.targetId)
                    floatArrayOf(hit.x, hit.y)
                } else {
                    originOfActive()
                }
                strokeOriginX = origin[0]
                strokeOriginY = origin[1]
                redoStack.clear()          // 落了新笔，撤销掉的那些就不能再重做了
                current = Stroke().apply {
                    color = penColor
                    addSample(
                        this,
                        event.x - strokeOriginX,
                        event.y - strokeOriginY,
                        pressureOf(event, 0),
                        event.eventTime
                    )
                }
                invalidate()
                return true
            }

            MotionEvent.ACTION_POINTER_DOWN -> {
                // 掌托 / 第二根手指落下：忽略，不打断正在写的那一笔
                return true
            }

            MotionEvent.ACTION_MOVE -> {
                if (erasing) {
                    dragErase(event)
                    return true
                }
                val s = current ?: return true
                val idx = event.findPointerIndex(activePointerId)
                if (idx < 0) return true
                // 只取当前笔那一根手指的轨迹，其余触点（掌托）不参与绘制
                for (h in 0 until event.historySize) {
                    addSample(
                        s,
                        event.getHistoricalX(idx, h) - strokeOriginX,
                        event.getHistoricalY(idx, h) - strokeOriginY,
                        pressureOf(event, idx, h),
                        event.getHistoricalEventTime(h)
                    )
                }
                addSample(
                    s,
                    event.getX(idx) - strokeOriginX,
                    event.getY(idx) - strokeOriginY,
                    pressureOf(event, idx),
                    event.eventTime
                )
                invalidate()
                return true
            }

            MotionEvent.ACTION_POINTER_UP -> {
                // 抬起的是别人的手指，不影响这一笔
                return true
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (erasing) {
                    endErase()
                    return true
                }
                val s = current
                val doc = if (activeTargetId == 0L) {
                    null
                } else {
                    // 预取还没回来时也可以落笔：缓存里没有就建一份空的，预取结果回来时会
                    // 把库里的旧笔迹插到前面，顺序仍是「老的在前、刚写的在后」
                    docs.getOrPut(keyOf(activeKind, activeTargetId)) { Doc(activeKind, activeTargetId) }
                }
                if (s != null && doc != null &&
                    event.actionMasked != MotionEvent.ACTION_CANCEL && s.points.isNotEmpty()
                ) {
                    doc.strokes.add(s)
                    persist(doc)
                    onStrokeCountChanged?.invoke(doc.strokes.size)
                }
                current = null
                activePointerId = MotionEvent.INVALID_POINTER_ID
                parent?.requestDisallowInterceptTouchEvent(false)
                invalidate()
                return true
            }
        }
        return true
    }

    private fun pressureOf(e: MotionEvent, pointerIndex: Int, historyIndex: Int = -1): Float {
        val p = if (historyIndex >= 0) {
            e.getHistoricalPressure(pointerIndex, historyIndex)
        } else {
            e.getPressure(pointerIndex)
        }
        return if (p <= 0f) 1f else p.coerceIn(0.1f, 1.5f)
    }

    // ---------------- 笔锋 ----------------

    /**
     * 采样一个点，顺手算出这一点该多粗。
     *
     * 粗细 = 压感 × 速度：落笔重、走得慢就粗（顿笔），甩得快就细（出锋）。
     * 手指没有压感（pressure 恒为 1）时靠速度也一样能写出笔锋 —— 这就是「像手写」的关键，
     * 固定线宽写出来的字会像记号笔，一眼看不出是手写的。
     *
     * 系数做了一阶低通（新值占 45%），避免采样抖动让线条忽粗忽细。
     */
    private fun addSample(s: Stroke, x: Float, y: Float, pressure: Float, time: Long) {
        val last = if (s.points.isEmpty()) null else s.points[s.points.size - 1]
        val raw = if (last == null) {
            // 起笔：重一点，像笔尖按下纸面
            0.75f + 0.45f * pressure
        } else {
            val d = density
            val distDp = hypot(x - last[0], y - last[1]) / d
            val dt = (time - s.lastTime).coerceAtLeast(1L)
            val speedDp = distDp / dt                       // dp/ms
            val speed = (1.08f - speedDp * 0.42f).coerceIn(0.45f, 1.08f)
            val target = speed * (0.72f + 0.42f * pressure)
            s.lastWidth * 0.55f + target * 0.45f
        }
        val w = raw.coerceIn(0.40f, 1.35f)

        s.lastTime = time
        s.lastWidth = w
        s.points.add(floatArrayOf(x, y, w))
        // 点数变了，旧的粗细分档路径作废（书写期间不走缓存，抬手后第一次重绘才需要重建）
        s.invalidateTiers()
    }

    // ---------------- 橡皮 ----------------

    private fun beginErase(e: MotionEvent) {
        parent?.requestDisallowInterceptTouchEvent(true)
        erasing = true
        eraserX = e.x
        eraserY = e.y
        eraseAt(e.x, e.y)
        invalidate()
    }

    private fun dragErase(e: MotionEvent) {
        eraserX = e.x
        eraserY = e.y
        // 补上历史点，快速划过去也不会漏掉中间的笔迹
        for (h in 0 until e.historySize) {
            eraseAt(e.getHistoricalX(0, h), e.getHistoricalY(0, h))
        }
        eraseAt(e.x, e.y)
        invalidate()
    }

    private fun endErase() {
        erasing = false
        eraserX = -1f
        eraserY = -1f
        parent?.requestDisallowInterceptTouchEvent(false)
        invalidate()
    }

    /**
     * 擦掉落点半径内碰到的笔迹（整笔带走）。
     *
     * 笔迹点存的是「相对命中内容原点」的坐标，落点要先减掉同一个原点才能比距离；
     * 落点若不在任何内容上，就按当前绑定的目标擦。
     */
    private fun eraseAt(x: Float, y: Float) {
        val hit = pickAnchor(x, y)
        if (restrictToBoundQuestion && hit?.targetId != activeTargetId) return
        val kind = hit?.kind ?: activeKind
        val targetId = if (hit != null) hit.targetId else activeTargetId
        if (targetId == 0L) return
        val doc = docs[keyOf(kind, targetId)] ?: return

        val origin = if (hit != null) floatArrayOf(hit.x, hit.y) else originOfActive()
        val px = x - origin[0]
        val py = y - origin[1]
        val r2 = eraserRadius * eraserRadius

        val before = doc.strokes.size
        val it = doc.strokes.iterator()
        while (it.hasNext()) {
            if (strokeHits(it.next(), px, py, r2)) it.remove()
        }
        if (doc.strokes.size == before) return
        // 一次擦除可能跨过材料和题干，分别记录实际改动的文档。
        persist(doc)
        redoStack.clear()   // 擦除也是一次编辑，旧的「重做」不再成立
        onStrokeCountChanged?.invoke(doc.strokes.size)
    }

    private fun strokeHits(s: Stroke, px: Float, py: Float, r2: Float): Boolean {
        for (p in s.points) {
            val dx = p[0] - px
            val dy = p[1] - py
            if (dx * dx + dy * dy <= r2) return true
        }
        return false
    }

    // ---------------- 撤销 / 清空 / 换档 / 换色 ----------------

    fun undo() {
        val doc = activeDoc() ?: return
        if (doc.strokes.isEmpty()) return
        redoStack.add(doc.strokes.removeAt(doc.strokes.size - 1))
        persist(doc)
        invalidate()
        onStrokeCountChanged?.invoke(doc.strokes.size)
    }

    /** 重做：把刚撤销的那一笔按原顺序放回去 */
    fun redo() {
        val doc = activeDoc() ?: return
        val s = redoStack.removeLastOrNull() ?: return
        doc.strokes.add(s)
        persist(doc)
        invalidate()
        onStrokeCountChanged?.invoke(doc.strokes.size)
    }

    /** 清空当前目标的全部笔迹（垃圾桶语义：清掉就是清掉，不进重做栈） */
    fun clear() {
        val doc = activeDoc() ?: return
        if (doc.strokes.isEmpty()) return
        doc.strokes.clear()
        redoStack.clear()
        current = null
        persist(doc)
        invalidate()
        onStrokeCountChanged?.invoke(0)
    }

    /** 遮盖档位循环切换：关 → 浅 → 中 → 深 → 关 */
    fun cycleShade() {
        shade = shade.next()
    }

    val strokeCount: Int get() = activeDoc()?.strokes?.size ?: 0

    /** 本题有没有写过东西（用于「清空」按钮置灰之类） */
    val hasInk: Boolean get() = strokeCount > 0

    /** 能不能撤销 / 重做（工具条据此决定图标亮度） */
    val canUndo: Boolean get() = hasInk
    val canRedo: Boolean get() = redoStack.isNotEmpty()

    // ---------------- 持久化 ----------------

    private fun activeDoc(): Doc? =
        if (activeTargetId == 0L) null else docs[keyOf(activeKind, activeTargetId)]

    // ---------------- 预取（绘制路径绝不查库） ----------------

    /**
     * 后台把给定锚点里还没缓存的目标读进来；已经缓存（哪怕是空）的跳过，不重复查库。
     *
     * 锚点集合变化（切题、翻页、材料弹出）只会补新出现的目标，不是每次全量重取；
     * [reload] 后的第一轮才会按记录整批读一次。
     */
    fun prefetch(anchors: List<Anchor> = visibleAnchors()) {
        val rid = recordId
        if (rid <= 0L || anchors.isEmpty()) return
        val targets = anchors.asSequence()
            .filter { it.targetId != 0L }
            .map { it.kind to it.targetId }
            .distinct()
            .filter { (kind, targetId) -> keyOf(kind, targetId) !in docs }
            .toList()
        if (targets.isEmpty() || prefetchInFlight) return

        prefetchInFlight = true
        val gen = loadGeneration
        val exec = ioExecutor()
        exec.execute {
            val rows = try {
                QBankDb.get(context).listInkForRecord(rid)
            } catch (t: Throwable) {
                Log.w(TAG, "预取笔迹失败，先按空笔迹绘制", t)
                emptyList()
            }
            // 解析也在 IO 线程，结果只带回主线程拼进缓存
            val wanted = targets.mapTo(HashSet()) { (kind, targetId) -> keyOf(kind, targetId) }
            val loaded = HashMap<String, List<Stroke>>()
            for (row in rows) {
                val key = "${row.kind}:${row.targetId}"
                if (key !in wanted) continue
                loaded[key] = parseStrokes(row.strokes)
            }
            mainHandler.post { applyPrefetch(rid, gen, targets, loaded) }
        }
    }

    /** 预取结果回主线程：只在「还是同一条记录、同一次读取」时才认，旧结果整体丢弃 */
    private fun applyPrefetch(
        rid: Long,
        gen: Int,
        targets: List<Pair<TargetKind, Long>>,
        loaded: Map<String, List<Stroke>>
    ) {
        if (recordId != rid || gen != loadGeneration) return
        prefetchInFlight = false
        var changed = false
        for ((kind, targetId) in targets) {
            val key = keyOf(kind, targetId)
            val fresh = loaded[key].orEmpty()
            val cached = docs[key]
            if (cached == null) {
                docs[key] = Doc(kind, targetId).apply { strokes.addAll(fresh) }
                changed = true
            } else if (fresh.isNotEmpty()) {
                // 预取期间用户已经在这里写了新笔：库里的旧笔迹插到前面，
                // 顺序仍是「老的在前、刚写的在后」，不覆盖内存里的新内容
                cached.strokes.addAll(0, fresh)
                changed = true
            }
        }
        if (changed) {
            invalidate()
            onStrokeCountChanged?.invoke(strokeCount)
        }
    }

    // ---------------- 节流落库 ----------------

    /**
     * 记下这一份最新快照，合并后再写库。
     *
     * 同一次作答里连着抬笔，后一份快照直接盖掉前一份（同 key），
     * 真正写库的次数与「停顿次数」同量级，而不是与笔数同量级；
     * 序列化与 SQL 都在 [ioExecutor] 的单线程里做，UI 线程只做一次浅拷贝。
     */
    private fun persist(doc: Doc) {
        val rid = recordId
        if (rid <= 0L) return
        pendingWrites[keyOf(doc.kind, doc.targetId)] = PendingWrite(
            rid, doc.kind, doc.targetId, ArrayList(doc.strokes)
        )
        scheduleWrite()
    }

    /**
     * 把没落库的笔迹立刻写出去（等这一批真正写完才返回）。
     *
     * onPause / 退出 / 交卷前必须调：进程可能随时被系统收走，内存里的最后一笔不能丢。
     * 调用方在主线程，这里只等一次小批量写（最多 [WRITE_WAIT_MS] 毫秒）。
     */
    fun flush() {
        if (writeScheduled) {
            mainHandler.removeCallbacks(writeRunnable)
            writeScheduled = false
        }
        firstDirtyAt = 0L
        lastDirtyAt = 0L
        val batch = if (pendingWrites.isEmpty()) emptyList() else pendingWrites.values.toList()
        pendingWrites.clear()
        dispatchWrites(batch, wait = true)
    }

    private fun scheduleWrite() {
        val now = SystemClock.uptimeMillis()
        if (!writeScheduled) {
            writeScheduled = true
            firstDirtyAt = now
            mainHandler.postDelayed(writeRunnable, WRITE_DEBOUNCE_MS)
        }
        lastDirtyAt = now
    }

    /**
     * 节流合并：最后一笔之后安静 [WRITE_DEBOUNCE_MS] 才写；
     * 一直写个不停时最多拖 [WRITE_MAX_DELAY_MS]，别把太多笔押在内存里。
     */
    private val writeRunnable = object : Runnable {
        override fun run() {
            val now = SystemClock.uptimeMillis()
            val due = minOf(lastDirtyAt + WRITE_DEBOUNCE_MS, firstDirtyAt + WRITE_MAX_DELAY_MS)
            if (now < due) {
                mainHandler.postDelayed(this, due - now)
                return
            }
            writeScheduled = false
            firstDirtyAt = 0L
            lastDirtyAt = 0L
            val batch = pendingWrites.values.toList()
            pendingWrites.clear()
            dispatchWrites(batch, wait = false)
        }
    }

    /**
     * 所有读写都排在同一条 IO 线程上：先落的先写、后落的后写，[flush] 排在同一队的末尾，
     * 等它返回时之前的写一定已经落库（也自然堵住了「读回来又被旧写覆盖」的乱序）。
     */
    private fun dispatchWrites(batch: List<PendingWrite>, wait: Boolean) {
        val future = ioExecutor().submit { writeBatch(batch) }
        if (!wait) return
        try {
            future.get(WRITE_WAIT_MS, TimeUnit.MILLISECONDS)
        } catch (t: Throwable) {
            Log.w(TAG, "等待笔迹落库超时", t)
        }
    }

    private fun writeBatch(batch: List<PendingWrite>) {
        if (batch.isEmpty()) return
        val db = QBankDb.get(context)
        for (w in batch) {
            try {
                if (w.strokes.isEmpty()) {
                    db.deleteInk(w.recordId, w.kind.dbValue, w.targetId)
                } else {
                    db.setInk(w.recordId, w.kind.dbValue, w.targetId, serialize(w.strokes))
                }
            } catch (t: Throwable) {
                Log.w(TAG, "笔迹落库失败：${w.kind.dbValue}:${w.targetId}", t)
            }
        }
    }

    private fun ioExecutor(): ExecutorService {
        val current = ioExecutor
        if (current != null && !current.isShutdown) return current
        return Executors.newSingleThreadExecutor { r -> Thread(r, "ink-io") }.also { ioExecutor = it }
    }

    private fun serialize(strokes: List<Stroke>): String {
        val root = JSONObject().apply { put("v", 2) }
        val arr = JSONArray()
        for (s in strokes) {
            val o = JSONObject()
            o.put("c", s.color)
            val pts = JSONArray()
            for (p in s.points) {
                pts.put(JSONArray().put(p[0]).put(p[1]).put(p[2]))
            }
            o.put("p", pts)
            arr.put(o)
        }
        root.put("s", arr)
        return root.toString()
    }

    private fun parseStrokes(raw: String): List<Stroke> {
        val text = raw.trim()
        if (text.isEmpty()) return emptyList()
        return try {
            if (text.startsWith("{")) parseV2(text) else parseV1(text)
        } catch (_: Exception) {
            emptyList()
        }
    }

    override fun onDetachedFromWindow() {
        // 兜底：Activity 万一没走 onPause 的 flush（或视图被提前摘掉），这里补一次
        flush()
        ioExecutor?.shutdown()
        ioExecutor = null
        super.onDetachedFromWindow()
    }

    private fun parseV2(raw: String): List<Stroke> {
        val arr = JSONObject(raw).optJSONArray("s") ?: JSONArray()
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            strokeOf(o.optJSONArray("p") ?: JSONArray(), o.optInt("c", 0))
        }
    }

    /**
     * 旧格式：顶层就是一个笔迹数组，点存的是**屏幕坐标**。
     * 那条老实现里进写画前会把题目卡顶到内容区最上面，所以屏幕坐标 ≈ 卡片内容坐标，
     * 直接当内容坐标读进来即可（个别写得靠下的笔迹会有一点点偏移，可以擦掉重画）。
     */
    private fun parseV1(raw: String): List<Stroke> {
        val arr = JSONArray(raw)
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            strokeOf(o.optJSONArray("p") ?: JSONArray(), 0)
        }
    }

    private fun strokeOf(pts: JSONArray, color: Int): Stroke? {
        if (pts.length() == 0) return null
        return Stroke().apply {
            this.color = color
            for (j in 0 until pts.length()) {
                val pa = pts.optJSONArray(j) ?: continue
                points.add(
                    floatArrayOf(
                        pa.optDouble(0, 0.0).toFloat(),
                        pa.optDouble(1, 0.0).toFloat(),
                        pa.optDouble(2, 1.0).toFloat()
                    )
                )
            }
        }
    }

    private companion object {
        const val KEY_SHADE = "shade_level"
        const val TAG = "InkOverlay"

        /**
         * 笔迹粗细分档数。
         *
         * 采样点的粗细系数 w 落在 0.40~1.35（见 [addSample]），线宽是 baseWidth 的 0.64~1.21 倍。
         * 分 12 档时档差 0.6×0.95/11×baseWidth ≈ 0.052×baseWidth —— 4dp 笔在 3x 屏约 0.6px，
         * 肉眼看不出台阶；档数再多只是多几条 Path，绘制调用数没有质变。
         */
        const val STROKE_TIERS = 12

        /** 粗细系数上下限，与 [addSample] 的 coerceIn 保持一致 */
        const val W_COEF_MIN = 0.40f
        const val W_COEF_MAX = 1.35f

        /** 粗细系数 → 档位（0 .. STROKE_TIERS-1） */
        fun tierOf(widthCoef: Float): Int {
            val t = (widthCoef - W_COEF_MIN) / (W_COEF_MAX - W_COEF_MIN)
            return (t * (STROKE_TIERS - 1)).roundToInt().coerceIn(0, STROKE_TIERS - 1)
        }

        /** 档位 → 该档的代表系数（取档位本身的端点，保证与原线宽的偏差不超过半档） */
        fun tierWidthCoef(tier: Int): Float =
            W_COEF_MIN + (W_COEF_MAX - W_COEF_MIN) * tier / (STROKE_TIERS - 1)

        /** 拖拽条手柄的短 / 长边界：短到 40dp 还捏得住，长过 110dp 就像系统滚动条漏出来了 */
        const val HANDLE_MIN_DP = 40f
        const val HANDLE_MAX_DP = 110f

        /** 手柄矮于这个高度就不画那三道横纹（画上去糊成一团，反而更不像能拖） */
        const val GRIP_MIN_H_DP = 26f

        /** 屏幕宽度到这个 dp 就当宽屏 / 平板，边缘拖拽条的热区放宽到 34dp */
        const val WIDE_SCREEN_DP = 600

        /** 最后一笔之后安静这么久再写库：连着抬笔的几笔合并成一次 */
        const val WRITE_DEBOUNCE_MS = 500L

        /** 一直写个不停时最多拖这么久，别让太多笔只活在内存里 */
        const val WRITE_MAX_DELAY_MS = 2_000L

        /** flush 等落库的上限；超过只记日志，不卡住生命周期回调 */
        const val WRITE_WAIT_MS = 3_000L

        fun keyOf(kind: TargetKind, targetId: Long): String = "${kind.dbValue}:$targetId"

        /** 反射缓存：View 上没有公开的滚动进度 API，只能借 protected 的实现 */
        val OFFSET_M: java.lang.reflect.Method? = scrollMethod("computeVerticalScrollOffset")
        val EXTENT_M: java.lang.reflect.Method? = scrollMethod("computeVerticalScrollExtent")
        val RANGE_M: java.lang.reflect.Method? = scrollMethod("computeVerticalScrollRange")

        fun scrollMethod(name: String): java.lang.reflect.Method? = try {
            View::class.java.getDeclaredMethod(name).apply { isAccessible = true }
        } catch (_: Throwable) {
            null
        }
    }
}
