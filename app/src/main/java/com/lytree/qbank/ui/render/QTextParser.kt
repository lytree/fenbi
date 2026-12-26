package com.lytree.qbank.ui.render

import com.lytree.qbank.ui.*

/**
 * qtext-v1 的 Android 纯 Kotlin 解析层。
 *
 * 不依赖 Android Framework，便于 JVM 契约测试。公式边界继续由 [LatexSegmenter] 负责；
 * 这里主要统一块结构、表格列切分、图片、代码和对齐规则。渲染仍由 MaterialRenderer /
 * MathRenderer 完成，因此不会引入 WebView。
 */
object QTextParser {
    enum class Profile { BLOCK, INLINE, REFERENCE }
    enum class Align { LEFT, CENTER, RIGHT }

    data class Image(val src: String, val alt: String, val full: Boolean = true)

    data class Table(
        val align: List<Align>,
        /** 已补齐到统一列数的原始单元格。 */
        val rows: List<List<String>>,
    )

    data class Document(
        val blocks: List<Block>,
        val diagnostics: List<String> = emptyList(),
    )

    sealed class Block {
        data class Paragraph(val raw: String) : Block()
        data class Heading(val level: Int, val raw: String) : Block()
        data class ListBlock(val ordered: Boolean, val start: Int, val items: List<String>) : Block()
        data class Quote(val raw: String) : Block()
        data class Table(val table: QTextParser.Table) : Block()
        data class Image(val image: QTextParser.Image) : Block()
        data class Code(val language: String, val value: String) : Block()
        object Divider : Block()
    }

    private val HEADING = Regex("^(#{1,6})\\s+(.+)$")
    private val LIST_ITEM = Regex("^\\s*([-*+]|(\\d+)[.)])\\s+(.+)$")
    private val QUOTE = Regex("^>\\s?(.*)$")
    private val DIVIDER = Regex("^(?:-{3,}|\\*{3,}|_{3,})$")
    private val IMAGE = Regex("^!\\[([^\\]]*)]\\(\\s*([^)\\n]+?)\\s*\\)")
    private val BRACKET_IMAGE = Regex("^\\[\\s*(?:图片|图片地址|图)\\s*]\\(\\s*([^)\\n]+?)\\s*\\)$")
    private val IMAGE_EXT = Regex("(?i).*\\.(png|jpe?g|webp|gif|bmp)(\\?.*)?$")
    private const val TEXT_LIMIT = 32768

    fun normalize(input: String): String = input.replace("\r\n", "\n").replace('\r', '\n')

    fun parse(input: String, profile: Profile = Profile.BLOCK): Document {
        val source = normalize(input).trim()
        if (source.isEmpty()) return Document(emptyList())
        val diagnostics = ArrayList<String>()
        if (source.length > TEXT_LIMIT) diagnostics += "FORMULA_LIMIT"
        if (profile == Profile.INLINE) {
            inspectInlineDiagnostics(source, diagnostics)
            return Document(listOf(Block.Paragraph(source)), diagnostics.distinct())
        }

        val lines = source.split('\n')
        val blocks = ArrayList<Block>()
        val paragraph = ArrayList<String>()
        var index = 0

        fun flush() {
            val raw = paragraph.joinToString("\n").trim()
            if (raw.isNotEmpty()) blocks.add(Block.Paragraph(raw))
            paragraph.clear()
        }

        while (index < lines.size) {
            val raw = lines[index]
            val line = raw.trim()
            if (line.isEmpty()) {
                flush()
                index++
                continue
            }

            val displayStart = Regex("^\\s*(\\$\\$|\\\\\\[)").find(raw)
            if (displayStart != null) {
                val closing = if (displayStart.groupValues[1] == "$$") "$$" else "\\]"
                if (!raw.substring(displayStart.range.last + 1).contains(closing)) {
                    flush()
                    val formulaLines = ArrayList<String>()
                    formulaLines += raw
                    index++
                    while (index < lines.size) {
                        formulaLines += lines[index]
                        val closed = lines[index].contains(closing)
                        index++
                        if (closed) break
                    }
                    blocks.add(Block.Paragraph(formulaLines.joinToString("\n").trim()))
                    continue
                }
            }

            val fence = Regex("^\\s*(`{3,}|~{3,})\\s*([^\\s`~]*)\\s*$").matchEntire(raw)
            if (fence != null) {
                flush()
                val marker = fence.groupValues[1][0]
                val length = fence.groupValues[1].length
                val code = ArrayList<String>()
                index++
                while (index < lines.size) {
                    val close = Regex("^\\s*${Regex.escape(marker.toString())}{$length,}\\s*$")
                        .matches(lines[index])
                    if (close) { index++; break }
                    code.add(lines[index])
                    index++
                }
                blocks.add(Block.Code(fence.groupValues[2], code.joinToString("\n")))
                continue
            }

            if (line.contains('|') && index + 1 < lines.size && isTableDelimiter(lines[index + 1])) {
                flush()
                val header = splitTableRow(line)
                val align = splitTableRow(lines[index + 1]).map(::tableAlign)
                val rawRows = ArrayList<List<String>>()
                rawRows.add(header)
                index += 2
                while (index < lines.size && lines[index].trim().isNotEmpty() && lines[index].contains('|')) {
                    rawRows.add(splitTableRow(lines[index]))
                    index++
                }
                val columns = maxOf(align.size, rawRows.maxOfOrNull { it.size } ?: 1)
                val paddedAlign = List(columns) { i -> align.getOrElse(i) { Align.LEFT } ?: Align.LEFT }
                val rows = rawRows.map { row ->
                    if (row.size != columns) diagnostics += "TABLE_CELL_COUNT"
                    MutableList(columns) { i -> row.getOrElse(i) { "" } }
                }
                blocks.add(Block.Table(Table(paddedAlign, rows)))
                continue
            }

            if (DIVIDER.matches(line)) {
                flush()
                blocks.add(Block.Divider)
                index++
                continue
            }

            val quote = QUOTE.matchEntire(line)
            if (quote != null) {
                flush()
                val quoted = ArrayList<String>()
                while (index < lines.size) {
                    val match = QUOTE.matchEntire(lines[index].trim()) ?: break
                    quoted.add(match.groupValues[1].trim())
                    index++
                }
                blocks.add(Block.Quote(quoted.joinToString("\n")))
                continue
            }

            val heading = HEADING.matchEntire(line)
            if (heading != null) {
                flush()
                blocks.add(Block.Heading(heading.groupValues[1].length, heading.groupValues[2].trim()))
                index++
                continue
            }

            val listItem = LIST_ITEM.matchEntire(line)
            if (listItem != null) {
                flush()
                val ordered = listItem.groupValues[2].isNotEmpty()
                val start = listItem.groupValues[2].toIntOrNull() ?: 1
                val items = ArrayList<String>()
                while (index < lines.size) {
                    val item = LIST_ITEM.matchEntire(lines[index].trim()) ?: break
                    if (item.groupValues[2].isNotEmpty() != ordered) break
                    items.add(item.groupValues[3].trim())
                    index++
                }
                blocks.add(Block.ListBlock(ordered, start, items))
                continue
            }

            val image = parseImageLine(line)
            if (image != null) {
                flush()
                blocks.add(Block.Image(image))
                index++
                continue
            }

            paragraph.add(raw)
            index++
        }
        flush()
        blocks.forEach { block ->
            when (block) {
                is Block.Paragraph -> inspectInlineDiagnostics(block.raw, diagnostics)
                is Block.Heading -> inspectInlineDiagnostics(block.raw, diagnostics)
                is Block.Quote -> inspectInlineDiagnostics(block.raw, diagnostics)
                is Block.ListBlock -> block.items.forEach { inspectInlineDiagnostics(it, diagnostics) }
                is Block.Table -> block.table.rows.flatten().forEach { inspectInlineDiagnostics(it, diagnostics) }
                is Block.Image -> if (block.image.src.startsWith("http", true)) diagnostics += "REMOTE_IMAGE"
                is Block.Code, Block.Divider -> Unit
            }
        }
        return Document(blocks, diagnostics.distinct())
    }

    /** 只做提示，不改动原文；代码区间、转义美元符与已识别公式内的定界符不提示。 */
    private fun inspectInlineDiagnostics(raw: String, diagnostics: MutableList<String>) {
        var index = 0
        var codeFence = 0
        val formulaRanges = ArrayList<IntRange>()
        var offset = 0
        for (segment in LatexSegmenter.split(raw)) {
            val length = when (segment) {
                is LatexSegment.PlainText -> segment.text.length
                is LatexSegment.Math -> segment.raw.length
            }
            if (segment is LatexSegment.Math) formulaRanges += offset until offset + length
            offset += length
        }
        var formulaIndex = 0
        while (index < raw.length) {
            val range = formulaRanges.getOrNull(formulaIndex)
            if (range != null && index == range.first) {
                index = range.last + 1
                formulaIndex++
                continue
            }
            if (raw[index] == '\\' && raw.getOrNull(index + 1) == '$') {
                index += 2
                continue
            }
            if (raw[index] == '`') {
                var fence = 1
                while (raw.getOrNull(index + fence) == '`') fence++
                if (codeFence == 0) codeFence = fence
                else if (codeFence == fence) codeFence = 0
                index += fence
                continue
            }
            if (codeFence == 0) {
                if (raw[index] == '$' || (raw[index] == '\\' &&
                        (raw.getOrNull(index + 1) == '(' || raw.getOrNull(index + 1) == '['))
                ) diagnostics += "UNCLOSED_FORMULA"
                if (raw[index] == '<' && Regex("^</?[A-Za-z][^>]*>")
                        .containsMatchIn(raw.substring(index))
                ) diagnostics += "UNSUPPORTED_SYNTAX"
                if (raw[index] == '[' && raw.getOrNull(index - 1) != '!' &&
                    raw.getOrNull(index + 1) != '[' &&
                    Regex("^\\[[^]]*]\\([^)\\n]+\\)").containsMatchIn(raw.substring(index))
                ) diagnostics += "UNSUPPORTED_SYNTAX"
                if (raw[index] == '!' && raw.getOrNull(index + 1) == '[' &&
                    Regex("^!\\[[^]]*]\\(\\s*https?://", RegexOption.IGNORE_CASE)
                        .containsMatchIn(raw.substring(index))
                ) diagnostics += "REMOTE_IMAGE"
            }
            index++
        }
    }

    fun parseImageLine(line: String): Image? {
        var value = line.trim()
        var full = true
        val suffix = Regex("\\{\\s*(?:(?:size|尺寸|fit|适配)\\s*[:=]\\s*)?" +
            "(full|fill|natural|original|满宽|铺满|原尺寸|原图)\\s*\\}\\s*$", RegexOption.IGNORE_CASE)
            .find(value)
        if (suffix != null) {
            full = Regex("full|fill|满|铺", RegexOption.IGNORE_CASE).containsMatchIn(suffix.groupValues[1])
            value = value.substring(0, suffix.range.first).trim()
        }
        IMAGE.matchEntire(value)?.let { match ->
            // IMAGE 没有锚定结尾时，只接受末尾尺寸标记已剥离的完整图片行。
            if (match.range.last == value.lastIndex) {
                return Image(match.groupValues[2].trim(), match.groupValues[1].trim(), full)
            }
        }
        BRACKET_IMAGE.matchEntire(value)?.let { return Image(it.groupValues[1].trim(), "", full) }
        val bare = value.removePrefix("[图片]").trim()
        val looksLikePath = bare.contains("://") || bare.startsWith("/") ||
            Regex("^[A-Za-z]:[\\\\/]").containsMatchIn(bare) || bare.startsWith("data:", true)
        if (looksLikePath && (IMAGE_EXT.matches(bare) || bare.startsWith("data:image/", true) ||
                bare.contains("/v1/files/", true))
        ) return Image(bare, "", full)
        return null
    }

    fun isTableDelimiter(line: String): Boolean {
        val cells = splitTableRow(line)
        return cells.isNotEmpty() && cells.all { tableAlign(it) != null || it.replace(":", "").replace("-", "").isBlank() } &&
            cells.all { Regex("^:?-+:?$").matches(it.replace(Regex("\\s"), "")) }
    }

    private fun tableAlign(cell: String): Align? {
        val compact = cell.replace(Regex("\\s"), "")
        if (!Regex("^:?-+:?$").matches(compact)) return null
        val left = compact.startsWith(':')
        val right = compact.endsWith(':')
        return when {
            left && right -> Align.CENTER
            right -> Align.RIGHT
            else -> Align.LEFT
        }
    }

    /** 公式、行内代码和反斜杠后的竖线不是列分隔符。 */
    fun splitTableRow(line: String): List<String> {
        val protectedFormula = BooleanArray(line.length)
        var offset = 0
        for (segment in LatexSegmenter.split(line)) {
            when (segment) {
                is LatexSegment.PlainText -> offset += segment.text.length
                is LatexSegment.Math -> {
                    for (i in offset until minOf(line.length, offset + segment.raw.length)) protectedFormula[i] = true
                    offset += segment.raw.length
                }
            }
        }
        val pipes = ArrayList<Int>()
        var index = 0
        while (index < line.length) {
            if (protectedFormula[index]) { index++; continue }
            val ch = line[index]
            if (ch == '\\') { index += 2; continue }
            if (ch == '`') {
                var fence = 1
                while (line.getOrNull(index + fence) == '`') fence++
                var close = index + fence
                while (close + fence <= line.length && !line.startsWith("`".repeat(fence), close)) close++
                if (close + fence <= line.length) { index = close + fence; continue }
            }
            if (ch == '|') pipes += index
            index++
        }
        if (pipes.isEmpty()) return listOf(line.trim())
        val bounds = listOf(-1) + pipes + line.length
        val cells = ArrayList<String>()
        for (i in 0 until bounds.size - 1) {
            var cell = line.substring(bounds[i] + 1, bounds[i + 1]).trim()
            cell = cell.replace("\\|", "|")
            cells += cell
        }
        val result = ArrayList(cells)
        if (line.substring(0, pipes.first()).isBlank() && result.isNotEmpty()) result.removeAt(0)
        if (line.substring(pipes.last() + 1).isBlank() && result.isNotEmpty()) result.removeAt(result.lastIndex)
        return result
    }
}
