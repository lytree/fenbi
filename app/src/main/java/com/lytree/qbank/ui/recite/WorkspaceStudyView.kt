package com.lytree.qbank.ui.recite

import android.content.Context
import android.graphics.Typeface
import android.view.Gravity
import com.lytree.qbank.R
import com.lytree.qbank.data.model.MindMapNode
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject

import android.app.AlertDialog
import android.view.MotionEvent
import android.widget.EditText
import android.widget.Toast
import androidx.core.view.doOnLayout
import androidx.core.widget.doAfterTextChanged
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.chip.Chip
import com.google.android.material.chip.ChipGroup
import com.lytree.qbank.data.ReciteOffline
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.ui.FbTitleBar
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal class WorkspaceStudyView(
    context: Context, private val session: CloudSync.Session,
    private val bar: FbTitleBar, private val jobs: CoroutineScope,
    private val io: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.IO,
    private val fetch: (String) -> JSONObject? = { CloudSync.fetchWorkspaces(session, it) }
) : LinearLayout(context) {
    private val prefs = context.getSharedPreferences(
        ReciteOffline.file(context, "study-v2", session).nameWithoutExtension, Context.MODE_PRIVATE)
    private val column = vertical()
    private val scroll = ScrollView(context)
    private val nav = LinearLayout(context)
    private var catalog = JSONObject()
    private var data = JSONObject()
    private var space = ""
    private var current = ""
    private var page = 0
    private var listY = 0
    private var homeY = 0
    private var generation = 0
    private var catalogOffline = false
    private var offline = false
    private var denied = false
    private var activeDialog: android.app.Dialog? = null
    private fun <T : android.app.Dialog> T.track(): T {
        activeDialog = this
        return this
    }
    private var loading = false
    private var scope = emptyList<JSONObject>()
    private val marks = mapOf("favorite" to "收藏", "review" to "待复习", "mastered" to "已掌握")
    private data class Filters(var query: String = "", var folder: String = "", var read: String = "",
        val tags: MutableSet<String> = mutableSetOf(), val flags: MutableSet<String> = mutableSetOf())
    private val filters = mutableMapOf<String, Filters>()
    private val filter get() = filters.getOrPut(space) { Filters() }
    private val JSONObject.id get() = getString("id")
    private fun JSONObject.rows(name: String): List<JSONObject> {
        val array = optJSONArray(name) ?: return emptyList()
        return List(array.length()) { array.getJSONObject(it) }
    }
    private fun vertical() = LinearLayout(context).apply { orientation = VERTICAL }
    private fun size(id: String) = android.text.format.Formatter.formatFileSize(context,
        ReciteOffline.copyFile(context, session, id).baseFile.length())
    private fun saved(id: String) = ReciteOffline.copyFile(context, session, id).baseFile.exists()
    private fun marked(k: String, id: String) = prefs.getBoolean("$k:$id", false)
    private fun read(id: String) = prefs.contains("read:$id")
    private fun title() = catalog.rows("spaces").find { it.id == space }?.getString("name") ?: "背诵学习"
    private fun toast(msg: String) = Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()

    init {
        orientation = VERTICAL
        column.setPadding(dp(16), dp(12), dp(16), dp(16))
        scroll.addView(column)
        addView(scroll, LayoutParams(-1, 0, 1f))
        addView(nav, LayoutParams(-1, -2))
        var start = 0f
        scroll.setOnTouchListener { _, event ->
            if (event.action == MotionEvent.ACTION_DOWN) start = if (scroll.scrollY == 0) event.y else Float.MAX_VALUE
            if (space.isEmpty() && !loading && event.action == MotionEvent.ACTION_UP && event.y - start > dp(80)) load("")
            false
        }
    }

    fun checkAccount(): Boolean {
        if (CloudSync.load(context) == session) return true
        generation++
        activeDialog?.dismiss()
        clear()
        visibility = GONE
        return false
    }

    fun load(id: String, download: Boolean = false) {
        if (denied || !checkAccount()) return
        val ticket = ++generation
        if (space.isEmpty()) homeY = scroll.scrollY
        if (space != id) {
            space = id
            page = 0
            listY = 0
            data = JSONObject()
        }
        loading = true
        if (id.isEmpty() && catalog.has("spaces")) home()
        else if (!download) { clear(); label("正在加载…") }
        else toast("正在下载当前工作集")
        jobs.launch {
            val cache = withContext(io) {
                if (prefs.getBoolean("access-blocked:$id", false)) null
                else ReciteOffline.local(context, session, id)
            }
            if (ticket != generation || !checkAccount()) return@launch
            fun display(doc: JSONObject, local: Boolean) {
                offline = local
                if (id.isEmpty()) {
                    catalogOffline = local
                    catalog = doc
                    home()
                } else {
                    data = doc
                    showList()
                }
            }
            if (cache != null && !download && !(id.isEmpty() && catalog.has("spaces"))) display(cache, true)
            val result = withContext(io) {
                runCatching {
                    val doc = fetch(id) ?: error("服务端未启用工作集")
                    val spaces = doc.rows("spaces")
                    doc.getJSONArray("spaces")
                    doc.getJSONArray("items")
                    if (id.isNotEmpty()) {
                        require(spaces.single().id == id)
                        for (key in listOf("folders", "tags", "links")) doc.getJSONArray(key)
                        doc.rows("items").forEach {
                            require(it.getString("workspaceId") == id)
                            it.getJSONObject("body")
                            it.getJSONArray("tags")
                            it.getString("title")
                        }
                    }
                    if (CloudSync.load(context) != session) throw SecurityException()
                    if (id.isEmpty() || download || cache != null) ReciteOffline.saveCopy(context, session, id, doc)
                    doc
                }
            }
            if (ticket != generation || !checkAccount()) return@launch
            loading = false
            when {
                result.exceptionOrNull() is SecurityException -> {
                    clear()
                    activeDialog?.dismiss()
                    prefs.edit().putBoolean("access-blocked:$id", true).apply()
                    denied = true
                    data = JSONObject()
                    catalog = JSONObject()
                    label("无访问权限，请重新登录")
                    bar.clearActions()
                }
                current.isNotEmpty() -> if (download) toast(if (result.isSuccess) "下载完成" else "下载失败")
                result.isSuccess -> {
                    prefs.edit().remove("access-blocked:$id").apply()
                    if (id.isEmpty()) homeY = scroll.scrollY
                    if (id.isNotEmpty() && data.has("items")) listY = scroll.scrollY
                    display(result.getOrThrow(), false)
                    if (download) toast("下载完成")
                }
                download -> toast("下载失败，已保留原副本")
                cache != null -> {
                    if (id.isEmpty()) homeY = scroll.scrollY else listY = scroll.scrollY
                    display(cache, true)
                    toast("刷新失败，正在使用本机内容")
                }
                else -> {
                    clear()
                    label("加载失败，请检查网络和服务端工作集配置")
                    button("重新连接") { load(id) }
                }
            }
        }
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()

    private fun rowParams() = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
    ).apply { bottomMargin = dp(8) }

    private fun label(value: String, heading: Boolean = false) {
        if (value.isBlank()) return
        column.addView(TextView(context).apply {
            text = value
            layoutParams = rowParams()
            setTextColor(context.getColor(if (heading) R.color.fb_text_title else R.color.fb_text_body))
            textSize = if (heading) 19f else 16f
            setLineSpacing(dp(4).toFloat(), 1f)
            if (heading) setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(12), dp(10), dp(12), dp(10))
        })
    }

    private fun button(
        value: String,
        primary: Boolean = false,
        active: Boolean = false,
        parent: LinearLayout = column,
        action: () -> Unit
    ) {
        parent.addView(Button(context).apply {
            text = value
            isAllCaps = false
            layoutParams = if (parent === column) rowParams() else LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
            ).apply { marginEnd = dp(4) }
            minimumHeight = dp(48)
            stateListAnimator = null
            gravity = if (primary || parent !== column) Gravity.CENTER else Gravity.START or Gravity.CENTER_VERTICAL
            setBackgroundResource(if (primary) R.drawable.bg_fb_submit_wide else R.drawable.bg_fb_card_line_ripple)
            if (active) backgroundTintList = android.content.res.ColorStateList.valueOf(context.getColor(R.color.fb_primary_bg))
            setTextColor(context.getColor(when {
                primary -> R.color.fb_text_on_primary
                active -> R.color.fb_primary
                else -> R.color.fb_text_title
            }))
            textSize = 15f
            val side = dp(if (parent === column) 14 else 4)
            setPadding(side, dp(12), side, dp(12))
            setOnClickListener { action() }
        })
    }

    private fun clear() {
        column.removeAllViews()
        nav.removeAllViews()
        scroll.scrollTo(0, 0)
        bar.clearActions()
        bar.setTitle(title())
    }

    private fun restore(y: Int) {
        scroll.doOnLayout { scroll.scrollTo(0, y) }
    }

    private fun home() {
        clear()
        current = ""
        bar.addTextAction("•••") { manage() }.contentDescription = "离线管理"
        if (loading) label("正在刷新目录…")
        if (catalogOffline) label("本机目录 · 下拉重试")
        val rows = catalog.rows("items").groupBy { it.getString("workspaceId") }
        if (!offline && catalog.rows("spaces").isEmpty()) label("当前账号暂无工作集")
        for (w in catalog.rows("spaces")) {
            val list = rows[w.id].orEmpty()
            val status = if (saved(w.id)) "已下载" else "尚未下载"
            button(w.getString("name") + "\n已读 ${list.count { read(it.id) }} / ${list.size}  ·  $status") {
                load(w.id)
            }
        }
        restore(homeY)
    }

    private fun manage() {
        val list = catalog.rows("spaces").filter { saved(it.id) }
        if (list.isEmpty()) return toast("暂无本机下载")
        AlertDialog.Builder(context).setTitle("离线管理")
            .setItems(list.map { it.getString("name") + " · " + size(it.id) }.toTypedArray()) { _, i -> removeCopy(list[i].id) }.show().track()
    }

    private fun removeCopy(id: String) {
        AlertDialog.Builder(context).setMessage("移除本机副本将释放 ${size(id)}，之后需联网阅读。服务器内容和学习记录都会保留。")
            .setNegativeButton("取消", null).setPositiveButton("移除") { _, _ ->
                ReciteOffline.copyFile(context, session, id).delete()
                if (space.isEmpty()) home() else back()
            }.show().track()
    }

    private fun matches(f: Filters): List<JSONObject> {
        val dirs = mutableSetOf(f.folder)
        val folders = data.rows("folders")
        if (f.folder.isNotEmpty()) while (dirs.addAll(folders.filter { it.optString("parentId") in dirs }.map { it.id })) Unit
        return data.rows("items").filter { row ->
            (f.folder.isBlank() || row.optString("directoryId") in dirs) &&
                (f.read.isEmpty() || read(row.id) == (f.read == "已读")) &&
                f.flags.all { marked(it, row.id) } &&
                f.tags.all { tag -> row.getJSONArray("tags").let { a -> (0 until a.length()).any { a.getString(it) == tag } } } &&
                (f.query.isBlank() || (row.optString("title") + row.optString("body")).contains(f.query, true))
        }
    }

    private fun showList() {
        current = ""
        clear()
        bar.addTextAction("•••") { sheet() }.contentDescription = "筛选条目"
        scope = matches(filter)
        val summary = listOf(filter.query, filter.read) + filter.flags.mapNotNull { marks[it] } +
            (data.rows("tags") + data.rows("folders")).filter { it.id in filter.tags || it.id == filter.folder }.map { it.getString("name") }
        label((if (offline) "本机 · " else "") + "${scope.size} / ${data.rows("items").size} 条  " + summary.filter { it.isNotBlank() }.joinToString("、"))
        if (scope.isEmpty()) {
            if (filter != Filters()) button("没有匹配条目 · 清除本集筛选") { filters.remove(space); showList() }
            else label("本集暂无条目")
        }
        if (page >= scope.size) page = 0
        if (page > 0) button("上一页") { page -= 30; listY = 0; showList() }
        scope.drop(page).take(30).forEach { row ->
            val info = listOf(if (read(row.id)) "已读" else "未读") + marks.filterKeys { marked(it, row.id) }.values
            button(row.getString("title") + "\n" + info.joinToString(" · ")) { listY = scroll.scrollY; study(row) }
        }
        if (scope.size > page + 30) button("下一页") { page += 30; listY = 0; showList() }
        restore(listY)
    }

    private fun sheet() {
        val dialog = BottomSheetDialog(context)
        val root = vertical().apply { setPadding(dp(16), dp(12), dp(16), dp(16)) }
        val groups = vertical()
        val f = filter.copy(tags = filter.tags.toMutableSet(), flags = filter.flags.toMutableSet())
        fun heading(name: String) = TextView(context).apply { text = name; textSize = 16f; minimumHeight = dp(32) }
        root.addView(heading("筛选条目"))
        val count = heading("")
        fun update() { count.text = "匹配 ${matches(f).size} 条" }
        val input = EditText(context).apply {
            hint = "搜索标题或正文"
            setText(f.query)
            doAfterTextChanged { f.query = it.toString().trim(); update() }
        }
        groups.addView(input)
        fun group(name: String, options: Map<String, String>, one: Boolean, checked: (String) -> Boolean, change: (String) -> Unit) {
            if (options.isEmpty()) return
            groups.addView(heading(name))
            val chips = ChipGroup(context).apply { isSingleSelection = one; isSelectionRequired = one }
            groups.addView(chips)
            options.forEach { (key, value) ->
                chips.addView(Chip(context).apply {
                    text = value
                    isCheckable = true
                    isChecked = checked(key)
                    setOnClickListener { change(key); update() }
                })
            }
        }
        fun MutableSet<String>.toggle(key: String) { if (!add(key)) remove(key) }
        val folders = data.rows("folders")
        if (folders.isNotEmpty()) group("子目录", mapOf("" to "全部") + folders.associate { it.id to it.getString("name") },
            true, { it == f.folder }) { f.folder = it }
        group("标签", data.rows("tags").associate { it.id to it.getString("name") }, false, { it in f.tags }) { f.tags.toggle(it) }
        group("阅读进度", mapOf("" to "全部", "已读" to "已读", "未读" to "未读"), true, { it == f.read }) { f.read = it }
        group("学习标记", marks, false, { it in f.flags }) { f.flags.toggle(it) }
        root.addView(ScrollView(context).apply { addView(groups) }, LayoutParams(-1, 0, 1f))
        update()
        root.addView(count)
        fun applyFilters(value: Filters) {
            filters[space] = value
            page = 0
            listY = 0
            dialog.dismiss()
            showList()
        }
        val line = LinearLayout(context)
        root.addView(line)
        button("清除筛选", parent = line) { applyFilters(Filters()) }
        button("完成", true, parent = line) { applyFilters(f) }
        root.addView(heading("当前工作集操作"))
        val actions = LinearLayout(context)
        root.addView(actions)
        button("学习记录", parent = actions) {
            dialog.dismiss()
            val records = data.rows("items").filter { read(it.id) }.sortedByDescending { prefs.getLong("read:" + it.id, 0) }
            val builder = AlertDialog.Builder(context).setTitle("学习记录")
            if (records.isEmpty()) builder.setMessage("此工作集暂无学习记录")
            else builder.setItems(records.map { it.getString("title") }.toTypedArray()) { _, i ->
                listY = scroll.scrollY
                scope = records
                study(records[i])
            }
            builder.show().track()
        }
        button(if (loading) "下载状态" else if (saved(space)) "管理本机副本" else "下载离线", parent = actions) {
            dialog.dismiss()
            when {
                loading -> AlertDialog.Builder(context).setTitle("下载详情")
                    .setMessage("正在获取「${title()}」的目录、条目和练习，完成后可离线阅读。")
                    .setPositiveButton("知道了", null).show().track()
                saved(space) -> removeCopy(space)
                else -> load(space, true)
            }
        }
        dialog.setContentView(root)
        root.layoutParams.height = (resources.displayMetrics.heightPixels * .8).toInt()
        dialog.behavior.state = BottomSheetBehavior.STATE_EXPANDED
        dialog.track().show()
    }

    private fun study(row: JSONObject) {
        if (current.isNotEmpty()) savePosition()
        clear()
        current = row.id
        val id = current
        prefs.edit().putLong("read:$id", System.currentTimeMillis()).apply()
        val body = row.getJSONObject("body")
        val pos = scope.indexOfFirst { it.id == id }
        val kind = data.rows("spaces").single().getString("kind")
        bar.addTextAction("•••") {
            val keys = marks.keys.toList()
            AlertDialog.Builder(context).setMultiChoiceItems(marks.values.toTypedArray(),
                BooleanArray(keys.size) { marked(keys[it], id) }) { _, i, checked ->
                prefs.edit().putBoolean(keys[i] + ":" + id, checked).apply()
            }.show().track()
        }.contentDescription = "学习标记"
        if (!body.optString("text").contains("____") || row.getString("title") != body.optString("text"))
            label(row.getString("title"), true)
        fun section(key: String, name: String) {
            val value = body.optString(key, "").trim()
            if (value.isNotEmpty()) { label(name, true); label(value) }
        }
        val text = body.optString("text", "")
        when (kind) {
            "words" -> {
                label(body.optString("pinyin", ""))
                section("meaning", "释义")
                section("example", "例句")
                section("comparison", "辨析")
                body.rows("questions").forEachIndexed { i, q ->
                    button("题目实例 ${i + 1} · ${q.optString("title", "打开题目")}") { question(q) }
                }
            }
            "qa" -> {
                val answer = body.optString("answer", "")
                if (answer.isBlank()) label("此条目暂无答案") else {
                    val start = column.childCount
                    button("查看答案", true) {
                        val control = column.getChildAt(start) as Button
                        val open = column.getChildAt(start + 1).visibility == GONE
                        control.text = if (open) "收起答案" else "查看答案"
                        for (i in start + 1 until column.childCount) column.getChildAt(i).visibility = if (open) VISIBLE else GONE
                    }
                    label(answer)
                    section("note", "解析")
                    section("scoring", "评分要点")
                    for (i in start + 1 until column.childCount) column.getChildAt(i).visibility = GONE
                }
            }
            "pairs" -> pairs(body.rows("pairs"))
            else -> {
                if (text.contains("____")) blanks(text, body.optJSONArray("answers") ?: JSONArray())
                else if (text != row.optString("title")) label(text)
                if (body.rows("nodes").isNotEmpty()) structure(body.rows("nodes"))
                section("highlight", "重点")
            }
        }
        if (kind != "qa") section("note", "说明")
        section("source", "出处")
        if (scope.size > 1) {
            fun move(delta: Int) {
                button(if (delta < 0) "‹ 上一条" else "下一条 ›", active = delta > 0, parent = nav) { study(scope[pos + delta]) }
                nav.getChildAt(nav.childCount - 1).apply {
                    isEnabled = pos + delta in scope.indices
                    alpha = if (isEnabled) 1f else .4f
                }
            }
            move(-1)
            button("${pos + 1} / ${scope.size}\n目录", parent = nav) {
                val names = scope.map { (if (it.id == current) "✓ 当前 · " else "") + it.getString("title") }
                AlertDialog.Builder(context).setSingleChoiceItems(names.toTypedArray(), pos) { d, i ->
                    d.dismiss()
                    if (i != pos) study(scope[i])
                }.show().track()
            }
            move(1)
        }
        restore(prefs.getInt("y:$id", 0))
    }

    private fun blanks(text: String, answers: JSONArray) {
        val parts = text.split("____")
        if (parts.lastIndex != answers.length() || (0 until answers.length()).any { answers.optString(it, "").isBlank() }) {
            label(text)
            label("空位与答案不匹配")
            return
        }
        val key = "hint:$current:" + text.hashCode()
        var shown = prefs.getInt(key, 0).coerceIn(0, answers.length())
        val line = TextView(context).apply { textSize = 18f; setLineSpacing(dp(8).toFloat(), 1f) }
        column.addView(line, rowParams())
        fun render() {
            line.text = parts.mapIndexed { i, part ->
                part + when {
                    i == parts.lastIndex -> ""
                    i < shown -> "【${answers.getString(i)}】"
                    else -> "〔空${i + 1}〕"
                }
            }.joinToString("")
        }
        render()
        val index = column.childCount
        if (shown < answers.length()) button("揭示第 ${shown + 1} 空", true) {
            prefs.edit().putInt(key, ++shown).apply()
            render()
            val control = column.getChildAt(index) as Button
            if (shown == answers.length()) control.visibility = GONE else control.text = "揭示第 ${shown + 1} 空"
        }
    }

    private fun pairs(rows: List<JSONObject>) {
        if (rows.isEmpty()) return label("暂无配对内容")
        val prompt = TextView(context).apply { textSize = 20f }
        column.addView(prompt, rowParams())
        val start = column.childCount
        fun round() {
            column.removeViews(start, column.childCount - start)
            val order = rows.shuffled()
            var i = 0
            fun show() { prompt.text = "本轮 ${i + 1} / ${order.size}\n" + order[i].getString("left") }
            show()
            order.shuffled().forEach { pair ->
                button(pair.getString("right")) {
                    if (pair.getString("right") != order[i].getString("right")) toast("再试一次")
                    else if (++i < order.size) show()
                    else {
                        prompt.text = "本轮完成"
                        column.removeViews(start, column.childCount - start)
                        button("再练一轮") { round() }
                    }
                }
            }
        }
        round()
    }

    private fun question(q: JSONObject) {
        val options = q.optJSONArray("options") ?: JSONArray()
        val answer = q.optString("answer", "").trim().uppercase()
        val stem = q.optString("stem", "").ifBlank { q.optString("title", "") }
        val valid = answer.length == 1 && answer[0] - 'A' in 0 until options.length()
        val builder = AlertDialog.Builder(context).setTitle(stem)
            .setNegativeButton("返回词条", null)
        if (stem.isBlank() || options.length() == 0 || (0 until options.length()).any { options.optString(it, "").isBlank() }) {
            builder.setMessage("题面不完整").show().track()
            return
        }
        val names = Array(options.length()) { i -> "${'A' + i}  ${options.getString(i)}" }
        var pick = -1
        builder.setSingleChoiceItems(names, -1) { _, i -> pick = i }
        if (valid) builder.setPositiveButton("核对答案", null) else builder.setTitle("暂无有效答案 · " + stem)
        val dialog = builder.show().track()
        if (valid) dialog.getButton(-1).setOnClickListener {
            if (pick < 0) return@setOnClickListener toast("请先选择")
            dialog.listView.isEnabled = false
            prefs.edit().putInt("practice:$space:$current:" + q.toString().hashCode(), pick).apply()
            it.visibility = GONE
            dialog.setTitle(stem + "\n" + (if ('A' + pick == answer[0]) "答对了" else "答错了") + " · 正确选项 $answer\n" + q.optString("explanation"))
        }
    }

    private fun structure(nodes: List<JSONObject>) {
        val key = "node:$current"
        var picked = prefs.getString(key, "0")
        val views = mutableMapOf<String, Button>()
        val details = mutableMapOf<String, String>()
        val branches = mutableSetOf<String>()
        val collapsed = prefs.getStringSet("fold:$current", emptySet()).orEmpty().toMutableSet()
        var outlineY = 0
        var graphPath: String? = null
        val panel = LinearLayout(context)
        column.addView(panel, rowParams())
        val outline = vertical()
        column.addView(outline, rowParams())
        val info = TextView(context).apply { textSize = 16f }
        var canvas: MindMapGraphView? = null
        fun select(path: String) {
            canvas?.pickedPath = path
            picked = path
            prefs.edit().putString(key, path).apply()
            views.forEach { (k, v) ->
                v.visibility = if (collapsed.any { k.startsWith("$it.") }) GONE else VISIBLE
                v.isSelected = k == path
                if (k in branches) v.setCompoundDrawablesWithIntrinsicBounds(0, 0, if (k in collapsed) android.R.drawable.arrow_down_float else android.R.drawable.arrow_up_float, 0)
                v.setTextColor(context.getColor(if (v.isSelected) R.color.fb_primary else R.color.fb_text_title))
            }
            info.text = listOf("当前节点 · " + views[path]?.text.toString().trim(), details[path].orEmpty())
                .filter { it.isNotBlank() }.joinToString("\n")
        }
        fun build(list: List<JSONObject>, prefix: String, depth: Int): List<MindMapNode> =
            list.mapIndexed { i, n ->
                val path = prefix + i
                val name = n.getString("text")
                details[path] = n.optString("body", "")
                if (n.rows("children").isNotEmpty()) branches.add(path)
                val view = Button(context).apply {
                    text = "　".repeat(depth.coerceAtMost(6)) + name
                    gravity = Gravity.START or Gravity.CENTER_VERTICAL
                    minimumHeight = dp(48)
                    setBackgroundResource(R.drawable.bg_fb_card_line_ripple)
                    setOnClickListener {
                        if (path in branches && (picked == path || path in collapsed)) {
                            if (!collapsed.remove(path)) collapsed.add(path)
                            prefs.edit().putStringSet("fold:$current", collapsed.toSet()).apply()
                        }
                        select(path)
                    }
                }
                views[path] = view
                outline.addView(view, rowParams())
                MindMapNode(name, build(n.rows("children"), "$path.", depth + 1))
            }
        val roots = build(nodes, "", 0)
        select(picked?.takeIf { it in views } ?: "0")
        if (nodes.size > 1 || nodes.any { it.rows("children").isNotEmpty() }) {
            val graph = MindMapGraphView(context).apply {
                setNightMode(!resources.getBoolean(R.bool.light_system_bars))
                setNodes(roots)
                expandAll()
                pickedPath = picked
                onPickPath = { path ->
                    collapsed.removeAll { path.startsWith("$it.") }
                    graphPath = path
                    select(path)
                }
                visibility = GONE
            }
            canvas = graph
            column.addView(graph, rowParams().apply { height = dp(360) })
            button("大纲", parent = panel) {
                if (graph.visibility == VISIBLE) {
                    graph.visibility = GONE
                    outline.visibility = VISIBLE
                    restore(outlineY)
                }
            }
            button("导图", parent = panel) {
                if (outline.visibility == VISIBLE) {
                    outlineY = scroll.scrollY
                    outline.visibility = GONE
                    graph.visibility = VISIBLE
                    if (graphPath != picked) graph.doOnLayout { graph.centerPicked() }
                    graphPath = picked
                }
            }
        }
        column.addView(info, rowParams())
    }

    private fun savePosition() {
        if (current.isNotEmpty()) prefs.edit().putInt("y:$current", scroll.scrollY).apply()
    }

    override fun onDetachedFromWindow() {
        activeDialog?.dismiss()
        savePosition()
        super.onDetachedFromWindow()
    }

    fun back(): Boolean {
        if (denied) return false
        when {
            current.isNotEmpty() -> { savePosition(); showList() }
            space.isNotEmpty() -> {
                generation++
                loading = false
                space = ""
                home()
            }
            else -> return false
        }
        return true
    }
}
