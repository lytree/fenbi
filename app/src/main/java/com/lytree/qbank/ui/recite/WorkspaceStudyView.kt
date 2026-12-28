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
import android.widget.FrameLayout
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import android.widget.EditText
import android.widget.Toast
import androidx.core.view.doOnLayout
import androidx.core.widget.doAfterTextChanged
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.lytree.qbank.data.recite.ReciteOffline
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.ui.widget.FbTitleBar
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
    private val refresh = SwipeRefreshLayout(context)
    private val nav = actionRow()

    private fun actionRow() = object : LinearLayout(context) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val width = minOf(MeasureSpec.getSize(widthMeasureSpec), dp(400))
            super.onMeasure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), heightMeasureSpec)
        }
    }
    private var catalog = JSONObject()
    private var data = JSONObject()
    private var space = ""
    private var current = ""
    private var page = 0
    private var listY = 0
    private var needsRefresh = false
    private var archived = false
    private var normalY = 0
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
        set(value) {
            field = value
            refresh.isRefreshing = value
        }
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
    private fun title() = catalog.rows("spaces").find { it.id == space }?.getString("name") ?: data.rows("spaces").firstOrNull { it.id == space }?.getString("name") ?: "背诵学习"
    private fun toast(msg: String) = Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()

    init {
        orientation = VERTICAL
        column.setPadding(dp(16), dp(12), dp(16), dp(16))
        scroll.addView(column)
        refresh.addView(scroll)
        refresh.setColorSchemeResources(R.color.fb_primary)
        refresh.setOnRefreshListener {
            if (!loading && current.isEmpty() && !denied) load(space)
            else refresh.isRefreshing = loading
        }
        addView(refresh, LayoutParams(-1, 0, 1f))
        addView(nav, LayoutParams(-1, -2).apply { gravity = Gravity.CENTER_HORIZONTAL })
    }

    fun checkAccount(): Boolean {
        if (CloudSync.load(context) == session) return true
        generation++
        activeDialog?.dismiss()
        clear()
        visibility = GONE
        return false
    }

    /** Same-account, transient navigation state. Never reopen a detail or mark anything read. */
    fun saveUiState() = android.os.Bundle().apply {
        putString("owner", session.baseUrl + "|" + session.identifier)
        putString("space",space); putInt("page",page); putInt("listY",if(current.isEmpty()) scroll.scrollY else listY)
        putBoolean("archived",archived)
        val f=filter
        putString("query",f.query);putString("folder",f.folder);putString("read",f.read)
        putStringArrayList("tags",ArrayList(f.tags));putStringArrayList("flags",ArrayList(f.flags))
    }
    fun restoreUiState(saved:android.os.Bundle?, initial: String = "") {
        if(saved==null||saved.getString("owner")!=session.baseUrl+"|"+session.identifier){load(initial);return}
        space=saved.getString("space").orEmpty()
        page=saved.getInt("page").coerceAtLeast(0);listY=saved.getInt("listY").coerceAtLeast(0)
        homeY=if(space.isEmpty())listY else 0
        archived=saved.getBoolean("archived")
        filters[space]=Filters(saved.getString("query").orEmpty(),saved.getString("folder").orEmpty(),saved.getString("read").orEmpty(),
            saved.getStringArrayList("tags").orEmpty().toMutableSet(),saved.getStringArrayList("flags").orEmpty().toMutableSet())
        load(space)
    }
    fun load(id: String, download: Boolean = false) {
        if (denied || !checkAccount()) return
        val ticket = ++generation
        if (space.isEmpty()) homeY = scroll.scrollY
        if (!download && space != id) {
            space = id
            page = 0
            listY = 0
            data = JSONObject()
        }
        val keepList = !download && id.isNotEmpty() && data.has("items")
        loading = true
        if (id.isEmpty() && catalog.has("spaces")) home()
        else if (download) toast("正在下载当前工作集")
        else if (!keepList) { clear(); label("正在加载…") }
        jobs.launch {
            val cache = withContext(io) {
                if (prefs.getBoolean("access-blocked:$id", false)) null
                else ReciteOffline.local(context, session, id)
            }
            if (ticket != generation || !checkAccount()) return@launch
            fun display(doc: JSONObject, local: Boolean) {
                offline = local
                if (id.isEmpty()) {
                    if (!local) {
                        needsRefresh = false
                        val visible = doc.rows("spaces").map { it.id }.toSet()
                        val edit = prefs.edit()
                        for (previous in catalog.rows("spaces")) {
                            if (previous.id !in visible && saved(previous.id))
                                edit.putString("orphan:" + previous.id, previous.getString("name"))
                        }
                        for (id in visible) edit.remove("orphan:$id")
                        edit.apply()
                    }
                    catalogOffline = local
                    catalog = doc
                    home()
                } else {
                    data = doc
                    showList()
                }
            }
            if (cache != null && !download && !keepList && !(id.isEmpty() && catalog.has("spaces"))) display(cache, true)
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
                    refresh.isEnabled = false
                    data = JSONObject()
                    catalog = JSONObject()
                    label("无访问权限，请重新登录")
                    bar.clearActions()
                }
                download -> {
                    if (result.isSuccess) prefs.edit().remove("access-blocked:$id").apply()
                    toast(if (result.isSuccess) "下载完成" else "下载失败，已保留原副本")
                    home()
                }
                current.isNotEmpty() -> Unit
                result.isSuccess -> {
                    prefs.edit().remove("access-blocked:$id").apply()
                    if (id.isEmpty()) homeY = scroll.scrollY
                    if (id.isNotEmpty() && data.has("items")) listY = scroll.scrollY
                    display(result.getOrThrow(), false)
                }
                keepList -> toast("刷新失败，已保留当前列表")
                cache != null -> {
                    if (id.isEmpty()) homeY = scroll.scrollY else listY = scroll.scrollY
                    display(cache, true)
                    toast("刷新失败，正在使用本机内容")
                }
                else -> {
                    clear()
                    contrastEntry()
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
        isRead: Boolean? = null,
        enabled: Boolean = true,
        weight: Float = 1f,
        action: () -> Unit
    ) {
        val item = Button(context).apply {
            text = value
            isAllCaps = false
            layoutParams = if (parent === column) rowParams() else LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, weight
            ).apply { marginStart = dp(4); marginEnd = dp(4) }
            isEnabled = enabled
            alpha = if (enabled) 1f else .38f
            minimumHeight = resources.getDimensionPixelSize(R.dimen.fb_btn_h)
            stateListAnimator = null
            gravity = if (primary || parent !== column) Gravity.CENTER else Gravity.START or Gravity.CENTER_VERTICAL
            setBackgroundResource(if (primary) R.drawable.bg_fb_submit_wide else R.drawable.bg_fb_card_line_ripple)
            if (active) backgroundTintList = android.content.res.ColorStateList.valueOf(context.getColor(R.color.fb_primary_bg))
            setTextColor(context.getColor(when {
                primary -> R.color.fb_button_on
                active -> R.color.fb_primary
                else -> R.color.fb_text_title
            }))
            textSize = 15f
            if (parent === column) {
                setPadding(dp(10), dp(6), dp(10), dp(6))
            } else {
                textSize = 13f
                minWidth = 0
                background = android.graphics.drawable.InsetDrawable(background, 0, dp(6), 0, dp(6))
                setPadding(dp(3), dp(7), dp(3), dp(7))
            }
            setOnClickListener { action() }
        }
        if (isRead == null) {
            parent.addView(item)
            return
        }
        val status = TextView(context).apply {
            text = if (isRead) "已读" else "未读"
            textSize = 13f
            setTextColor(context.getColor(if (isRead) R.color.fb_text_secondary else R.color.fb_primary))
        }
        item.elevation = 0f
        val statusWidth = kotlin.math.ceil(status.paint.measureText(status.text.toString())).toInt()
        item.setPaddingRelative(dp(14), dp(8), dp(26) + statusWidth, dp(8))
        parent.addView(FrameLayout(context).apply {
            addView(item, FrameLayout.LayoutParams(-1, -2))
            addView(status, FrameLayout.LayoutParams(-2, -2, Gravity.END or Gravity.CENTER_VERTICAL).apply {
                marginEnd = dp(14)
            })
        }, rowParams())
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

    var onContrast:(()->Unit)?=null
    fun restoreAfterContrast(){visibility=VISIBLE;if(space.isEmpty())home() else showList()}
    private fun contrastEntry(){
        if(onContrast!=null && com.lytree.qbank.data.cloud.ContrastSyncCoordinator.canOpen(context))
            button("实词对比辨析"){if(space.isEmpty())homeY=scroll.scrollY else listY=scroll.scrollY;onContrast?.invoke()}
    }
    private fun home() {
        refresh.isEnabled = true
        clear()
        current = ""
        contrastEntry()
        bar.addTextAction(if (archived) "总目录" else "归档列表") {
            if (!archived) normalY = scroll.scrollY
            archived = !archived
            homeY = if (archived) 0 else normalY
            home()
        }.setOnLongClickListener { manage(); true }
        if (catalogOffline) label("本机目录 · 下拉重试")
        val rows = catalog.rows("items").groupBy { it.getString("workspaceId") }
        val spaces = catalog.rows("spaces").filter { it.optBoolean("archived", prefs.getBoolean("archive:" + it.id, false)) == archived }
        if (!loading && spaces.isEmpty()) label(if (archived) "暂无已归档工作集" else "当前账号暂无工作集")
        for (w in spaces) {
            val list = rows[w.id].orEmpty()
            val status = if (saved(w.id)) "已下载" else "尚未下载"
            val summary = if (list.isEmpty()) "暂无条目" else "已读 ${list.count { read(it.id) }} / ${list.size}"
            button(w.getString("name") + "\n$summary  ·  $status") {
                if (!loading) load(w.id)
            }
            val card = column.getChildAt(column.childCount - 1)
            fun menu() {
                if (loading || !checkAccount()) return
                val actions = mutableListOf<Pair<CharSequence, () -> Unit>>()
                val local = saved(w.id)
                val canChange = !needsRefresh && !catalogOffline && catalog.has("cursor")
                actions.add("学习记录" to {
                    val records = list.filter { read(it.id) }.sortedByDescending { prefs.getLong("read:" + it.id, 0) }
                    val details = records.take(100).mapNotNull { row ->
                        row.optString("title").takeIf { it.isNotBlank() }?.let { title ->
                            val stamp = prefs.getLong("read:" + row.id, 0)
                            title + " · " + java.text.DateFormat.getDateTimeInstance().format(java.util.Date(stamp))
                        }
                    }
                    val message = "已读 " + records.size + " / " + list.size + " 条"
                    val dialog = AlertDialog.Builder(context).setTitle(w.getString("name") + " · 学习记录")
                        .setPositiveButton("关闭", null)
                        .setNeutralButton("查看条目") { _, _ -> load(w.id) }
                    if (details.isNotEmpty()) dialog.setItems((listOf(message) + details).toTypedArray()) { _, _ -> load(w.id) }
                    else dialog.setMessage(message + "\n条目详情与关联题目进度请在工作集内查看。")
                    dialog.show().track()
                })
                actions.add((if (local) "更新离线副本" else "下载供离线") to { load(w.id, true) })
                if (local) actions.add("移除本机副本" to { removeCopy(w.id) })
                if (canChange) actions.add((if (archived) "取消归档" else "归档") to {
                    changeSpace(w, if (archived) "restore" else "archive")
                })
                if (canChange && w.optBoolean("canDelete")) {
                    val text = android.text.SpannableString("删除工作集")
                    text.setSpan(android.text.style.ForegroundColorSpan(context.getColor(R.color.fb_danger_text)),
                        0, text.length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    actions.add(text to { confirmRemoval(w) })
                }
                AlertDialog.Builder(context).setTitle(w.getString("name")).setItems(actions.map { it.first }.toTypedArray()) { _, index ->
                    if (loading || !checkAccount()) return@setItems
                    homeY = scroll.scrollY
                    actions[index].second()
                }.show().track()
            }
            column.removeView(card)
            val cardRow = LinearLayout(context).apply {
                orientation = HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                addView(card, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
                addView(Button(context).apply {
                    text = "⋯"
                    isAllCaps = false
                    contentDescription = w.getString("name") + " 操作"
                    minimumWidth = dp(48)
                    minimumHeight = dp(48)
                    setPadding(0, 0, 0, 0)
                    setBackgroundResource(R.drawable.bg_fb_card_line_ripple)
                    setTextColor(context.getColor(R.color.fb_primary))
                    setOnClickListener { menu() }
                }, LayoutParams(dp(48), dp(48)).apply { marginStart = dp(6) })
            }
            column.addView(cardRow, rowParams())
            card.setOnLongClickListener { menu(); true }
            card.setOnContextClickListener { menu(); true }
            card.setOnKeyListener { _, key, event ->
                val match = key == android.view.KeyEvent.KEYCODE_MENU ||
                    key == android.view.KeyEvent.KEYCODE_F10 && event.isShiftPressed
                if (match && event.action == android.view.KeyEvent.ACTION_UP) menu()
                match
            }
        }
        restore(homeY)
    }

    private fun confirmRemoval(w: JSONObject) {
        if (!w.optBoolean("canDelete")) return
        val dialog = AlertDialog.Builder(context).setTitle("删除「${w.getString("name")}」？")
            .setMessage("永久删除当前账号下该工作集的目录、条目、自定义题、标签、关联和云端草稿。同步后各设备不再显示该集。学习记录与已下载文件不会远程擦除，其他工作集和题库保留。")
            .setNegativeButton("取消", null)
            .setPositiveButton("确认删除") { _, _ -> changeSpace(w, "deleteSpace") }
            .show().track()
        dialog.getButton(-2).requestFocus()
        dialog.getButton(-1).setTextColor(context.getColor(R.color.fb_danger_text))
    }

    private fun changeSpace(w: JSONObject, action: String) {
        if (loading || !checkAccount()) return
        if (needsRefresh || catalogOffline || !catalog.has("cursor")) {
            toast("请先联网刷新目录，核对工作集状态后再操作")
            load("")
            return
        }
        val ticket = ++generation
        val cursor = catalog.getLong("cursor")
        loading = true
        jobs.launch {
            val result = withContext(io) {
                runCatching { CloudSync.changeWorkspace(session, w.id, cursor, action) }
            }
            if (ticket != generation || !checkAccount()) return@launch
            loading = false
            needsRefresh = true
            if (result.isFailure) {
                toast("未确认操作结果，正在刷新目录，请核对后再操作")
            } else {
                toast(when (action) {
                    "deleteSpace" -> "工作集已删除"
                    "restore" -> "已取消归档"
                    else -> "已归档，可在归档列表查看"
                })
            }
            load("")
        }
    }

    private fun manage() {
        val list = catalog.rows("spaces").filter { saved(it.id) }.toMutableList()
        for ((key, name) in prefs.all) {
            if (!key.startsWith("orphan:")) continue
            val id = key.removePrefix("orphan:")
            if (saved(id) && list.none { it.id == id })
                list.add(JSONObject().put("id", id).put("name", "$name · 已不在目录"))
        }
        if (list.isEmpty()) return toast("暂无本机下载")
        AlertDialog.Builder(context).setTitle("离线管理")
            .setItems(list.map { it.getString("name") + " · " + size(it.id) }.toTypedArray()) { _, i -> removeCopy(list[i].id) }.show().track()
    }

    private fun removeCopy(id: String) {
        AlertDialog.Builder(context).setMessage("移除本机副本将释放 ${size(id)}，不会更改服务器内容或学习记录。若工作集已删除，将无法重新下载。")
            .setNegativeButton("取消", null).setPositiveButton("移除") { _, _ ->
                ReciteOffline.copyFile(context, session, id).delete()
                prefs.edit().remove("orphan:$id").apply()
                if (space.isEmpty()) home() else back()
            }.show().track()
    }

    private fun directoryIds(row: JSONObject): Set<String> = buildSet {
        add(row.optString("directoryId"))
        val extra = row.optJSONObject("body")?.optJSONArray("additionalDirectoryIds")
        if (extra != null) for (index in 0 until extra.length()) {
            (extra.opt(index) as? String)?.takeIf { it.isNotEmpty() }?.let { add(it) }
        }
    }

    private fun matches(f: Filters): List<JSONObject> {
        val dirs = mutableSetOf(f.folder)
        val folders = data.rows("folders")
        if (f.folder.isNotEmpty()) while (dirs.addAll(folders.filter { it.optString("parentId") in dirs }.map { it.id })) Unit
        return data.rows("items").filter { row ->
            (f.folder.isBlank() || directoryIds(row).any { it in dirs }) &&
                (f.read.isEmpty() || read(row.id) == (f.read == "已读")) &&
                f.flags.all { marked(it, row.id) } &&
                f.tags.all { tag -> row.getJSONArray("tags").let { a -> (0 until a.length()).any { a.getString(it) == tag } } } &&
                (f.query.isBlank() || (row.optString("title") + row.optString("body")).contains(f.query, true))
        }
    }

    private fun metadata(row: JSONObject): String {
        val directories = directoryIds(row)
        val folder = data.rows("folders").filter { it.id in directories }.joinToString("、") { it.optString("name") }
        val ids = row.getJSONArray("tags").let { a -> List(a.length()) { a.getString(it) }.toSet() }
        val names = data.rows("tags").filter { it.id in ids }.joinToString("、") { it.getString("name") }
        return listOfNotNull(folder.takeIf { it.isNotBlank() }?.let { "分类：$it" },
            names.takeIf { it.isNotBlank() }?.let { "标签：$it" }).joinToString(" · ")
    }

    private fun showList() {
        refresh.isEnabled = true
        current = ""
        clear()
        contrastEntry()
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
        scope.drop(page).take(30).forEach { row ->
            val meaning = row.optJSONObject("body")?.optString("meaning", "").orEmpty().trim()
            val flags = marks.filterKeys { marked(it, row.id) }.values.joinToString(" · ")
            val text = listOf(row.getString("title"), metadata(row), meaning, flags)
                .filter { it.isNotBlank() }.joinToString("\n")
            button(text, isRead = read(row.id)) { listY = scroll.scrollY; study(row) }
        }
        if (scope.size > 30) {
            fun turn(delta: Int) {
                page += delta
                listY = 0
                showList()
            }
            button("‹ 上一页", parent = nav, enabled = page > 0) { turn(-30) }
            button("${page / 30 + 1} / ${(scope.size + 29) / 30} ▾", parent = nav) {
                val count = (scope.size + 29) / 30
                val field = EditText(context).apply {
                    inputType = android.text.InputType.TYPE_CLASS_NUMBER
                    hint = "页码 1–$count"
                    setText((page / 30 + 1).toString()); selectAll()
                }
                AlertDialog.Builder(context).setTitle("跳转页码").setView(field)
                    .setNegativeButton("取消", null)
                    .setPositiveButton("跳转") { _, _ ->
                        val n = field.text.toString().toIntOrNull()
                        if (n != null && n in 1..count) { page = (n-1)*30; listY=0; showList() }
                        else toast("请输入 1–$count 的页码")
                    }.show().track()
            }
            button("下一页 ›", parent = nav, active = true, enabled = page + 30 < scope.size) { turn(30) }
        }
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
            setSingleLine(true)
            doAfterTextChanged { f.query = it.toString().trim(); update() }
        }
        groups.addView(input)
        fun selector(name: String, options: Map<String, String>, single: Boolean, selected: () -> Set<String>, changed: (Set<String>) -> Unit) {
            if (options.isEmpty()) return
            groups.addView(heading(name))
            val trigger = Button(context).apply {
                isAllCaps = false
                minimumHeight = dp(48)
                gravity = Gravity.START or Gravity.CENTER_VERTICAL
                setPadding(dp(12), 0, dp(12), 0)
                setBackgroundResource(R.drawable.bg_fb_card_line_ripple)
                setTextColor(context.getColor(R.color.fb_text_title))
            }
            fun refreshTrigger() {
                val names = selected().mapNotNull(options::get)
                trigger.text = (if (names.isEmpty()) "全部" else if (names.size == 1) names[0] else "已选 ${names.size} 项") + "  ▾"
                trigger.contentDescription = name + "：" + trigger.text
            }
            refreshTrigger()
            groups.addView(trigger, rowParams())
            trigger.setOnClickListener {
                val picked = selected().toMutableSet()
                val content = vertical().apply { setPadding(dp(16), dp(8), dp(16), dp(8)) }
                val search = EditText(context).apply { hint = "搜索" + name; setSingleLine(true) }
                val choices = android.widget.ListView(context).apply {
                    choiceMode = if (single) android.widget.ListView.CHOICE_MODE_SINGLE else android.widget.ListView.CHOICE_MODE_MULTIPLE
                    dividerHeight = 0
                }
                var visible = options.entries.toList()
                fun populate(query: String) {
                    visible = options.entries.filter { it.value.contains(query.trim(), ignoreCase = true) }
                    choices.adapter = android.widget.ArrayAdapter(context,
                        if (single) android.R.layout.simple_list_item_single_choice else android.R.layout.simple_list_item_multiple_choice,
                        visible.map { it.value })
                    choices.clearChoices()
                    visible.forEachIndexed { index, item -> choices.setItemChecked(index, item.key in picked) }
                }
                choices.setOnItemClickListener { _, _, position, _ ->
                    val id = visible.getOrNull(position)?.key ?: return@setOnItemClickListener
                    if (single) { picked.clear(); picked.add(id) }
                    else if (!picked.add(id)) picked.remove(id)
                }
                content.addView(search, LayoutParams(-1, -2))
                content.addView(choices, LayoutParams(-1, minOf(dp(290), (resources.displayMetrics.heightPixels * .42).toInt())))
                search.doAfterTextChanged { populate(it.toString()) }
                populate("")
                AlertDialog.Builder(context).setTitle("选择" + name).setView(content)
                    .setNegativeButton("取消", null)
                    .setPositiveButton("确定") { _, _ ->
                        if (CloudSync.load(context) == session) {
                            changed(picked.toSet()); refreshTrigger(); update()
                        }
                    }.show()
            }
        }
        val folders = data.rows("folders")
        selector("分类", mapOf("" to "全部分类") + folders.associate { it.id to it.getString("name") },
            true, { setOf(f.folder) }) { f.folder = it.firstOrNull().orEmpty() }
        selector("标签", data.rows("tags").associate { it.id to it.getString("name") },
            false, { f.tags.toSet() }) { f.tags.clear(); f.tags.addAll(it) }
        selector("阅读进度", mapOf("" to "全部", "已读" to "已读", "未读" to "未读"),
            true, { setOf(f.read) }) { f.read = it.firstOrNull().orEmpty() }
        selector("学习标记", marks, false, { f.flags.toSet() }) { f.flags.clear(); f.flags.addAll(it) }
        root.addView(ScrollView(context).apply { addView(groups) }, LayoutParams(-1, 0, 1f))
        update()
        root.addView(count)

        val line = actionRow()
        root.addView(line, LayoutParams(-1, -2).apply { gravity = Gravity.CENTER_HORIZONTAL })
        button("清除筛选", parent = line) { filters.remove(space); page = 0; listY = 0; dialog.dismiss(); showList() }
        button("学习记录", parent = line) {
            dialog.dismiss()
            val records = data.rows("items").filter { read(it.id) }.sortedByDescending { prefs.getLong("read:" + it.id, 0) }
            val builder = AlertDialog.Builder(context).setTitle("学习记录")
            if (records.isEmpty()) builder.setMessage("此工作集暂无学习记录")
            else builder.setItems(records.map { row ->
                val qs = row.getJSONObject("body").rows("customQuestions")
                val completed = qs.count { prefs.contains("custom:$space:${row.id}:${it.id}") }
                val status = marks.filterKeys { marked(it, row.id) }.values.toMutableList()
                if (qs.isNotEmpty()) status.add("已核对 $completed / ${qs.size} 题")
                (listOf(row.getString("title")) + status).joinToString(" · ")
            }.toTypedArray()) { _, i ->
                listY = scroll.scrollY
                scope = records
                study(records[i])
            }
            builder.show().track()
        }
        button("完成", true, parent = line) {
            if (filter != f) { filters[space] = f.copy(tags=f.tags.toMutableSet(), flags=f.flags.toMutableSet()); page=0; listY=0 }
            dialog.dismiss(); showList()
        }
        dialog.setOnDismissListener { if (!denied && current.isEmpty() && space.isNotEmpty()) showList() }
        dialog.setContentView(root)
        root.layoutParams.height = (resources.displayMetrics.heightPixels * .8).toInt()
        dialog.behavior.state = BottomSheetBehavior.STATE_EXPANDED
        dialog.track().show()
    }

    private fun study(row: JSONObject) {
        refresh.isEnabled = false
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
        metadata(row).takeIf { it.isNotBlank() }?.let { label(it) }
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
        val questions = body.rows("customQuestions")
        if (questions.isNotEmpty()) {
            label("关联题目（${questions.size}）", true)
            questions.forEachIndexed { i, q ->
                button("${i + 1}　" + q.optString("stem")) { practice(questions, i) }
            }
        }
        if (row.optInt("customQuestionCount") > questions.size) label("题目未完整下载，请联网更新离线副本")
        if (scope.size > 1) {
            fun move(delta: Int) {
                button(if (delta < 0) "‹ 上一条" else "下一条 ›", active = delta > 0,
                    parent = nav, enabled = pos + delta in scope.indices) { study(scope[pos + delta]) }
            }
            move(-1)
            button("目录  ${pos + 1}/${scope.size}", parent = nav, weight = 1.5f) {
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

    private data class Round(val order: List<Int>, val choices: List<Int>, var index: Int = 0)
    private val rounds = mutableMapOf<String, Round>()

    private fun pairs(rows: List<JSONObject>) {
        if (rows.isEmpty()) return label("暂无配对内容")
        val prompt = TextView(context).apply { textSize = 20f }
        column.addView(prompt, rowParams())
        val start = column.childCount
        val key = "$space:$current:$rows"
        fun round() {
            column.removeViews(start, column.childCount - start)
            val state = rounds.getOrPut(key) { Round(rows.indices.shuffled(), rows.indices.shuffled()) }
            if (state.index == rows.size) {
                prompt.text = "本轮完成"
                button("再练一轮") { rounds.remove(key); round() }
                return
            }
            val target = rows[state.order[state.index]]
            prompt.text = "本轮 ${state.index + 1} / ${rows.size}\n" + target.getString("left")
            state.choices.forEach { index ->
                val value = rows[index].getString("right")
                button(value) {
                    if (value != target.getString("right")) toast("再试一次")
                    else { state.index++; round() }
                }
            }
        }
        round()
    }

    private fun practice(list: List<JSONObject>, index: Int) {
        val q = list[index]
        val options = q.optJSONArray("options")
        val answer = q.optString("answer")
        if (q.optString("id").isBlank() || options == null || options.length() < 2 || answer.isBlank() ||
            q.optString("stem").isBlank() || answer.any { it - 'A' !in 0 until options.length() }) {
            toast("题目不完整，请联网更新离线副本")
            return
        }
        val key = "custom:$space:$current:" + q.id
        val multi = q.optString("type") == "multiple"
        val picks = prefs.getString(key, "").orEmpty().filter { it - 'A' in 0 until options.length() }.toList().toMutableSet()
        if (!multi && picks.size > 1) picks.clear()
        val content = vertical().apply { setPadding(dp(16), dp(12), dp(16), dp(16)) }
        fun paragraph(value: String) = TextView(context).apply {
            text = value
            textSize = 17f
            setTextColor(context.getColor(R.color.fb_text_title))
            content.addView(this, rowParams())
        }
        paragraph(q.getString("stem"))
        val choices = mutableListOf<android.widget.CheckBox>()
        repeat(options.length()) { i ->
            val letter = 'A' + i
            val choice = android.widget.CheckBox(context).apply {
                text = "$letter　${options.getString(i)}"
                minimumHeight = dp(48)
                isChecked = letter in picks
                setOnClickListener {
                    if (!multi) {
                        picks.clear()
                        choices.forEach { it.isChecked = it === this }
                    }
                    if (isChecked) picks.add(letter) else picks.remove(letter)
                }
            }
            choices.add(choice)
            content.addView(choice, rowParams())
        }
        val feedback = paragraph("").apply { visibility = GONE }
        val panel = ScrollView(context).apply { addView(content) }
        val type = when (q.optString("type")) { "judge" -> "判断"; "multiple" -> "多选"; else -> "单选" }
        val builder = AlertDialog.Builder(context).setTitle("第 ${index + 1} / ${list.size} 题 · $type")
            .setView(panel).setPositiveButton("核对答案", null).setNegativeButton("返回正文", null)
        if (index < list.lastIndex) builder.setNeutralButton("下一题") { _, _ -> practice(list, index + 1) }
        val dialog = builder.show().track()
        dialog.getButton(-1).setOnClickListener {
            if (picks.isEmpty()) return@setOnClickListener toast("请先选择")
            val value = picks.sorted().joinToString("")
            prefs.edit().putString(key, value).apply()
            choices.forEach { it.isEnabled = false }
            it.visibility = GONE
            val result = if (value == answer) "答对了" else "答错了"
            feedback.text = "$result · 答案 $answer\n" + q.optString("explanation")
            feedback.visibility = VISIBLE
            feedback.doOnLayout { panel.smoothScrollTo(0, feedback.top) }
        }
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

    fun back(fromTraining: Boolean = false): Boolean {
        if (denied) return false
        when {
            current.isNotEmpty() -> { savePosition(); showList() }
            space.isNotEmpty() -> {
                if (fromTraining) return false
                generation++
                loading = false
                space = ""
                home()
            }
            archived -> { archived = false; homeY = normalY; home() }
            else -> return false
        }
        return true
    }
}
