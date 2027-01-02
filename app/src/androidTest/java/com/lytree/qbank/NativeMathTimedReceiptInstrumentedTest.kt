package com.lytree.qbank

import android.content.Intent
import android.graphics.Bitmap
import androidx.core.content.FileProvider
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.MathTimedClient
import com.lytree.qbank.data.ai.PrivatePageOutbox
import com.lytree.qbank.ui.math.MathTimedActivity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Uses only bankqa and an explicit isolated loopback center. No formal data access. */
@RunWith(AndroidJUnit4::class)
class NativeMathTimedReceiptInstrumentedTest {
    private val ins = InstrumentationRegistry.getInstrumentation()
    private val ctx = ins.targetContext
    private val args = InstrumentationRegistry.getArguments()
    private fun click(a: MathTimedActivity, id: Int, index: Int? = null) {
        UiTestSync.await("native math control $id") { UiTestSync.main {
            val parent = a.findViewById<View>(id)
            val v = if(index == null) parent else (parent as LinearLayout).getChildAt(index)
            v != null && v.isEnabled && v.isShown
        } }
        UiTestSync.main { val parent = a.findViewById<View>(id); val v = if(index == null) parent else (parent as LinearLayout).getChildAt(index)
            v.requestRectangleOnScreen(android.graphics.Rect(0,0,v.width,v.height),true); assertTrue(v.performClick()) }
    }
    private fun text(a: MathTimedActivity, value: String) = UiTestSync.main {
        a.findViewById<EditText>(R.id.answer).also { it.setText(value); it.setSelection(it.text.length) }
    }
    @Test fun nativeTextFormulaOriginalAndFrozenNumeric() {
        assumeTrue(ctx.packageName.endsWith(".bankqa") && args.getString("mathQa") == "true")
        val base = args.getString("base")!!
        val uri = java.net.URI(base)
        require(uri.scheme == "http" && uri.host == "127.0.0.1" && uri.port in 10000..65535 && uri.port != 8787 && uri.path.isNullOrEmpty())
        val session = CloudSync.Session(base, args.getString("identifier")!!, args.getString("token")!!, Long.MAX_VALUE, args.getString("accountId")!!)
        val paper = args.getString("mathPaper") ?: "subject-qa-math"; require(paper == "subject-qa-math")
        val existing = args.getString("mathRecord")
        val prior = CloudSync.load(ctx)
        CloudSync.save(ctx, session)
        val api = MathTimedClient(ctx, session)
        val tmp = File(File(ctx.cacheDir,"math-camera-private").apply { mkdirs() },"math-receipt-test-original.png")
        try {
            assertTrue(runBlocking { api.capability() })
            val before = runBlocking { api.catalog() }.attempts.map { it.gid }.toSet()
            ins.startActivitySync(Intent(ctx, MathTimedActivity::class.java).putExtra(MathTimedActivity.PAPER, paper).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            val a = UiTestSync.awaitActivity(MathTimedActivity::class.java, "native math workspace")
            if(existing==null) click(a, R.id.catalog, 0) else {
                val c=runBlocking { api.catalog() }
                val index=c.papers.count { it.gid==paper } + c.attempts.filter { it.paper==paper }.indexOfFirst { it.gid==existing }
                require(index>=1); click(a,R.id.catalog,index)
            }
            UiTestSync.await("published math strict attempt active") { UiTestSync.main { a.findViewById<View>(R.id.answer).isEnabled && a.findViewById<View>(R.id.attempt).isShown } }
            val record = existing ?: runBlocking { api.catalog() }.attempts.single { it.gid !in before && it.paper == paper }.gid
            val attempt = runBlocking { api.get(record) }
            val proof = attempt.questions.first { it.type == "subjective" }
            val numeric = attempt.questions.first { it.type == "fill" }
            click(a,R.id.nav,attempt.questions.indexOf(proof))
            text(a,"Synthetic derivation: ")
            click(a,R.id.formulas,0)
            val answer = UiTestSync.main { a.findViewById<EditText>(R.id.answer).text.toString() }
            assertTrue(answer.contains("$" + "x^2" + "$"))
            click(a,R.id.save)
            UiTestSync.await("formal formula receipt") { runBlocking { api.get(record) }.questions.single { it.gid==proof.gid }.text == answer }
            val outbox = PrivatePageOutbox(ctx)
            val accepted = mutableListOf<PrivatePageOutbox.Pending>()
            repeat(2) { n ->
                val bitmap = Bitmap.createBitmap(32,32,Bitmap.Config.ARGB_8888).apply { eraseColor(if(n==0) 0xff2b8b60.toInt() else 0xff3a6389.toInt()) }
                tmp.outputStream().use { assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG,100,it)) }; bitmap.recycle()
                val contentUri = FileProvider.getUriForFile(ctx,"${ctx.packageName}.fileprovider",tmp)
                assertEquals("content",contentUri.scheme); assertEquals("image/png",ctx.contentResolver.getType(contentUri))
                val manifest = runBlocking { api.manifest(record,proof.gid) }
                val order = manifest.missing.firstOrNull() ?: manifest.expected+1
                val pending = outbox.stage(api.owner,record,proof.gid,contentUri,order,maxOf(manifest.expected,order),manifest.revision)
                // Reopen the actual original panel to see the staged fixture before pressing native retry.
                UiTestSync.await("math UI idle") { UiTestSync.main { a.findViewById<View>(R.id.refresh).isEnabled } }
                click(a,R.id.nav,attempt.questions.indexOf(proof)); click(a,R.id.originals,0)
                val retryLabel = "核对 / 重试第 ${pending.order} 页"
                fun retryIndex(): Int = UiTestSync.main {
                    val panel=a.findViewById<LinearLayout>(R.id.originals)
                    (0 until panel.childCount).firstOrNull { (panel.getChildAt(it) as? TextView)?.text?.toString()==retryLabel } ?: -1
                }
                UiTestSync.await("native original retry $order") { retryIndex()>=0 }
                click(a,R.id.originals,retryIndex())
                UiTestSync.await("formal original hash receipt $order") { runBlocking { api.matches(api.manifest(record,proof.gid),pending) } }
                UiTestSync.await("encrypted queue removed only after exact receipt") { outbox.list(api.owner,record,proof.gid).none { it.id==pending.id } }
                accepted.add(pending)
            }
            assertTrue(runBlocking { api.manifest(record,proof.gid) }.let { m -> accepted.all { api.matches(m,it) } })
            UiTestSync.await("idle before submit") { UiTestSync.main { a.findViewById<View>(R.id.refresh).isEnabled } }
            UiDevice.getInstance(ins).takeScreenshot(File(ctx.getExternalFilesDir(null),"native-math-receipt-originals.png"))
            click(a,R.id.nav,attempt.questions.indexOf(numeric))
            text(a,args.getString("numericAnswer") ?: "3.5")
            click(a,R.id.save)
            UiTestSync.await("formal numeric receipt") { runBlocking { api.get(record) }.questions.single { it.gid==numeric.gid }.revision == numeric.revision+1 }
            click(a,R.id.submit)
            UiTestSync.await("frozen by center") { runBlocking { api.get(record) }.submitted > 0 }
            UiTestSync.await("frozen native workspace") { UiTestSync.main { !a.findViewById<EditText>(R.id.answer).isEnabled && a.findViewById<View>(R.id.result).isShown } }
            val frozen = runBlocking { api.get(record) }
            assertEquals(answer,frozen.questions.single{it.gid==proof.gid}.text)
            assertTrue(frozen.questions.single{it.gid==proof.gid}.result!!.optInt("pendingReview")>0)
            assertTrue(runBlocking { api.manifest(record,proof.gid) }.let { m -> m.frozenAt>0 && accepted.all { api.matches(m,it) } })
            click(a,R.id.nav,attempt.questions.indexOf(proof))
            UiDevice.getInstance(ins).takeScreenshot(File(ctx.getExternalFilesDir(null),"native-math-receipt-frozen.png"))
        } finally {
            UiTestSync.finishMatching { it is MathTimedActivity }
            tmp.delete()
            if(prior==null) CloudSync.clear(ctx) else CloudSync.save(ctx,prior)
        }
    }
}
