package com.lytree.qbank.ui.exam

import com.lytree.qbank.ui.*

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.EditText
import androidx.core.widget.doAfterTextChanged
import com.lytree.qbank.engine.AuthoredStructuredItems
import com.lytree.qbank.engine.SevenGapProjection
import com.lytree.qbank.engine.SevenGapScratch
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseItem
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.engine.ResponsePayloads
import com.lytree.qbank.engine.StructuredAnswerEditor

/**
 * 配对/排序的纯触屏作答区。点按是主路径，不依赖拖拽。
 *
 * 每次成功变更立即通过 [onCommit] 输出 payload + 旧格式摘要；宿主负责草稿和判分。
 */
class StructuredAnswerView(
    context: Context,
    private val night: Boolean = (context.resources.configuration.uiMode and
        android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
        android.content.res.Configuration.UI_MODE_NIGHT_YES,
    private val fontScale: Float = 1f,
) : LinearLayout(context) {

    var onCommit: ((payload: Any, summary: String) -> Unit)? = null
    var onGapScratch: ((SevenGapScratch)->Unit)?=null

    private val density = resources.displayMetrics.density
    private val textColor = ContextCompat.getColor(context, if (night) R.color.fb_night_text_body else R.color.fb_text_body)
    private val metaColor = ContextCompat.getColor(context, if (night) R.color.fb_night_text_meta else R.color.fb_text_hint)
    private val dividerColor = ContextCompat.getColor(context, if (night) R.color.fb_night_question_divider else R.color.fb_question_divider)
    private val noteColor = ContextCompat.getColor(context, if (night) R.color.fb_night_note_bg else R.color.fb_note_bg)
    private val primary = ContextCompat.getColor(context, if (night) R.color.fb_night_primary else R.color.fb_primary)

    init {
        orientation = VERTICAL
        setPadding(dp(16), dp(4), dp(16), dp(8))
        clipToPadding = false
        layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)
    }

    fun bind(
        q: Question,
        state: AnswerState?,
        legacySummary: String,
        readOnly: Boolean,
        gapScratch:SevenGapScratch?=null
    ) {
        removeAllViews()
        val projection=SevenGapProjection.from(q);if(!readOnly&&projection!=null){bindSevenGaps(projection,state,legacySummary,gapScratch);return}
        val spec = ResponseSpec.fromJson(q.responseJson)
        when (q.type) {
            QuestionType.MATCH -> bindMatch(q, spec, state, legacySummary, readOnly)
            QuestionType.ORDER -> bindOrder(q, spec, state, legacySummary, readOnly)
            else -> Unit
        }
    }

    private fun bindMatch(
        q: Question,
        spec: ResponseSpec?,
        state: AnswerState?,
        legacy: String,
        readOnly: Boolean
    ) {
        val lefts=AuthoredStructuredItems.read(q.responseJson,"lefts","match",true)
        val rights=AuthoredStructuredItems.read(q.responseJson,"rights","match")
        if(lefts.isEmpty()||rights.size<lefts.size){val original=state?.summary?.takeIf{it.isNotBlank()}?:legacy;addView(label(if(readOnly)"本次配对结果" else "每行填写左项=右项",13f,metaColor));if(readOnly)addView(label(original.ifBlank{"未作答"},16f,textColor))else addView(EditText(context).apply{setTextColor(textColor);textSize=16f*fontScale;minLines=3;inputType=android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE;contentDescription="配对文字作答";setText(original);doAfterTextChanged{val text=it?.toString().orEmpty();onCommit?.invoke(text,text)}});return}
        val initial = ResponsePayloads.match(state)
            ?: ResponsePayloads.matchFromSummary(legacy)
        val editor = StructuredAnswerEditor(StructuredAnswerEditor.Type.MATCH, initial)
        var selectedLeft: String? = null

        val hint = label(if (readOnly) "本次配对结果" else "先点左侧一项，再点右侧答案；再点同一配对可取消。", 13f, metaColor)
        addView(hint)
        val leftRows = LinkedHashMap<String, TextView>()
        val rightButtons = LinkedHashMap<String, TextView>()

        fun emit() {
            val pairs = editor.pairs()
            onCommit?.invoke(pairs, pairs.entries.sortedBy { it.key }.joinToString(";") { "${it.key}=${it.value}" })
        }

        fun refresh() {
            leftRows.forEach { (id, view) ->
                val rightId = editor.pairs()[id]
                view.text = rightId?.let { rid ->
                    val rightText = rights.firstOrNull { it.id == rid }?.text ?: rid
                    if (readOnly) "已配：$rightText" else "已配：$rightText（点此取消）"
                } ?: if (readOnly) "未配对" else "点此选择，再点右侧答案"
                view.isSelected = id == selectedLeft
                view.contentDescription = "${view.tag ?: id} 的配对选择，${view.text}"
                styleChoice(view, selected = id == selectedLeft, matched = rightId != null)
            }
            rightButtons.forEach { (id, view) ->
                val used = editor.pairs().containsValue(id)
                val byLeft = editor.pairs().entries.firstOrNull { it.value == id }?.key
                view.text = rights.firstOrNull { it.id == id }?.text ?: id
                view.alpha = if (used && byLeft != selectedLeft) 0.55f else 1f
                view.contentDescription = if (used) { if (readOnly) "已使用：${view.text}" else "已使用：${view.text}，仍可改配" } else view.text
            }
        }

        lefts.forEach { left ->
            val row = LinearLayout(context).apply {
                orientation = VERTICAL
                setPadding(0, dp(5), 0, dp(5))
            }
            row.addView(label(left.text, 16f, textColor))
            val mapping = touchText("", 14f, primary).apply {
                tag = left.text
                minHeight = dp(48)
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(12), 0, dp(12), 0)
            }
            if (readOnly) {
                mapping.isClickable = false
            } else mapping.setOnClickListener {
                val current = editor.pairs()[left.id]
                if (current != null) {
                    editor.removePair(left.id)
                    emit()
                    refresh()
                } else {
                    selectedLeft = if (selectedLeft == left.id) null else left.id
                    refresh()
                }
            }
            leftRows[left.id] = mapping
            mapping.contentDescription = "${left.text} 的配对选择，${mapping.text}"
            row.addView(mapping)
            addView(row)
        }

        addView(label("右侧答案${if (rights.size > lefts.size) "（含干扰项）" else ""}", 13f, metaColor).apply {
            setPadding(0, dp(8), 0, dp(4))
        })
        val rightBox = LinearLayout(context).apply { orientation = VERTICAL }
        rights.forEach { right ->
            val button = touchText(right.text, 15f, textColor).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(12), 0, dp(12), 0)
                minHeight = dp(48)
            }
            if (readOnly) {
                button.isClickable = false
            } else button.setOnClickListener {
                val leftId = selectedLeft ?: return@setOnClickListener
                if (editor.assign(leftId, right.id)) {
                    selectedLeft = null
                    emit()
                }
                refresh()
            }
            rightButtons[right.id] = button
            rightBox.addView(button, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(6)
            })
        }
        addView(rightBox)

        if (!readOnly) {
            addActions(
                onUndo = { if (editor.undo()) { emit(); refresh() } },
                onClear = {
                    if (editor.clear()) {
                        selectedLeft = null
                        emit()
                        refresh()
                    }
                }
            )
        }
        refresh()
    }

    private fun bindSevenGaps(p:SevenGapProjection,state:AnswerState?,legacy:String,initial:SevenGapScratch?){
        val model=StructuredAnswerEditor(StructuredAnswerEditor.Type.MATCH,ResponsePayloads.match(state)?:ResponsePayloads.matchFromSummary(legacy))
        var scratch=(initial?:SevenGapScratch.empty(p)).verified(p)
        fun emit(){val pairs=model.pairs();onCommit?.invoke(pairs,pairs.entries.sortedBy{it.key}.joinToString(";"){it.key+"="+it.value})}
        fun refresh(){
            removeAllViews()
            val gap=scratch.gap;val selected=model.pairs()[gap];val excluded=scratch.excluded[gap].orEmpty()
            fun name(id:String)=p.lefts.indexOfFirst{it.id==id}.let{if(it<0)id else "第 "+(it+1)+" 空"}
            addView(label("阅读与空位 · "+model.pairs().size+"/5",14f,textColor))
            val modes=LinearLayout(context).apply{orientation=HORIZONTAL}
            modes.addView(action("当前段",true){scratch=scratch.copy(full=false);onGapScratch?.invoke(scratch);refresh()}.apply{isSelected=!scratch.full})
            modes.addView(action("全文",true){scratch=scratch.copy(full=true);onGapScratch?.invoke(scratch);refresh()}.apply{isSelected=scratch.full})
            addView(modes)
            val material=if(scratch.full)p.paragraphs.joinToString("\n") else p.paragraphs[p.byGap.getValue(gap)]
            addView(label(material,15f,textColor).apply{contentDescription="阅读材料";setPadding(dp(6),dp(8),dp(6),dp(8))})
            val nav=LinearLayout(context).apply{orientation=HORIZONTAL}
            p.lefts.forEachIndexed{i,l->nav.addView(action((i+1).toString()+(if(model.pairs().containsKey(l.id))" ✓" else ""),true){scratch=scratch.copy(gap=l.id);onGapScratch?.invoke(scratch);refresh()}.apply{minWidth=dp(40);layoutParams=LayoutParams(0,LayoutParams.WRAP_CONTENT,1f);contentDescription="选择第 "+(i+1)+" 空";isSelected=l.id==gap})}
            addView(nav);addView(label(name(gap)+" · "+(selected?:"未作答"),14f,textColor))
            p.rights.forEachIndexed{i,right->
                val used=model.pairs().entries.firstOrNull{it.value==right.id}?.key
                val owned=used==gap;val marked=right.id in excluded
                val row=LinearLayout(context).apply{orientation=VERTICAL;setPadding(dp(6),dp(6),dp(6),dp(6))}
                row.addView(label(('A'+i).toString()+"  "+right.text,15f,if(marked)metaColor else textColor).apply{if(marked)paintFlags=paintFlags or android.graphics.Paint.STRIKE_THRU_TEXT_FLAG})
                if(used!=null)row.addView(label(if(owned)"本空已选" else "已用于 "+name(used),13f,metaColor))
                else if(marked)row.addView(label("本空已排除",13f,metaColor))
                val actions=LinearLayout(context).apply{orientation=HORIZONTAL;gravity=Gravity.END}
                if(used!=null)actions.addView(action("解除",true){if(model.removePair(used)){emit();refresh()}}.apply{contentDescription="解除 "+name(used)+" 的 "+right.id})
                else actions.addView(action("选择",!marked){if(model.assign(gap,right.id)){emit();refresh()}}.apply{contentDescription="选择 "+right.id})
                actions.addView(action(if(marked)"恢复" else "排除",!owned){val next=excluded.toMutableSet();if(marked)next.remove(right.id) else next.add(right.id);scratch=scratch.copy(excluded=scratch.excluded+(gap to next));onGapScratch?.invoke(scratch);refresh()}.apply{contentDescription=(if(marked)"恢复 " else "排除 ")+right.id})
                row.addView(actions);addView(row)
            }
        }
        refresh()
    }

    private fun bindOrder(
        q: Question,
        spec: ResponseSpec?,
        state: AnswerState?,
        legacy: String,
        readOnly: Boolean
    ) {
        val fragments=AuthoredStructuredItems.read(q.responseJson,"fragments","order",checkCount=true)
        val original=(state?.summary?.takeIf{it.isNotBlank()}?:legacy).ifBlank{ResponsePayloads.order(state)?.joinToString(",").orEmpty()}
        val initial=ResponsePayloads.order(state)?:ResponsePayloads.orderFromSummary(original)
        // Missing/invalid authored bank or unknown old IDs: preserve raw text, do not offer guessed choices.
        if(fragments.isEmpty()||initial.distinct().size!=initial.size||initial.any{id->fragments.none{it.id==id}}||(original.isNotBlank()&&initial.isEmpty())){
            addView(label(if(readOnly)"本次排序结果" else "按顺序填写片段编号（以逗号分隔）",13f,metaColor))
            if(readOnly)addView(label(original.ifBlank{"未作答"},16f,textColor))
            else addView(EditText(context).apply{
                setTextColor(textColor);textSize=16f*fontScale;minLines=3;gravity=Gravity.TOP or Gravity.START
                inputType=android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE
                contentDescription="排序文字作答";hint="片段编号";setText(original)
                doAfterTextChanged{val text=it?.toString().orEmpty();onCommit?.invoke(text,text)}
            })
            return
        }
        val editor = StructuredAnswerEditor(StructuredAnswerEditor.Type.ORDER, initialOrder = initial)
        val selected = initial.toMutableSet()

        addView(label(if (readOnly) "本次排序结果" else "点待选片段加入序列；已选项可用上移/下移调整，无需拖拽。", 13f, metaColor))
        val selectedBox = LinearLayout(context).apply { orientation = VERTICAL }
        val availableBox = LinearLayout(context).apply { orientation = VERTICAL }

        fun emit() {
            val ids = editor.order()
            onCommit?.invoke(ids, ids.joinToString(","))
        }

        fun refresh() {
            selectedBox.removeAllViews()
            val ordered = editor.order()
            if (ordered.isEmpty()) {
                selectedBox.addView(label("尚未加入片段", 14f, metaColor).apply {
                    setPadding(dp(12), dp(16), dp(12), dp(16))
                })
            }
            ordered.forEachIndexed { index, id ->
                val item = fragments.firstOrNull { it.id == id }
                val container = LinearLayout(context).apply {
                    orientation = VERTICAL
                    setPadding(dp(8), dp(6), dp(8), dp(2))
                }
                val row = LinearLayout(context).apply {
                    orientation = HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                }
                row.addView(label("${index + 1}", 14f, primary).apply {
                    minWidth = dp(30)
                    gravity = Gravity.CENTER
                })
                row.addView(label(item?.text ?: id, 15f, textColor), LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
                container.addView(row)
                if (!readOnly) {
                    val labelText = item?.text ?: id
                    val actions = LinearLayout(context).apply {
                        orientation = HORIZONTAL
                        gravity = Gravity.END
                    }
                    actions.addView(action("上移", index > 0) {
                        if (editor.move(index, -1)) { emit(); refresh() }
                    }.apply { contentDescription = "上移第 ${index + 1} 项 $labelText" })
                    actions.addView(action("下移", index < ordered.lastIndex) {
                        if (editor.move(index, 1)) { emit(); refresh() }
                    }.apply { contentDescription = "下移第 ${index + 1} 项 $labelText" })
                    actions.addView(action("移除", true) {
                        if (editor.removeFragment(id)) { selected.remove(id); emit(); refresh() }
                    }.apply { contentDescription = "移除第 ${index + 1} 项 $labelText" })
                    container.addView(actions)
                }
                selectedBox.addView(container)
            }

            availableBox.removeAllViews()
            fragments.filter { it.id !in selected }.forEach { item ->
                val button = touchText("＋ ${item.text}", 15f, textColor).apply {
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(dp(12), 0, dp(12), 0)
                    minHeight = dp(48)
                }
                button.isEnabled = !readOnly
                if (!readOnly) button.setOnClickListener {
                    if (editor.appendFragment(item.id)) {
                        selected.add(item.id)
                        emit()
                        refresh()
                    }
                }
                availableBox.addView(button, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
                    topMargin = dp(6)
                })
            }
        }

        val selectedTitle = label("已选序列", 14f, textColor)
        addView(selectedTitle)
        addView(selectedBox)
        val availableTitle = label("待选片段", 14f, textColor)
        if (!readOnly) {
            addView(availableTitle)
            addView(availableBox)
            addActions(
                onUndo = { if (editor.undo()) { selected.clear(); selected.addAll(editor.order()); emit(); refresh() } },
                onClear = {
                    if (editor.clear()) {
                        selected.clear()
                        emit()
                        refresh()
                    }
                }
            )
        }
        refresh()
    }

    private fun addSectionLabel(text: String) {
        addView(label(text, 14f, textColor))
    }

    private fun addActions(onUndo: () -> Unit, onClear: () -> Unit) {
        val row = LinearLayout(context).apply {
            orientation = HORIZONTAL
            gravity = Gravity.END
            setPadding(0, dp(8), 0, dp(4))
        }
        row.addView(action("撤销", true, onUndo))
        row.addView(action("全部清除", true, onClear))
        addView(row)
    }

    private fun action(text: String, enabled: Boolean, onClick: () -> Unit): TextView =
        touchText(text, 14f, if (enabled) primary else metaColor).apply {
            minWidth = dp(64)
            minHeight = dp(48)
            layoutParams = LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
                marginStart = dp(6)
            }
            gravity = Gravity.CENTER
            isEnabled = enabled
            isClickable = enabled
            alpha = if (enabled) 1f else 0.45f
            if (enabled) setOnClickListener { onClick() }
        }

    private fun touchText(text: String, size: Float, color: Int): TextView = TextView(context).apply {
        this.text = text
        textSize = size * fontScale
        setTextColor(color)
        background = GradientDrawable().apply {
            cornerRadius = dp(8).toFloat()
            setColor(noteColor)
            setStroke(dp(1), dividerColor)
        }
    }

    private fun styleChoice(view: TextView, selected: Boolean, matched: Boolean) {
        (view.background as? GradientDrawable)?.setStroke(
            dp(if (selected) 2 else 1),
            when {
                selected -> primary
                // 已匹配不是正确判断，使用主题主色而非成功色。
                matched -> primary
                else -> dividerColor
            }
        )
    }

    private fun label(text: String, size: Float, color: Int): TextView = TextView(context).apply {
        this.text = text
        textSize = size * fontScale
        setTextColor(color)
        setLineSpacing(0f, 1.25f)
    }

    private fun dp(value: Int): Int = (value * density).toInt()
}
