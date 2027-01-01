package com.lytree.qbank

import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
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
        val tmp = File(ctx.cacheDir, "math-receipt-test-original.png")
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
            val bitmap = Bitmap.createBitmap(32,32,Bitmap.Config.ARGB_8888).apply { eraseColor(0xff2b8b60.toInt()) }
            tmp.outputStream().use { assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG,100,it)) }; bitmap.recycle()
            val manifest = runBlocking { api.manifest(record,proof.gid) }
            val outbox = PrivatePageOutbox(ctx)
            val order=manifest.missing.firstOrNull() ?: manifest.expected+1
            val pending = outbox.stage(api.owner,record,proof.gid,Uri.fromFile(tmp),order,maxOf(manifest.expected,order),manifest.revision)
            click(a,R.id.originals,0)
            // Synthetic fixture through the real encrypted pending queue; click the product's actual retry button.
            click(a,R.id.originals,1+manifest.pages.size)
            UiTestSync.await("formal original hash receipt") { runBlocking { api.matches(api.manifest(record,proof.gid),pending) } }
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
            assertTrue(runBlocking { api.manifest(record,proof.gid) }.frozenAt>0)
            click(a,R.id.nav,attempt.questions.indexOf(proof))
            UiDevice.getInstance(ins).takeScreenshot(File(ctx.getExternalFilesDir(null),"native-math-receipt-frozen.png"))
        } finally {
            UiTestSync.finishMatching { it is MathTimedActivity }
            tmp.delete()
            if(prior==null) CloudSync.clear(ctx) else CloudSync.save(ctx,prior)
        }
    }
}
