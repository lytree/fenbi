package com.lytree.qbank.ui.annotation

import com.lytree.qbank.ui.*
import com.lytree.qbank.ui.layout.applySystemBarIcons
import com.lytree.qbank.ui.widget.FbDialog

import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.text.InputFilter
import android.view.WindowManager
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.doAfterTextChanged
import com.lytree.qbank.R
import com.lytree.qbank.databinding.DialogNoteEditorBinding

private const val LIMIT = 1000

internal fun Activity.openNoteEditor(questionId: Long, saved: String, onSave: (String) -> Unit): Dialog {
    val prefs = getSharedPreferences("note_drafts", Context.MODE_PRIVATE)
    val key = questionId.toString()
    val initial = prefs.getString(key, saved) ?: saved
    val b = DialogNoteEditorBinding.inflate(layoutInflater)
    val lightBars = resources.getBoolean(R.bool.light_system_bars)
    val dialog = Dialog(this, if (lightBars) android.R.style.Theme_Material_Light_NoActionBar
        else android.R.style.Theme_Material_NoActionBar)
    dialog.setContentView(b.root)
    dialog.setCancelable(false)
    dialog.window?.let { window ->
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.applySystemBarIcons(lightBars)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
    }
    ViewCompat.setOnApplyWindowInsetsListener(b.root) { view, insets ->
        val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
            WindowInsetsCompat.Type.ime() or WindowInsetsCompat.Type.displayCutout())
        view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
        insets
    }

    fun count(text: CharSequence) = Character.codePointCount(text, 0, text.length)
    fun warn() = Toast.makeText(this, "笔记最多 1000 字，本次输入未写入", Toast.LENGTH_SHORT).show()
    b.noteBody.doAfterTextChanged { b.noteCount.text = "${count(it ?: "")}/${LIMIT}字" }
    b.noteBody.setText(initial)
    b.noteBody.setSelection(initial.length)
    // 已有超长笔记仍允许逐步删减，拒绝超限粘贴时保留原选区正文。
    b.noteBody.filters = arrayOf(InputFilter { source, start, end, dest, left, right ->
        val delta = Character.codePointCount(source, start, end) - Character.codePointCount(dest, left, right)
        if (delta > 0 && count(dest) + delta > LIMIT) {
            warn()
            dest.subSequence(left, right)
        } else null
    })
    fun leave() {
        val text = b.noteBody.text.toString()
        if (text == initial) {
            dialog.dismiss()
            return
        }
        FbDialog.confirm(this, "笔记尚未保存，是否保留草稿并离开？", onOk = {
            prefs.edit().putString(key, text).apply()
            dialog.dismiss()
        })
    }
    b.closeNote.setOnClickListener { leave() }
    b.saveNote.setOnClickListener {
        val text = b.noteBody.text.toString()
        if (count(text) > LIMIT) {
            warn()
            return@setOnClickListener
        }
        onSave(text.trim())
        prefs.edit().remove(key).apply()
        dialog.dismiss()
        Toast.makeText(this, R.string.note_saved, Toast.LENGTH_SHORT).show()
    }
    dialog.setOnKeyListener { _, code, event ->
        if (code != android.view.KeyEvent.KEYCODE_BACK) false else {
            if (event.action == android.view.KeyEvent.ACTION_UP) leave()
            true
        }
    }
    dialog.show()
    if (android.os.Build.VERSION.SDK_INT >= 33) {
        dialog.onBackInvokedDispatcher.registerOnBackInvokedCallback(
            android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT
        ) { leave() }
    }
    return dialog
}
