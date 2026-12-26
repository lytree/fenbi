package com.lytree.qbank.ui.record

import android.app.Activity
import android.content.Context
import android.content.Intent
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.PaperRef
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.widget.FbDialog
import com.lytree.qbank.ui.ReportActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 打开一条练习记录：已交卷进成绩报告，未交卷回到答题页接着做。
 *
 * 学习中心（今天的记录）和学习记录页（过往某天的记录）共用这一份跳转口径，
 * 免得一处改了 extra、另一处漏改。卷是否还在要查库，所以放在调用方的协程里做；
 * 页面销毁后协程取消，回来时不会再对已关闭的页面弹窗。
 */
object RecordLauncher {

    fun open(context: Context, db: QBankDb, record: ExamRecord, scope: CoroutineScope) {
        if (record.isDone) {
            context.startActivity(Intent(context, ReportActivity::class.java).apply {
                putExtra(ReportActivity.EXTRA_RECORD_ID, record.id)
            })
            return
        }
        if(record.scope=="private-paper") {
            if(record.isOngoing) context.startActivity(Intent(context,com.lytree.qbank.ui.paper.PrivatePaperPracticeActivity::class.java)
                .putExtra(com.lytree.qbank.ui.paper.PrivatePaperPracticeActivity.RECORD,record.id))
            else alertIfAlive(context,"该纸质答卷已经中断，不允许转换为普通计时答卷。")
            return
        }
        scope.launch {
            val exists = withContext(Dispatchers.IO) {
                db.sessionQuestions(record.id).isNotEmpty() ||
                    (PaperRef.isValid(record.paperId) && db.getPaperOrGroup(record.paperId) != null)
            }
            if (exists) {
                context.startActivity(Intent(context, ExamActivity::class.java).apply {
                    putExtra(ExamActivity.EXTRA_PAPER_ID, record.paperId)
                    // 卷名不带范围，范围另外带：答题页自己拼「卷名 · 资料分析」
                    putExtra(
                        ExamActivity.EXTRA_PAPER_NAME,
                        record.paperName.ifBlank { record.displayTitle }
                    )
                    putExtra(ExamActivity.EXTRA_SCOPE_KEY, record.scope)
                    if (record.preset.isNotBlank()) {
                        putExtra(ExamActivity.EXTRA_SESSION_PRESET, record.preset)
                    }
                    // 续做必须显式带会话键：同卷不同模板/两次重练不能只靠 paper+scope 猜。
                    if (record.isOngoing && record.clientSessionId.isNotBlank()) {
                        putExtra(ExamActivity.EXTRA_CLIENT_SESSION_ID, record.clientSessionId)
                    }
                })
            } else {
                alertIfAlive(context, "这份试卷已经删掉了，这条记录只看得到当时做了多少题。")
            }
        }
    }

    /** 页面已经关掉时不要弹出「试卷已删除」，否则 WindowManager 会抛 BadTokenException */
    private fun alertIfAlive(context: Context, message: String) {
        val activity = context as? Activity
        if (activity != null && (activity.isFinishing || activity.isDestroyed)) return
        FbDialog.alert(context, message)
    }
}
