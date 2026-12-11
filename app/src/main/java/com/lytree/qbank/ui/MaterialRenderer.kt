package com.lytree.qbank.ui

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.widget.AppCompatImageView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R

/**
 * 材料渲染器。
 *
 * 试卷里的「材料」字段是一段纯文本，里面可能夹着表格。行测资料分析的表格是核心信息，
 * 如果只按纯文本渲染会挤成一坨，所以这里做三件事：
 *
 * 1. 识别 Markdown 风格表格（`|` 分隔、`---` 分隔行），渲染成真正的表格控件；
 * 2. 识别图片（`![说明](路径)` 或单独一行的图片路径），渲染成可点开大图的配图——
 *    资料分析里的折线图 / 柱状图 / 饼图本来就该直接用原图的图片；
 * 3. 其余部分按段落渲染，首行缩进、保留换行。
 *
 * 支持的写法：
 * ```
 * | 序号 | 名称 | 回收重量 |
 * | 1 | 废钢铁 | 25021.0 |
 * ```
 *
 * 单张图可以单独指定尺寸：行尾写 `{size=full}`（或 `{full}`）让这张图铺满宽度。
 */
object MaterialRenderer {

    /**
     * 配图最多放大到原图像素的几倍。
     *
     * 图形推理的选项图常常只有几十像素（从截图里切出来的），铺满格子要放大三四倍，糊成一片；
     * 2 倍是「还能看」的折中——再想看清细节就点图看大图。
     */
    private const val UPSCALE_CAP = 2

    /**
     * 把材料文本渲染进 [container]。
     * [night] 为真时用夜间配色；[scale] 是字号缩放（材料弹窗里的 A- / A+ 用）。
     */
    fun render(
        context: Context,
        container: ViewGroup,
        material: String,
        night: Boolean = false,
        scale: Float = 1f
    ) {
        container.removeAllViews()
        if (material.isBlank()) return

        val blocks = parse(material)
        blocks.forEach { block ->
            when (block) {
                is Block.Table -> container.addView(buildTable(context, block, night, scale))
                is Block.Paragraph -> container.addView(buildParagraph(context, block.text, night, scale))
                is Block.Image -> container.addView(
                    buildImage(
                        context, block.image.src, block.image.alt, night,
                        fillWidth = block.image.size == ImageSize.FULL
                    )
                )
                is Block.Heading -> container.addView(
                    buildHeading(context, block, night, scale, materialFontSp(context))
                )
                is Block.ListBlock -> container.addView(
                    buildList(context, block, night, scale, materialFontSp(context))
                )
                is Block.Quote -> container.addView(
                    buildQuote(context, block.text, night, scale, materialFontSp(context))
                )
                is Block.Divider -> container.addView(buildDivider(context, night))
            }
        }
    }

    private fun materialFontSp(context: Context): Float =
        context.resources.getDimension(R.dimen.fb_text_item_title) /
            context.resources.spUnit()

    /** 1sp 对应多少 px：displayMetrics.scaledDensity 在 API 34 起废弃，改用 applyDimension 换算 */
    private fun android.content.res.Resources.spUnit(): Float =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 1f, displayMetrics)

    // ---------------- 题干 ----------------

    /** 题干字号（缩放前的基准，与卡片里 TextView 那套一致） */
    private const val STEM_FONT_SP = 16f

    /** 题干额外行距（dp） */
    private const val STEM_LINE_SPACING_DP = 7f

    /**
     * 题干里有没有表格（Markdown 竖线表格）。
     *
     * 有表格的题干不能整段塞进 TextView——`|` 会原样露出来，资料分析那种表更是挤成一坨；
     * 这种走 [renderStemRich]。纯文字题干继续用 TextView：字号缩放、行距、
     * 笔迹锚点（取题干顶边）全都是原来那套，不为极少数带表的题让所有题变慢。
     */
    fun stemNeedsRichRendering(stem: String): Boolean {
        if (stem.isBlank()) return false
        if (MathRenderer.containsFormula(stem)) return true
        // 便宜的预筛：既没有表格竖线、也没有行首标题 / 列表 / 引用 / 分隔线标记，就不用整段解析
        val maybeRich = stem.contains('|') || stem.lineSequence().any { line ->
            val t = line.trim()
            HEADING.matches(t) || LIST_ITEM.matches(t) || QUOTE.matches(t) || DIVIDER.matches(t)
        }
        if (!maybeRich) return false
        return parse(stem).any {
            it is Block.Table || it is Block.Heading || it is Block.ListBlock ||
                it is Block.Quote || it is Block.Divider
        }
    }

    fun stemHasTable(stem: String): Boolean = stemNeedsRichRendering(stem)

    /**
     * 渲染「带表格的题干」：段落仍按题干字号 / 行距 / 字色，表格走材料那套表格控件
     * （列宽自适应、夜间换色、字号随题干缩放），配图也一并按原文顺序排。
     *
     * 只在 [stemHasTable] 为真时用。容器由布局提供（`stemRich`），左右留白和原来
     * 题干的 padding 一致，所以换路径以后看上去只有表格变了。
     */
    fun renderStemRich(
        context: Context,
        container: ViewGroup,
        stem: String,
        night: Boolean = false,
        fontScale: Float = 1f,
        maxImageHeightDp: Float = 360f
    ) {
        container.removeAllViews()
        if (stem.isBlank()) return

        parse(stem).forEach { block ->
            val view: View? = when (block) {
                is Block.Table -> buildTable(context, block, night, fontScale)
                is Block.Paragraph ->
                    buildStemParagraph(context, block.text, night, fontScale)
                is Block.Image -> buildImage(
                    context, block.image.src, block.image.alt, night,
                    maxHeightDp = maxImageHeightDp,
                    fillWidth = block.image.size == ImageSize.FULL
                )
                is Block.Heading -> buildHeading(context, block, night, fontScale, STEM_FONT_SP)
                is Block.ListBlock -> buildList(context, block, night, fontScale, STEM_FONT_SP)
                is Block.Quote -> buildQuote(context, block.text, night, fontScale, STEM_FONT_SP)
                is Block.Divider -> buildDivider(context, night)
            }
            if (view != null) container.addView(view)
        }
    }

    /** 题干正文段落：字号 / 行距 / 字色照抄卡片里 TextView 的设置，换路径看不出差别 */
    private fun buildStemParagraph(
        context: Context,
        text: String,
        night: Boolean,
        fontScale: Float
    ): View {
        return MathRenderer.buildParagraph(
            context, text, night, STEM_FONT_SP * fontScale,
            STEM_LINE_SPACING_DP * fontScale
        )
    }

    // ---------------- 解析 ----------------

    /** 图片宽度口径：按原图（最多放大 [UPSCALE_CAP] 倍）还是铺满这一栏 */
    internal enum class ImageSize { NATURAL, FULL }

    internal sealed class Block {
        data class Paragraph(val text: String) : Block()
        data class Table(val rows: List<List<String>>, val headerRows: Int) : Block()
        data class Image(val image: ImageRef) : Block()
        /** 行首 `#` ~ `######`，与 Web `renderMaterial` 同一口径 */
        data class Heading(val level: Int, val text: String) : Block()
        /** 行首 `-` / `*` / `+` 或 `1.` / `1)`；[start] 是编号列表的起始编号 */
        data class ListBlock(val ordered: Boolean, val start: Int, val items: List<String>) : Block()
        /** 行首 `>` 引用块：连续多行合成一段 */
        data class Quote(val text: String) : Block()
        /** 分隔线：`---` / `***` / `___`（独占一行） */
        object Divider : Block()
    }

    /** 一处图片引用。写法与材料 / 选项共用一套，[size] 来自行尾的 `{size=…}` */
    internal data class ImageRef(
        val src: String,
        val alt: String = "",
        val size: ImageSize = ImageSize.NATURAL
    )

    /** 行首标题：`#` ~ `######`，后面必须有空格（避免把正文里的 # 误当成标题）。 */
    private val HEADING = Regex("^(#{1,6})\\s+(.+)$")

    /** 行首列表：`-` / `*` / `+` 或 `1.` / `1)`，标记后必须有空格。 */
    private val LIST_ITEM = Regex("^\\s*([-*+]|(\\d+)[.)])\\s+(.+)$")

    /** 行首引用：`>` 后可带一个空格；空引用不算（避免把单独一个 > 当引用块）。 */
    private val QUOTE = Regex("^>\\s?(.+)$")

    /** 分隔线：三个及以上同字符，独占一行。 */
    private val DIVIDER = Regex("^(?:-{3,}|\\*{3,}|_{3,})$")

    internal fun parse(material: String): List<Block> {
        val lines = material.replace("\r\n", "\n").replace('\r', '\n').split('\n')
        val blocks = ArrayList<Block>()
        val buf = ArrayList<String>()

        var i = 0
        while (i < lines.size) {
            val raw = lines[i]
            val trimmed = raw.trim()

            // 图片：![说明](路径) 或单独一行的图片路径
            val image = parseImageLine(trimmed)
            if (image != null) {
                flushParagraph(blocks, buf)
                blocks.add(Block.Image(image))
                i++
                continue
            }

            // Markdown 表格：当前行含 | 且下一行是分隔行
            if (trimmed.contains('|') && i + 1 < lines.size && isSeparator(lines[i + 1])) {
                flushParagraph(blocks, buf)
                val rows = ArrayList<List<String>>()
                var headerRows = 0
                // 表头行
                rows.add(splitCells(trimmed))
                headerRows = 1
                i += 2 // 跳过表头与分隔行
                // 数据行：连续的含 | 行
                while (i < lines.size) {
                    val l = lines[i].trim()
                    if (!l.contains('|') || isSeparator(l)) break
                    rows.add(splitCells(l))
                    i++
                }
                blocks.add(Block.Table(rows, headerRows))
                continue
            }

            // 分隔线：独占一行的 `---` / `***` / `___`
            if (DIVIDER.matches(trimmed)) {
                flushParagraph(blocks, buf)
                blocks.add(Block.Divider)
                i++
                continue
            }

            // 行首引用：连续的 `> ` 行合成一段
            val quoted = ArrayList<String>()
            if (QUOTE.matchEntire(trimmed) != null) {
                flushParagraph(blocks, buf)
                var j = i
                while (j < lines.size) {
                    val match = QUOTE.matchEntire(lines[j].trim()) ?: break
                    quoted.add(match.groupValues[1].trim())
                    j++
                }
                blocks.add(Block.Quote(quoted.joinToString("\n")))
                i = j
                continue
            }

            // 行首标题：`# 标题` / `## 标题`
            val heading = HEADING.matchEntire(trimmed)
            if (heading != null) {
                flushParagraph(blocks, buf)
                blocks.add(Block.Heading(heading.groupValues[1].length, heading.groupValues[2].trim()))
                i++
                continue
            }

            // 行首列表：连续同类列表项合成一个块
            val listItem = LIST_ITEM.matchEntire(trimmed)
            if (listItem != null) {
                flushParagraph(blocks, buf)
                val ordered = listItem.groupValues[2].isNotEmpty()
                val start = if (ordered) listItem.groupValues[2].toIntOrNull() ?: 1 else 1
                val items = ArrayList<String>()
                var j = i
                while (j < lines.size) {
                    val item = LIST_ITEM.matchEntire(lines[j].trim()) ?: break
                    if (item.groupValues[2].isNotEmpty() != ordered) break
                    items.add(item.groupValues[3].trim())
                    j++
                }
                blocks.add(Block.ListBlock(ordered, start, items))
                i = j
                continue
            }

            if (trimmed.isEmpty()) {
                flushParagraph(blocks, buf)
            } else {
                buf.add(raw)
            }
            i++
        }
        flushParagraph(blocks, buf)
        return blocks
    }

    private fun flushParagraph(blocks: MutableList<Block>, buf: MutableList<String>) {
        if (buf.isEmpty()) return
        val text = buf.joinToString("\n").trim()
        if (text.isNotEmpty()) blocks.add(Block.Paragraph(text))
        buf.clear()
    }

    /** `|---|---|:--:|` 这类分隔行 */
    private fun isSeparator(line: String): Boolean {
        val t = line.trim()
        if (t.isEmpty() || !t.contains('-')) return false
        return t.all { it == '|' || it == '-' || it == ':' || it == ' ' }
    }

    private fun splitCells(line: String): List<String> {
        var t = line.trim()
        if (t.startsWith("|")) t = t.substring(1)
        if (t.endsWith("|")) t = t.substring(0, t.length - 1)
        return t.split('|').map { it.trim() }
    }

    // ---------------- 图片 ----------------

    private val MD_IMAGE = Regex("^!\\[([^\\]]*)]\\((.+)\\)$")
    private val IMAGE_EXT = Regex("(?i).*\\.(png|jpe?g|webp|gif|bmp)(\\?.*)?$")

    /** 图片行尾的尺寸标记：`{size=full}`、`{满宽}`、`{natural}` */
    private val SIZE_SUFFIX = Regex(
        "(?i)\\{\\s*(?:(?:size|尺寸|fit|适配)\\s*[:=]\\s*)?" +
            "(full|fill|natural|original|满宽|铺满|原尺寸|原图)\\s*\\}\\s*$"
    )

    private fun parseImageSize(raw: String): ImageSize {
        val v = raw.trim().lowercase()
        return if (v.contains("full") || v.contains("fill") || v.contains("满") || v.contains("铺")) {
            ImageSize.FULL
        } else {
            ImageSize.NATURAL
        }
    }

    /** 选项正文里夹着的图片：`![说明](地址)`、`[图片](地址)` 两种写法，路径允许带空格 */
    private val MD_IMAGE_INLINE = Regex("""!\[([^\]]*)]\(\s*([^)\n]+?)\s*\)""")
    private val BRACKET_IMAGE_INLINE = Regex("""\[(?:图片|图片地址|图)]\(\s*([^)\n]+?)\s*\)""")

    /**
     * 图片行：`![图1](路径)`、`[图片](路径)`，或整行就是一个图片地址
     * （`/sdcard/...`、`file://`、`content://`、`asset://`、`data:image/...`）。
     * 行尾还可以挂尺寸：`![图](a.png){size=full}` / `{满宽}`，不写就按原图尺寸排。
     * 不是图片行返回 null。
     */
    internal fun parseImageLine(line: String): ImageRef? {
        var t = line.trim()
        var size = ImageSize.NATURAL
        SIZE_SUFFIX.find(t)?.let { m ->
            size = if (parseImageSize(m.groupValues[1]) == ImageSize.FULL) {
                ImageSize.FULL
            } else {
                ImageSize.NATURAL
            }
            t = t.substring(0, m.range.first).trim()
        }
        MD_IMAGE.matchEntire(t)?.let {
            return ImageRef(it.groupValues[2].trim(), it.groupValues[1].trim(), size)
        }
        // `[图片](路径)`：括号里没感叹号，单独认一种，别把普通链接当真
        BRACKET_IMAGE_INLINE.matchEntire(t)?.let {
            return ImageRef(it.groupValues[1].trim(), "", size)
        }
        val path = t.removePrefix("[图片]").trim()
        if (!IMAGE_EXT.matches(path) && !path.startsWith("data:image/", true)) return null
        val looksLikePath = path.contains("://") ||
            path.startsWith("/") ||
            Regex("^[A-Za-z]:[\\\\/]").containsMatchIn(path) ||
            path.startsWith("data:", true)
        return if (looksLikePath) ImageRef(path, "", size) else null
    }

    // ---------------- 选项图文 ----------------

    /** 选项里的一处图片引用（写法与材料图片同一套） */
    data class OptionImage(val src: String, val alt: String = "")

    /**
     * 选项正文拆出来的两块：[text] 是去掉图片引用后的文字，[images] 按出现顺序。
     * 图形推理那种「四个选项就是四张图」的题，选项单元格里写的就是图片地址。
     */
    data class OptionContent(val text: String, val images: List<OptionImage>) {
        val hasImages: Boolean get() = images.isNotEmpty()
    }

    /**
     * 拆选项正文。认三种写法（与材料图片同口径）：
     * `![说明](地址)`、`[图片](地址)`、整格只有一个图片地址。
     * 其余文字原样保留——文字在前、图片在后，不为了混排把一行字拆成好几段。
     */
    fun splitOption(text: String): OptionContent {
        if (text.isBlank()) return OptionContent("", emptyList())
        val images = ArrayList<OptionImage>(2)
        var rest = MD_IMAGE_INLINE.replace(text) { m ->
            images += OptionImage(m.groupValues[2].trim(), m.groupValues[1].trim())
            ""
        }
        rest = BRACKET_IMAGE_INLINE.replace(rest) { m ->
            images += OptionImage(m.groupValues[1].trim())
            ""
        }
        var plain = tidyOptionText(rest)
        if (images.isEmpty()) {
            // 整格就是一个图片地址（导出的试卷里常见）：没有别的文字才算，免得把题干话术当路径
            val rows = plain.lines().map { it.trim() }.filter { it.isNotEmpty() }
            if (rows.size == 1) {
                parseImageLine(rows[0])?.let {
                    images += OptionImage(it.src, it.alt)
                    plain = ""
                }
            }
        }
        return OptionContent(plain, images)
    }

    /** 去掉图片引用后收拾一下：空行与行首尾空白（`![..](..)` 单独占一行时容易留下空行） */
    private fun tidyOptionText(raw: String): String =
        raw.replace("\r\n", "\n")
            .lines()
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .joinToString("\n")

    /**
     * **题干 / 解析正文**里的图片：写法与选项同一套（`![说明](地址)`、`[图片](地址)`、整行就是地址），
     * 但保留原文的分段与换行——题干常常是多段文字，按行 trim 会把段落挤成一坨。
     *
     * 返回值与 [splitOption] 同型：文字走原来的 TextView（字号缩放、行距、笔迹锚点都不变），
     * 图片另外排在图区里。这样「题干里带一张图」不必把整块题面换成材料渲染器。
     */
    fun splitInline(text: String): OptionContent {
        if (text.isBlank()) return OptionContent("", emptyList())
        val images = ArrayList<OptionImage>(2)
        var rest = MD_IMAGE_INLINE.replace(text) { m ->
            images += OptionImage(m.groupValues[2].trim(), m.groupValues[1].trim())
            ""
        }
        rest = BRACKET_IMAGE_INLINE.replace(rest) { m ->
            images += OptionImage(m.groupValues[1].trim())
            ""
        }
        var plain = rest
        if (images.isEmpty()) {
            // 整段就是一个图片地址（图形推理的题干常这么写）：没有别的文字才算
            val rows = plain.lines().map { it.trim() }.filter { it.isNotEmpty() }
            if (rows.size == 1) {
                parseImageLine(rows[0])?.let {
                    images += OptionImage(it.src, it.alt)
                    plain = ""
                }
            }
        }
        return OptionContent(tidyParagraphs(plain), images)
    }

    /** 段间空行压成一个、去掉首尾空行；段内的换行原样保留 */
    private fun tidyParagraphs(raw: String): String =
        raw.replace("\r\n", "\n")
            .replace(Regex("[ \\t]+\\n"), "\n")
            .replace(Regex("\\n{3,}"), "\n\n")
            .trim()

    /** 列表 / 导入预览用的纯文字：图片引用收成「［图片］」，别把一长串路径糊到界面上 */
    fun optionSummary(text: String): String {
        val c = splitOption(text)
        if (!c.hasImages) return c.text
        return listOf(c.text, "［图片］").filter { it.isNotEmpty() }.joinToString(" ")
    }

    /**
     * 把选项里的图片铺进 [container]（按选项正文宽度，最高 240dp）。
     *
     * 尺寸口径与材料配图一致：按原图尺寸排、最多放大 2 倍，小图居中、不被拉满一行。
     * 材料配图点一下整屏看，这里也一样——选项整行仍然点一下选中，
     * 但**落在图上的点击**给预览（字母圈照样能选中，见 [QuestionCardBinder.bindOptionInteractions]）。
     *
     * [compact] / [widthPx] / [maxHeightDp] 给「四图一行」的图形推理排版用：
     * 格子只有屏宽的四分之一，加载占位与上下留白都要收一收，解码宽度也按格子给，
     * 免得一张小图按整屏宽度解码白占内存。
     *
     * [onLongPress] 非空时图片自己吃掉长按（选项图长按 = 打叉排除），
     * 否则图片可点会挡掉父容器的长按。
     */
    fun renderOptionImages(
        context: Context,
        container: ViewGroup,
        images: List<OptionImage>,
        night: Boolean = false,
        compact: Boolean = false,
        widthPx: Int = 0,
        maxHeightDp: Float = 240f,
        onLongPress: (() -> Unit)? = null
    ) {
        container.removeAllViews()
        images.forEach { img ->
            container.addView(
                buildImage(
                    context, img.src, img.alt, night,
                    maxHeightDp = maxHeightDp,
                    previewOnTap = true,
                    onImageLongPress = onLongPress,
                    reqWidthPx = widthPx.takeIf { it > 0 },
                    compact = compact
                )
            )
        }
    }

    // ---------------- 渲染 ----------------

    /** 行首标题：加粗放大，字号随材料缩放 / 题干字号走。 */
    internal fun buildHeading(
        context: Context,
        heading: Block.Heading,
        night: Boolean,
        scale: Float,
        baseSp: Float
    ): View {
        val factor = when (heading.level) {
            1 -> 1.5f
            2 -> 1.32f
            3 -> 1.18f
            else -> 1.05f
        }
        return TextView(context).apply {
            text = InlineMarkdown.render(context, heading.text)
            typeface = Typeface.create(typeface, Typeface.BOLD)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, baseSp * factor * scale)
            setTextColor(
                ContextCompat.getColor(
                    context, if (night) R.color.fb_night_text else R.color.fb_text_title
                )
            )
            setLineSpacing(dp(context, 4f).toFloat(), 1f)
            setPadding(0, dp(context, 6f), 0, dp(context, 2f))
        }
    }

    /** 行首列表：`•` / `1.` 前缀逐行排；行内粗体、代码仍走 InlineMarkdown。 */
    internal fun buildList(
        context: Context,
        block: Block.ListBlock,
        night: Boolean,
        scale: Float,
        baseSp: Float
    ): View {
        val text = StringBuilder()
        block.items.forEachIndexed { index, item ->
            if (index > 0) text.append('\n')
            if (block.ordered) text.append(block.start + index).append(". ")
            else text.append("• ")
            text.append(item)
        }
        return TextView(context).apply {
            this.text = InlineMarkdown.render(context, text.toString())
            setTextSize(TypedValue.COMPLEX_UNIT_SP, baseSp * scale)
            setTextColor(
                ContextCompat.getColor(
                    context, if (night) R.color.fb_night_text_body else R.color.fb_text_body
                )
            )
            setLineSpacing(dp(context, 6f).toFloat(), 1f)
            setPadding(0, dp(context, 2f), 0, dp(context, 2f))
        }
    }

    /** 行首引用：左侧一道竖线 + 正文；行内粗体 / 代码 / 公式仍走同一套。 */
    internal fun buildQuote(
        context: Context,
        text: String,
        night: Boolean,
        scale: Float,
        baseSp: Float
    ): View {
        val row = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(context, 2f), 0, dp(context, 2f))
        }
        val bar = View(context).apply {
            setBackgroundColor(
                ContextCompat.getColor(
                    context, if (night) R.color.fb_night_table_line else R.color.fb_table_line
                )
            )
            layoutParams = LinearLayout.LayoutParams(dp(context, 3f), ViewGroup.LayoutParams.MATCH_PARENT)
                .apply { marginEnd = dp(context, 10f) }
        }
        val body = MathRenderer.buildParagraph(context, text, night, baseSp * scale, 6f)
        row.addView(bar)
        row.addView(body)
        return row
    }

    /** 分隔线：`---` / `***` / `___`，独占一行的细线。 */
    internal fun buildDivider(context: Context, night: Boolean): View =
        View(context).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(context, 1f)
            ).apply {
                topMargin = dp(context, 8f)
                bottomMargin = dp(context, 8f)
            }
            setBackgroundColor(
                ContextCompat.getColor(
                    context, if (night) R.color.fb_night_divider else R.color.fb_divider
                )
            )
        }

    private fun buildParagraph(
        context: Context,
        text: String,
        night: Boolean,
        scale: Float
    ): View {
        val fontSp = context.resources.getDimension(R.dimen.fb_text_item_title) /
            context.resources.spUnit() * scale
        return MathRenderer.buildParagraph(context, text, night, fontSp, 6f).apply {
            setPadding(0, dp(context, 2f), 0, dp(context, 2f))
        }
    }

    internal fun buildTable(
        context: Context,
        table: Block.Table,
        night: Boolean,
        scale: Float
    ): View {
        val rows = table.rows
        val colCount = rows.maxOf { it.size }
        if (colCount == 0) return View(context)

        // 资料分析的表格必须一屏放得下（参考应用从不横向裁切）：按各列内容宽度分配列宽，
        // 内容长的列多分、短的列少分，单元格里的文字自己换行。
        val weights = FloatArray(colCount) { c ->
            var longest = 0f
            for (row in rows) {
                var w = 0f
                for (ch in row.getOrElse(c) { "" }.trim()) {
                    w += if (ch.code > 0x2E80) 2f else 1f
                }
                if (w > longest) longest = w
            }
            longest.coerceIn(3f, 20f)
        }

        // 列一多，字号跟着收一档，否则再窄的屏也塞不下
        val fontSp = (
            when {
                colCount >= 9 -> 9.5f
                colCount >= 7 -> 10.5f
                else -> 12f
            } * scale
            )

        val tableLayout = FitTableLayout(context).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            )
            columnWeights = weights
            baseFontSp = fontSp
        }

        rows.forEachIndexed { rowIndex, row ->
            val tr = FillTableRow(context)
            for (c in 0 until colCount) {
                val value = row.getOrElse(c) { "" }
                val isHeader = rowIndex < table.headerRows
                val cell = TextView(context)
                cell.text = InlineMarkdown.render(context, value)
                cell.textSize = fontSp
                cell.setTextColor(
                    ContextCompat.getColor(
                        context,
                        if (night) {
                            if (isHeader) R.color.fb_night_text else R.color.fb_night_text_body
                        } else {
                            if (isHeader) R.color.text_primary else R.color.text_secondary
                        }
                    )
                )
                cell.gravity = Gravity.CENTER
                cell.minWidth = 0
                cell.setPadding(
                    dp(context, 4f), dp(context, 7f), dp(context, 4f), dp(context, 7f)
                )
                cell.setBackgroundResource(
                    when {
                        night && isHeader -> R.drawable.bg_fb_table_cell_header_night
                        night -> R.drawable.bg_fb_table_cell_night
                        isHeader -> R.drawable.bg_fb_table_cell_header
                        else -> R.drawable.bg_fb_table_cell
                    }
                )
                if (isHeader) cell.setTypeface(cell.typeface, android.graphics.Typeface.BOLD)
                cell.layoutParams = android.widget.TableRow.LayoutParams(
                    0, ViewGroup.LayoutParams.WRAP_CONTENT
                )
                tr.addView(cell)
            }
            tableLayout.addView(
                tr,
                android.widget.TableLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
                )
            )
        }

        val outer = LinearLayout(context)
        outer.orientation = LinearLayout.VERTICAL
        outer.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        )
        outer.setPadding(0, dp(context, 4f), 0, dp(context, 4f))
        outer.addView(tableLayout)
        return outer
    }

    /**
     * 表格宽度自适应：测量时把可用宽度按列权重分给每一列，
     * 表格因此永远不超过材料可用宽度，不会再出现右侧被裁掉一列。
     */
    private class FitTableLayout(context: Context) : android.widget.TableLayout(context) {

        var columnWeights: FloatArray = FloatArray(0)
        var baseFontSp: Float = 12f
        private var appliedScale: Float = -1f

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val avail = MeasureSpec.getSize(widthMeasureSpec) - paddingLeft - paddingRight
            if (avail > 0 && columnWeights.isNotEmpty()) {
                // 除以列数得到平均列宽：分屏左栏 / 窄屏塞不下时按比例缩字号（参考应用也是这么做的），
                // 保证表格永远完整显示在可视宽度里
                val per = avail.toFloat() / columnWeights.size
                val factor = when {
                    per < 46 * resources.displayMetrics.density -> 0.6f
                    per < 60 * resources.displayMetrics.density -> 0.7f
                    per < 76 * resources.displayMetrics.density -> 0.83f
                    else -> 1f
                }
                if (factor != appliedScale) {
                    appliedScale = factor
                    for (r in 0 until childCount) {
                        val row = getChildAt(r) as? android.widget.TableRow ?: continue
                        for (c in 0 until row.childCount) {
                            val cell = row.getChildAt(c) as? TextView ?: continue
                            cell.setTextSize(
                                TypedValue.COMPLEX_UNIT_SP, baseFontSp * factor
                            )
                        }
                    }
                }
                // 单元格左右 padding 4dp + 文字至少两个字，给出最小列宽，避免「序号」被拆成竖排
                val minCell = (40 * resources.displayMetrics.density).toInt()
                val widths = fitWidths(avail, columnWeights, minCell)
                for (r in 0 until childCount) {
                    val row = getChildAt(r) as? android.widget.TableRow ?: continue
                    val count = minOf(row.childCount, widths.size)
                    for (c in 0 until count) {
                        val cell = row.getChildAt(c)
                        val lp = cell.layoutParams as? android.widget.TableRow.LayoutParams
                        if (lp != null && lp.width != widths[c]) {
                            lp.width = widths[c]
                            cell.forceLayout()
                        }
                    }
                }
            }
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        }

        /** 按权重分宽度，不足保底宽度的列先补到保底，差额再从宽列里按比例扣回来 */
        private fun fitWidths(avail: Int, weights: FloatArray, minCell: Int): IntArray {
            val n = weights.size
            if (n == 0) return IntArray(0)
            val total = weights.sum().coerceAtLeast(0.001f)
            val out = IntArray(n) { (avail * weights[it] / total).toInt().coerceAtLeast(1) }
            // 列太密（保底宽度总和都超过可用宽度）就放弃保底，纯按比例分，宁可字小一点也别裁
            if (n * minCell >= avail) return out
            var deficit = 0
            val flexible = ArrayList<Int>(n)
            for (i in 0 until n) {
                if (out[i] < minCell) {
                    deficit += minCell - out[i]
                    out[i] = minCell
                } else {
                    flexible.add(i)
                }
            }
            if (deficit > 0 && flexible.isNotEmpty()) {
                val flexTotal = flexible.sumOf { out[it] }.toFloat().coerceAtLeast(1f)
                for (i in flexible) {
                    out[i] = (out[i] - deficit * out[i] / flexTotal).toInt().coerceAtLeast(minCell)
                }
            }
            // 取整误差补到最后一列，保证整表正好等于可用宽度
            val diff = avail - out.sum()
            out[out.lastIndex] = (out[out.lastIndex] + diff).coerceAtLeast(1)
            return out
        }
    }

    /** 一行里矮的单元格只画到自己内容高度会让表格竖线断开，这里统一拉满整行高度 */
    private class FillTableRow(context: Context) : android.widget.TableRow(context) {
        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
            var x = paddingLeft
            val top = paddingTop
            val bottom = height - paddingBottom
            for (i in 0 until childCount) {
                val c = getChildAt(i)
                c.layout(x, top, x + c.measuredWidth, bottom)
                x += c.measuredWidth
            }
        }
    }

    /**
     * 配图：按原图尺寸排，**最多放大 2 倍**，绝不为了填满一行硬拉（高度顶到 [maxHeightDp] 再回缩）。
     *
     * 以前是所有图一律铺满可用宽度：图形推理那种几十像素的选项图被拉到整行，
     * 一张 66×54 的图放成 200 多像素宽，糊得看不清细节。现在的口径：
     * - 宽度 = min(可用宽度, 原图宽 × 2)，图比这更窄就居中放着；2 倍是「小图还不至于太糊」的上限；
     * - 高度按原图比例算，超过 [maxHeightDp]（材料 420dp / 选项 240dp）就按比例把宽度也收回，
     *   不留左右空白，比例始终是原图的；
     * - 点图整屏预览（按原图重新解码，不复用格子里的低清位图）。
     *
     * [onImageLongPress] 非空时图片自己吃掉长按（选项图长按 = 打叉排除），否则图可点会把父容器的长按挡掉。
     */
    internal fun buildImage(
        context: Context,
        src: String,
        alt: String,
        night: Boolean,
        maxHeightDp: Float = 420f,
        previewOnTap: Boolean = true,
        onImageLongPress: (() -> Unit)? = null,
        /** 解码目标宽度：默认按整屏算；选项图排成一行时按格子宽度给 */
        reqWidthPx: Int? = null,
        /** 紧凑排版：占位与上下留白收窄，给四图一行的格子用 */
        compact: Boolean = false,
        /** 铺满这一栏：不再受「原图宽 × [UPSCALE_CAP]」的限制（`size: full` / `{size=full}`） */
        fillWidth: Boolean = false
    ): View {
        val metaColor = ContextCompat.getColor(
            context, if (night) R.color.fb_night_text_meta else R.color.fb_text_meta
        )
        val holder = FrameLayout(context)
        holder.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply {
            val v = dp(context, if (compact) 2f else 6f)
            topMargin = v
            bottomMargin = v
        }

        val hint = TextView(context)
        hint.text = context.getString(R.string.material_image_loading)
        hint.setTextSize(
            android.util.TypedValue.COMPLEX_UNIT_PX,
            context.resources.getDimension(R.dimen.fb_text_item_sub)
        )
        hint.setTextColor(metaColor)
        hint.gravity = Gravity.CENTER
        hint.setPadding(0, dp(context, if (compact) 8f else 26f), 0, dp(context, if (compact) 8f else 26f))
        hint.layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        )
        holder.addView(hint)

        val image = AdaptiveImageView(context, dp(context, maxHeightDp), fillWidth)
        image.visibility = View.GONE
        image.scaleType = ImageView.ScaleType.FIT_CENTER
        image.contentDescription = alt
        // 宽度由 onMeasure 按「原图多宽」定，父容器只负责把它居中
        image.layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply {
            gravity = Gravity.CENTER_HORIZONTAL
        }
        holder.addView(image)

        val reqWidth = reqWidthPx
            ?: (context.resources.displayMetrics.widthPixels - dp(context, 88f))
                .coerceAtLeast(dp(context, 240f))
        ImageLoader.load(context, src, reqWidth) { loaded ->
            if (loaded == null) {
                hint.text = context.getString(R.string.material_image_failed, src)
            } else {
                hint.visibility = View.GONE
                image.setImageBitmap(loaded.bitmap)
                image.ratio = loaded.srcHeight.toFloat() / loaded.srcWidth.coerceAtLeast(1)
                // 原图像素宽 ×2 就是允许的最大显示宽度：比这更宽的行不再拉，比这窄就居中放着
                image.naturalWidthPx = loaded.srcWidth * UPSCALE_CAP
                image.visibility = View.VISIBLE
                image.requestLayout()
                if (previewOnTap) {
                    // 点图 = 看大图；没设预览时图保持不可点，点击继续交给整行（选中那一项）
                    image.setOnClickListener { openPreview(context, src) }
                }
                if (onImageLongPress != null) {
                    image.setOnLongClickListener { v ->
                        v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                        onImageLongPress()
                        true
                    }
                }
            }
        }
        return holder
    }

    /** 整屏看大图：按屏幕宽度重新解码，别复用选项格子里那份小图 */
    private fun openPreview(context: Context, src: String) {
        val activity = context.findActivity() ?: return
        ImagePreviewDialog.show(activity, src)
    }

    /**
     * 按原图比例自适应：宽 = min(可用宽度, 原图宽 × [UPSCALE_CAP])，高 = 宽 × 比例；
     * 高超过 [maxHeight] 时按比例回缩宽度，保证图始终是原图比例、不留大片空白。
     * [fillWidth] 为真时不看原图宽度、直接铺满可用宽度（`size: full`）。
     */
    private class AdaptiveImageView(
        context: Context,
        private val maxHeight: Int,
        private val fillWidth: Boolean = false
    ) : AppCompatImageView(context) {

        var ratio: Float = 0f
        /** 允许的最大显示宽度（像素）= 原图宽 × 放大上限 */
        var naturalWidthPx: Int = 0

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val avail = MeasureSpec.getSize(widthMeasureSpec)
            if (ratio <= 0f || avail <= 0 || MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED) {
                super.onMeasure(widthMeasureSpec, heightMeasureSpec)
                return
            }
            val cap = when {
                fillWidth -> avail
                naturalWidthPx > 0 -> minOf(avail, naturalWidthPx)
                else -> avail
            }
            var w = cap
            var h = (w * ratio).toInt()
            if (h > maxHeight) {
                h = maxHeight
                w = (h / ratio).toInt()
            }
            setMeasuredDimension(w.coerceAtLeast(1), h.coerceAtLeast(1))
        }
    }

    private fun dp(context: Context, v: Float): Int = TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_DIP, v, context.resources.displayMetrics
    ).toInt()
}
