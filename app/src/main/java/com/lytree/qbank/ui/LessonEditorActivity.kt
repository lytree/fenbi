package com.lytree.qbank.ui

import android.app.AlertDialog
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.CheckBox
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.R
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.LessonScript
import com.lytree.qbank.data.model.LessonStep
import com.lytree.qbank.data.model.LessonStepType
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.ActivityLessonEditorBinding
import com.lytree.qbank.engine.LessonScripts
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

/** 结构化讲稿编辑；只有点“保存脚本”才覆盖共享脚本。 */
class LessonEditorActivity : ComponentActivity() {
    private lateinit var b: ActivityLessonEditorBinding
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var question: Question? = null
    private var questionId = 0L
    private var contentVersion = ""
    private val steps = mutableListOf<LessonStep>()
    private var dirty = false
    private var saving = false
    private lateinit var adapter: StepAdapter

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivityLessonEditorBinding.inflate(layoutInflater)
        setContentView(b.root)
        questionId = intent.getLongExtra(EXTRA_QUESTION_ID, 0L)
        if (questionId <= 0) { finish(); return }
        b.titleBar.setTitle("编辑讲解脚本")
        b.titleBar.onBack = { confirmExit() }
        b.titleBar.addTextAction("JSON") { showJsonOptions() }
        adapter = StepAdapter()
        b.stepList.layoutManager = LinearLayoutManager(this)
        b.stepList.adapter = adapter
        b.btnAddStep.setOnClickListener {
            if (steps.size >= LessonScripts.MAX_STEPS) {
                Toast.makeText(this, "最多 ${LessonScripts.MAX_STEPS} 步", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            steps += LessonStep(newStepId(), LessonStepType.FREE, "新讲解页")
            dirty = true
            adapter.notifyItemInserted(steps.lastIndex)
            b.stepList.scrollToPosition(steps.lastIndex)
        }
        b.btnRestoreDefault.setOnClickListener { confirmRestoreDefault() }
        b.btnSaveScript.setOnClickListener { save() }
        onBackPressedDispatcher.addCallback(this) { confirmExit() }
        val draft = savedInstanceState?.getString(STATE_DRAFT)
        if (draft != null) {
            runCatching {
                val restored = LessonScript.parse(draft)
                steps.clear()
                steps.addAll(restored.steps)
                dirty = savedInstanceState.getBoolean(STATE_DIRTY, true)
                contentVersion = restored.contentVersion
            }
        }
        load()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (dirty && steps.isNotEmpty()) {
            outState.putString(
                STATE_DRAFT,
                LessonScript(
                    questionId = questionId,
                    contentVersion = contentVersion,
                    steps = steps.toList()
                ).toJsonString()
            )
            outState.putBoolean(STATE_DIRTY, true)
        }
    }

    private val exportLesson = registerForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.CreateDocument("application/json")
    ) { uri ->
        if (uri != null) exportJson(uri)
    }
    private val importLesson = registerForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) importJson(uri)
    }

    private fun showJsonOptions() {
        AlertDialog.Builder(this)
            .setTitle("讲解脚本 JSON")
            .setItems(arrayOf("导出当前脚本", "从 JSON 导入")) { _, which ->
                if (which == 0) exportLesson.launch("lesson-$questionId.json")
                else confirmImportJson()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun currentScriptForJson(): LessonScript? {
        val q = question ?: return null
        return LessonScript(
            questionId = q.id,
            contentVersion = LessonScripts.contentFingerprint(q),
            steps = steps.toList(),
            updatedAt = System.currentTimeMillis()
        )
    }

    private fun exportJson(uri: android.net.Uri) {
        val script = currentScriptForJson() ?: return
        val errors = LessonScripts.validate(script, question)
        if (errors.isNotEmpty()) {
            Toast.makeText(this, "请先修正 ${errors.size} 处脚本错误再导出", Toast.LENGTH_LONG).show()
            return
        }
        scope.launch {
            val ok = withContext(Dispatchers.IO) {
                runCatching {
                    contentResolver.openOutputStream(uri, "wt")?.use { out ->
                        out.write(script.toJsonString().toByteArray(Charsets.UTF_8))
                    } ?: error("无法写入文件")
                }.isSuccess
            }
            Toast.makeText(this@LessonEditorActivity, if (ok) "已导出讲解 JSON" else "导出失败", Toast.LENGTH_SHORT).show()
        }
    }

    private fun confirmImportJson() {
        AlertDialog.Builder(this)
            .setTitle("导入并替换当前编辑内容？")
            .setMessage("通过校验后会替换编辑器里的步骤；只有再点“保存脚本”才写入题库。个人书签、进度和笔迹不受影响。")
            .setPositiveButton("选择 JSON") { _, _ -> importLesson.launch(arrayOf("application/json", "text/plain", "*/*")) }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun importJson(uri: android.net.Uri) {
        val q = question ?: return
        scope.launch {
            val raw = withContext(Dispatchers.IO) {
                runCatching {
                    contentResolver.openInputStream(uri)?.use { it.readBytes().toString(Charsets.UTF_8) }
                }.getOrNull()
            }
            if (raw.isNullOrBlank()) {
                Toast.makeText(this@LessonEditorActivity, "无法读取 JSON 文件", Toast.LENGTH_LONG).show()
                return@launch
            }
            val errors = LessonScripts.validate(raw, q)
            if (errors.isNotEmpty()) {
                AlertDialog.Builder(this@LessonEditorActivity)
                    .setTitle("导入被拒绝")
                    .setMessage(errors.take(12).joinToString("\n"))
                    .setPositiveButton("知道了", null)
                    .show()
                return@launch
            }
            val imported = LessonScript.parse(raw)
            steps.clear()
            steps.addAll(imported.steps)
            contentVersion = LessonScripts.contentFingerprint(q)
            dirty = true
            adapter.notifyDataSetChanged()
            Toast.makeText(this@LessonEditorActivity, "已导入，检查后请点保存脚本", Toast.LENGTH_LONG).show()
        }
    }

    private fun load() {
        scope.launch {
            val result = withContext(Dispatchers.IO) {
                val db = QBankDb.get(this@LessonEditorActivity)
                val q = db.getQuestion(questionId) ?: return@withContext null
                q to (db.getLessonScript(questionId) ?: LessonScripts.defaultOutline(q))
            }
            if (result == null) {
                Toast.makeText(this@LessonEditorActivity, "题目不存在", Toast.LENGTH_SHORT).show()
                finish(); return@launch
            }
            val (q, saved) = result
            question = q
            if (dirty) {
                // 旋转前的草稿（或加载期间用户已做的修改）不能被数据库旧脚本覆盖。
                adapter.notifyDataSetChanged()
            } else {
                contentVersion = saved.contentVersion
                steps.clear()
                steps.addAll(saved.steps)
                adapter.notifyDataSetChanged()
                dirty = false
            }
        }
    }

    private fun save() {
        val q = question ?: return
        val script = LessonScript(
            questionId = q.id,
            contentVersion = LessonScripts.contentFingerprint(q),
            steps = steps.toList(),
            updatedAt = System.currentTimeMillis()
        )
        val errors = LessonScripts.validate(script, q)
        if (errors.isNotEmpty()) {
            AlertDialog.Builder(this)
                .setTitle("脚本还不能保存")
                .setMessage(errors.take(12).joinToString("\n") + if (errors.size > 12) "\n…" else "")
                .setPositiveButton("返回修改", null)
                .show()
            return
        }
        if (saving) return
        saving = true
        b.btnSaveScript.isEnabled = false
        scope.launch {
            withContext(Dispatchers.IO) { QBankDb.get(this@LessonEditorActivity).upsertLessonScript(script) }
            saving = false
            b.btnSaveScript.isEnabled = true
            dirty = false
            Toast.makeText(this@LessonEditorActivity, "讲稿已保存", Toast.LENGTH_SHORT).show()
            setResult(RESULT_OK)
            finish()
        }
    }

    private fun confirmRestoreDefault() {
        AlertDialog.Builder(this)
            .setTitle("恢复默认步骤？")
            .setMessage("当前未保存的步骤编排和人工讲稿将被替换；个人播放进度、书签和笔迹不会删除。保存后才会正式覆盖旧脚本。")
            .setPositiveButton("恢复默认") { _, _ ->
                val q = question ?: return@setPositiveButton
                steps.clear()
                steps.addAll(LessonScripts.defaultOutline(q).steps)
                contentVersion = LessonScripts.contentFingerprint(q)
                dirty = true
                adapter.notifyDataSetChanged()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun confirmDelete(position: Int) {
        if (position !in steps.indices) return
        val step = steps[position]
        AlertDialog.Builder(this)
            .setTitle("删除这一步？")
            .setMessage("「${step.title.ifBlank { step.type.name }}」将从脚本中移除；该步已有书签和笔迹会保留在个人数据中，不会自动删除。")
            .setPositiveButton("删除") { _, _ ->
                steps.removeAt(position)
                dirty = true
                adapter.notifyItemRemoved(position)
                adapter.notifyItemRangeChanged(position, steps.size - position)
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun move(position: Int, delta: Int) {
        val target = position + delta
        if (position !in steps.indices || target !in steps.indices) return
        val item = steps.removeAt(position)
        steps.add(target, item)
        dirty = true
        adapter.notifyItemMoved(position, target)
        adapter.notifyItemRangeChanged(minOf(position, target), 2)
    }

    private fun duplicate(position: Int) {
        if (position !in steps.indices) return
        if (steps.size >= LessonScripts.MAX_STEPS) {
            Toast.makeText(this, "最多 ${LessonScripts.MAX_STEPS} 步", Toast.LENGTH_SHORT).show()
            return
        }
        val source = steps[position]
        val copy = source.copy(stepId = newStepId(), title = source.title + " 副本")
        steps.add(position + 1, copy)
        dirty = true
        adapter.notifyItemInserted(position + 1)
        adapter.notifyItemRangeChanged(position, steps.size - position)
    }

    private fun newStepId(): String = "step_" + UUID.randomUUID().toString().replace("-", "")

    private fun confirmExit() {
        if (!dirty) { finish(); return }
        AlertDialog.Builder(this)
            .setTitle("放弃未保存的修改？")
            .setMessage("退出后，本次编辑的步骤和讲稿不会保存。")
            .setPositiveButton("放弃修改") { _, _ -> finish() }
            .setNegativeButton("继续编辑", null)
            .show()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private inner class StepAdapter : RecyclerView.Adapter<StepHolder>() {
        private val types = LessonStepType.entries
        private val labels = listOf("题目", "材料/条件", "选项", "答案", "解析", "重点", "自由页")

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): StepHolder {
            val view = LayoutInflater.from(parent.context).inflate(R.layout.item_lesson_step, parent, false)
            return StepHolder(view)
        }

        override fun getItemCount(): Int = steps.size

        override fun onBindViewHolder(holder: StepHolder, position: Int) {
            holder.bind(steps[position], position)
        }
    }

    private inner class StepHolder(view: View) : RecyclerView.ViewHolder(view) {
        val index: TextView = view.findViewById(R.id.tvStepIndex)
        val title: EditText = view.findViewById(R.id.editTitle)
        val text: EditText = view.findViewById(R.id.editText)
        val script: EditText = view.findViewById(R.id.editScript)
        val optionKey: EditText = view.findViewById(R.id.editOptionKey)
        val typeSpinner: android.widget.Spinner = view.findViewById(R.id.spinnerType)
        val answer: CheckBox = view.findViewById(R.id.checkAnswer)
        val material: CheckBox = view.findViewById(R.id.checkMaterial)
        val key: CheckBox = view.findViewById(R.id.checkKey)
        val hidden: CheckBox = view.findViewById(R.id.checkHidden)
        val up: View = view.findViewById(R.id.btnUp)
        val down: View = view.findViewById(R.id.btnDown)
        val duplicate: View = view.findViewById(R.id.btnDuplicate)
        val delete: View = view.findViewById(R.id.btnDelete)
        private var binding = false
        private val watchers = mutableListOf<TextWatcher>()

        init {
            typeSpinner.adapter = ArrayAdapter(
                this@LessonEditorActivity, android.R.layout.simple_spinner_item,
                listOf("题目", "材料/条件", "选项", "答案", "解析", "重点", "自由页")
            ).also { it.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item) }
        }

        fun bind(step: LessonStep, position: Int) {
            binding = true
            index.text = "${position + 1}"
            title.setText(step.title)
            text.setText(step.text)
            script.setText(step.script)
            optionKey.setText(step.optionKey)
            typeSpinner.setSelection(LessonStepType.entries.indexOf(step.type))
            answer.isChecked = step.showAnswer
            material.isChecked = step.showMaterial
            key.isChecked = step.isKeyPoint
            hidden.isChecked = step.hidden
            up.isEnabled = position > 0
            down.isEnabled = position < steps.lastIndex
            up.alpha = if (up.isEnabled) 1f else 0.4f
            down.alpha = if (down.isEnabled) 1f else 0.4f
            up.contentDescription = "上移第 ${position + 1} 步"
            down.contentDescription = "下移第 ${position + 1} 步"
            duplicate.contentDescription = "复制第 ${position + 1} 步"
            delete.contentDescription = "删除第 ${position + 1} 步"
            watchers.forEach { it.let { w -> title.removeTextChangedListener(w); text.removeTextChangedListener(w); script.removeTextChangedListener(w); optionKey.removeTextChangedListener(w) } }
            watchers.clear()
            listOf(title, text, script, optionKey).forEach { edit ->
                val watcher = object : TextWatcher {
                    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                    override fun afterTextChanged(s: Editable?) {
                        if (!binding) update(step)
                    }
                }
                watchers += watcher
                edit.addTextChangedListener(watcher)
            }
            typeSpinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
                override fun onItemSelected(parent: AdapterView<*>?, view: View?, pos: Int, id: Long) {
                    if (!binding) update(step)
                }
                override fun onNothingSelected(parent: AdapterView<*>?) = Unit
            }
            listOf(answer, material, key, hidden).forEach { check ->
                check.setOnCheckedChangeListener { _, _ -> if (!binding) update(step) }
            }
            up.setOnClickListener { move(bindingAdapterPosition, -1) }
            down.setOnClickListener { move(bindingAdapterPosition, 1) }
            duplicate.setOnClickListener { duplicate(bindingAdapterPosition) }
            delete.setOnClickListener { confirmDelete(bindingAdapterPosition) }
            binding = false
        }

        private fun update(step: LessonStep) {
            val position = bindingAdapterPosition
            if (position !in steps.indices || steps[position].stepId != step.stepId) return
            steps[position] = steps[position].copy(
                title = title.text?.toString().orEmpty(),
                text = text.text?.toString().orEmpty(),
                script = script.text?.toString().orEmpty(),
                optionKey = optionKey.text?.toString().orEmpty().trim(),
                type = LessonStepType.entries[typeSpinner.selectedItemPosition],
                showAnswer = answer.isChecked,
                showMaterial = material.isChecked,
                isKeyPoint = key.isChecked,
                hidden = hidden.isChecked
            )
            dirty = true
        }
    }

    companion object {
        private const val STATE_DRAFT = "lesson_editor_draft"
        private const val STATE_DIRTY = "lesson_editor_dirty"
        const val EXTRA_QUESTION_ID = "lesson_editor_question_id"
        fun intent(context: Context, questionId: Long): Intent =
            Intent(context, LessonEditorActivity::class.java).putExtra(EXTRA_QUESTION_ID, questionId)
    }
}
