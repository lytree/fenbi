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

internal class WorkspaceStudyView(context: Context, data: JSONObject, key: String) : ScrollView(context) {
    private val prefs = context.getSharedPreferences(key, Context.MODE_PRIVATE)
    private val column = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private val spaces = data.rows("spaces").associateBy { it.id }
    private val items = data.rows("items").associateBy { it.id }
    private val folders = data.rows("folders")
    private val tags = data.rows("tags")
    private val links = data.rows("links")
    private var space = ""
    private var folder = ""
    private var filter = ""
    private var page = 0
    private var current = ""
    private var scope = emptyList<JSONObject>()
    private val selected = mutableSetOf<String>()
    private val history = mutableListOf<String>()
    private val JSONObject.id get() = getString("id")
    private fun JSONObject.rows(name: String): List<JSONObject> {
        val array = optJSONArray(name) ?: return emptyList()
        return List(array.length()) { array.getJSONObject(it) }
    }

    init {
        val margin = (16 * resources.displayMetrics.density).toInt()
        column.setPadding(margin, margin, margin, margin)
        addView(column, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        home()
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
            if (!heading && current.isNotEmpty()) setBackgroundResource(R.drawable.bg_fb_card_line)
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
        scrollTo(0, 0)
    }

    private fun home() {
        clear()
        space = ""
        current = ""
        history.clear()
        items[prefs.getString("last", "").orEmpty()]?.let { last ->
            button("继续学习 · " + last.getString("title"), primary = true) {
                browse(last.getString("workspaceId"))
                study(last)
            }
        }
        label("我的工作集", true)
        for ((id, w) in spaces) {
            val list = items.values.filter { it.getString("workspaceId") == id }
            val done = list.count { prefs.getBoolean("mastered:" + it.id, false) }
            button(w.optString("icon") + " " + w.getString("name") + "   " + done + " / " + list.size) { browse(id) }
        }
        button("我的收藏") { browse("*", "favorite") }
        button("待复习") { browse("*", "review") }
    }

    private fun browse(id: String, mode: String = "") {
        space = id
        filter = mode
        folder = ""
        selected.clear()
        history.clear()
        page = 0
        showList()
    }

    private fun showList() {
        clear()
        current = ""
        button("← 我的工作集") { home() }
        label(spaces[space]?.getString("name") ?: if (filter == "review") "待复习" else "我的收藏", true)
        val choices = folders.filter { it.getString("workspaceId") == space }
        if (choices.isNotEmpty()) {
            button(choices.find { it.id == folder }?.getString("name") ?: "全部目录") {
                val names = listOf("全部目录") + choices.map { it.getString("name") }
                android.app.AlertDialog.Builder(context).setItems(names.toTypedArray()) { _, i ->
                    folder = choices.getOrNull(i - 1)?.id.orEmpty()
                    page = 0
                    showList()
                }.show()
            }
        }
        val labels = tags.filter { it.getString("workspaceId") == space }
        if (labels.isNotEmpty()) button("标签筛选 · 已选 " + selected.size) {
            val checked = BooleanArray(labels.size) { labels[it].id in selected }
            android.app.AlertDialog.Builder(context)
                .setMultiChoiceItems(labels.map { it.getString("name") }.toTypedArray(), checked) { _, i, on -> checked[i] = on }
                .setPositiveButton("确定") { _, _ ->
                    selected.clear()
                    labels.forEachIndexed { i, t -> if (checked[i]) selected.add(t.id) }
                    page = 0
                    showList()
                }.show()
        }
        val allowed = mutableSetOf(folder)
        if (folder.isNotEmpty()) choices.forEach { if (it.optString("parentId") in allowed) allowed.add(it.id) }
        scope = items.values.filter { row ->
            (space == "*" || row.getString("workspaceId") == space) &&
                (filter.isEmpty() || prefs.getBoolean(filter + ":" + row.id, false)) &&
                (folder.isEmpty() || row.getString("directoryId") in allowed) &&
                selected.all { tag -> row.getJSONArray("tags").let { a -> (0 until a.length()).any { a.getString(it) == tag } } }
        }
        if (page >= scope.size) page = 0
        label(when {
            scope.isNotEmpty() -> "共 ${scope.size} 条"
            filter == "favorite" -> "还没有收藏的内容"
            filter == "review" -> "暂无待复习内容"
            selected.isNotEmpty() -> "没有同时符合所选标签的内容"
            else -> "当前目录暂无内容"
        })
        if (page > 0) button("上一页") { page -= 30; showList() }
        scope.drop(page).take(30).forEach { row -> button(row.getString("title")) { study(row) } }
        if (scope.size > page + 30) button("下一页") { page += 30; showList() }
    }

    private fun tree(nodes: List<JSONObject>, depth: Int = 0) {
        for (node in nodes) {
            val children = node.rows("children")
            val title = "　".repeat(depth.coerceAtMost(6)) + node.optString("text")
            if (children.isEmpty()) label(title) else {
                val start = column.childCount
                var expanded = true
                button("▸ " + title) {
                    for (i in start + 1 until column.childCount) {
                        val child = column.getChildAt(i)
                        if ((child.tag as? Int ?: -1) <= depth) break
                        child.visibility = if (expanded) GONE else VISIBLE
                    }
                    expanded = !expanded
                }
                column.getChildAt(start).tag = depth
                tree(children, depth + 1)
            }
            if (children.isEmpty() && title.isNotBlank()) column.getChildAt(column.childCount - 1).tag = depth
        }
    }

    private fun study(row: JSONObject, reveal: Int = 0) {
        clear()
        current = row.id
        prefs.edit().putString("last", current).apply()
        val body = row.getJSONObject("body")
        val kind = spaces.getValue(row.getString("workspaceId")).getString("kind")
        val pos = scope.indexOfFirst { it.id == current }
        val progress = if (pos >= 0) "    ·    ${pos + 1} / ${scope.size}" else ""
        button("← 返回    ${spaces.getValue(row.getString("workspaceId")).optString("name")}$progress") { back() }
        val text = body.optString("text")
        if (row.getString("title") != text || kind == "words") label(row.getString("title"), true)
        if (kind == "words") label(body.optString("pinyin"))
        if (kind == "outline") tree(body.rows("nodes"))
        if (kind == "map") {
            fun node(row: JSONObject): MindMapNode =
                MindMapNode(row.optString("text"), row.rows("children").map(::node))
            val nodes = body.rows("nodes").map(::node)
            if (nodes.isNotEmpty()) {
                column.addView(MindMapGraphView(context).apply {
                    layoutParams = rowParams().apply { height = dp(300) }
                    setNightMode(!resources.getBoolean(R.bool.light_system_bars))
                    setNodes(nodes)
                    expandAll()
                    fitToView()
                })
            }
        }
        val answers = body.optJSONArray("answers") ?: JSONArray()
        if (kind == "cards" || kind == "outline") {
            var shown = text
            for (i in 0 until minOf(reveal, answers.length())) shown = shown.replaceFirst("____", answers.getString(i))
            label(shown)
        }
        if (kind == "pairs") {
            val pairs = body.rows("pairs").shuffled()
            var index = 0
            val prompt = TextView(context).apply { textSize = 20f; this.text = pairs.firstOrNull()?.optString("left") }
            column.addView(prompt)
            pairs.shuffled().forEach { pair ->
                button(pair.optString("right")) {
                    if (index < pairs.size && pairs[index] === pair) {
                        index++
                        prompt.text = pairs.getOrNull(index)?.optString("left") ?: "全部完成"
                    } else if (index < pairs.size) prompt.text = "再试一次 · " + pairs[index].optString("left")
                }
            }
        }
        if (reveal < answers.length()) button("揭示下一空", primary = true) { study(row, reveal + 1) }
        if (reveal <= answers.length()) button("查看答案与说明", primary = reveal == answers.length()) { study(row, answers.length() + 1) }
        else for (field in listOf("meaning", "answer", "example", "comparison", "highlight", "note", "scoring", "source"))
            label(body.optString(field))
        val actions = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = rowParams()
        }
        column.addView(actions)
        for ((k, title) in listOf("favorite" to "收藏", "review" to "待复习", "mastered" to "已掌握")) {
            val pref = "$k:$current"
            val on = prefs.getBoolean(pref, false)
            button(if (on) "✓ $title" else title, active = on, parent = actions) {
                prefs.edit().putBoolean(pref, !on).apply()
                study(row, reveal)
            }
        }
        if (pos > 0) button("上一条") { study(scope[pos - 1]) }
        if (pos >= 0 && pos < scope.lastIndex) button("下一条") { study(scope[pos + 1]) }
        for (link in links) {
            val a = link.getString("firstId")
            val b = link.getString("secondId")
            if (current != a && current != b) continue
            val other = items[if (current == a) b else a] ?: continue
            button("关联 · " + other.getString("title")) { history.add(current); study(other) }
        }
    }

    fun back(): Boolean {
        when {
            history.isNotEmpty() -> study(items.getValue(history.removeAt(history.lastIndex)))
            current.isNotEmpty() -> showList()
            space.isNotEmpty() -> home()
            else -> return false
        }
        return true
    }
}
