package com.lytree.qbank.ui.calculation

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 基础计算练习图片导出（对齐小程序 §5.2）：
 * 794×1123 白底、标题 / 建议用时、3 列题目（最多 75 题）、分隔线、6 列参考答案。
 *
 * 不接广告，不做每日次数限制；自定义题型不支持导出。
 */
object CalcExport {

    private const val WIDTH = 794
    private const val HEIGHT = 1123
    private const val MAX_QUESTIONS = 75

    private const val COLOR_TEXT = 0xFF1F2430.toInt()
    private const val COLOR_MUTED = 0xFF6B7280.toInt()
    private const val COLOR_ACCENT = 0xFF5B4BC4.toInt()
    private const val COLOR_LINE = 0xFFD8D5E6.toInt()

    /** 渲染练习页图片（纯函数，便于单测） */
    fun render(title: String, questions: List<BasicQuestion>): Bitmap {
        val list = questions.take(MAX_QUESTIONS)
        val bitmap = Bitmap.createBitmap(WIDTH, HEIGHT, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)

        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = COLOR_TEXT
            textSize = 34f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        }
        val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = COLOR_ACCENT
            textSize = 20f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        }
        val metaPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = COLOR_MUTED
            textSize = 15f
        }
        val bodyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = COLOR_TEXT
            textSize = 17f
        }
        val answerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = COLOR_TEXT
            textSize = 13f
        }
        val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = COLOR_LINE
            strokeWidth = 1.5f
        }

        // 斜向水印
        canvas.save()
        canvas.rotate(-28f, WIDTH / 2f, HEIGHT / 2f)
        val markPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0x18000000
            textSize = 64f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
        }
        canvas.drawText("基础计算练习", WIDTH / 2f, HEIGHT / 2f - 40f, markPaint)
        canvas.drawText("基础计算练习", WIDTH / 2f, HEIGHT / 2f + 60f, markPaint)
        canvas.restore()

        val margin = 48f
        canvas.drawText("基础计算练习", margin, 66f, titlePaint)
        canvas.drawText("口算练习题 - $title", margin, 104f, subPaint)

        val targets = list.firstOrNull()?.targets
        if (targets != null && list.isNotEmpty()) {
            val n = list.size
            val pass = trim(targets.pass * n)
            val good = trim(targets.good * n)
            val excellent = trim(targets.excellent * n)
            canvas.drawText("建议用时  合格：${pass}s   良好：${good}s   优秀：${excellent}s", margin, 136f, metaPaint)
        }
        val toleranceText = when (val tolerance = list.firstOrNull()?.tolerance) {
            is CalcTolerance.Percent -> "允许误差：±${(tolerance.ratio * 100).roundToInt()}%"
            CalcTolerance.Exact, null -> "精确判题"
        }
        val percentNote = if (list.firstOrNull()?.percentInput == true) "   ·   按百分数输入（如 25 表示 0.25）" else ""
        canvas.drawText("$toleranceText$percentNote", margin, 160f, metaPaint)

        // 3 列题目
        val cols = 3
        val colWidth = (WIDTH - margin * 2) / cols
        val rows = ceil(list.size / cols.toDouble()).toInt().coerceAtLeast(1)
        val qTop = 196f
        val qArea = 590f
        val rowH = min(30f, qArea / rows)
        bodyPaint.textSize = min(18f, rowH * 0.76f)
        list.forEachIndexed { i, q ->
            val col = i % cols
            val row = i / cols
            val x = margin + col * colWidth
            val y = qTop + row * rowH + rowH * 0.72f
            canvas.drawText("(${i + 1}) ${q.display}", x, y, bodyPaint)
        }

        // 分隔线 + 参考答案
        val lineY = 822f
        canvas.drawLine(margin, lineY, WIDTH - margin, lineY, linePaint)
        val answerHeader = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = COLOR_ACCENT
            textSize = 16f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        }
        canvas.drawText("参考答案：", margin, lineY + 30f, answerHeader)

        val ansCols = 6
        val ansColWidth = (WIDTH - margin * 2) / ansCols
        val ansRows = ceil(list.size / ansCols.toDouble()).toInt().coerceAtLeast(1)
        val ansTop = lineY + 50f
        val ansArea = HEIGHT - ansTop - 24f
        val ansRowH = min(30f, ansArea / ansRows)
        answerPaint.textSize = min(14f, ansRowH * 0.74f)
        list.forEachIndexed { i, q ->
            val col = i % ansCols
            val row = i / ansCols
            val x = margin + col * ansColWidth
            val y = ansTop + row * ansRowH + ansRowH * 0.72f
            val answer = CalculationJudge.correctText(q)
            canvas.drawText("${i + 1}. $answer", x, y, answerPaint)
        }

        return bitmap
    }

    /** 写入系统相册；返回可读的保存位置 */
    fun save(context: Context, title: String, questions: List<BasicQuestion>): String {
        require(questions.isNotEmpty()) { "没有可导出的题目" }
        val bitmap = render(title, questions)
        val safeTitle = title.replace(Regex("[\\\\/:*?\"<>|\\s]+"), "_")
        val fileName = "基础计算练习_${safeTitle}_${System.currentTimeMillis()}.png"
        return try {
            if (Build.VERSION.SDK_INT >= 29) {
                saveModern(context, bitmap, fileName)
            } else {
                saveLegacy(context, bitmap, fileName)
            }
        } finally {
            bitmap.recycle()
        }
    }

    private fun saveModern(context: Context, bitmap: Bitmap, fileName: String): String {
        val relativeDir = "${Environment.DIRECTORY_PICTURES}/基础计算练习"
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(MediaStore.Images.Media.RELATIVE_PATH, relativeDir)
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val resolver = context.contentResolver
        val uri: Uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: error("无法创建相册文件")
        try {
            resolver.openOutputStream(uri)?.use { out -> writePng(bitmap, out) }
                ?: error("无法写入相册文件")
            values.clear()
            values.put(MediaStore.Images.Media.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
        } catch (e: Exception) {
            resolver.delete(uri, null, null)
            throw e
        }
        return "$relativeDir/$fileName"
    }

    @Suppress("DEPRECATION")
    private fun saveLegacy(context: Context, bitmap: Bitmap, fileName: String): String {
        val dir = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
            "基础计算练习"
        )
        if (!dir.exists() && !dir.mkdirs()) error("无法创建相册目录")
        val file = File(dir, fileName)
        FileOutputStream(file).use { out -> writePng(bitmap, out) }
        MediaScannerConnection.scanFile(
            context,
            arrayOf(file.absolutePath),
            arrayOf("image/png"),
            null
        )
        return file.absolutePath
    }

    private fun writePng(bitmap: Bitmap, out: OutputStream) {
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
    }

    private fun trim(value: Double): String {
        val text = String.format(Locale.US, "%.1f", value)
        return text.trimEnd('0').trimEnd('.')
    }
}
