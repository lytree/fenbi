package com.lytree.qbank

import android.view.View
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.StudyStore
import com.lytree.qbank.ui.MainActivity
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Explicit QA-only UI test: never creates records in an authenticated account. Removes only its new guest result afterward. */
@RunWith(AndroidJUnit4::class)
class StudyCalculationEntryUiTest {
    @Test fun realCalculationEntrySavesAndShowsHistory() {
        val instrumentation=InstrumentationRegistry.getInstrumentation()
        assumeTrue(InstrumentationRegistry.getArguments().getString("studyUiLocal")=="true")
        assumeTrue(android.os.Build.VERSION.SDK_INT >= 29)
        val context=instrumentation.targetContext
        assumeTrue(CloudSync.savedIdentity(context)==null)
        val owner=StudyStore.currentOwner(context)
        assertFalse(owner.cloud)
        val sql=QBankDb.get(context).writableDatabase
        val store=StudyStore(sql)
        val before=store.rows(owner).map{it.gid}.toSet()
        var testGid:String?=null
        val device=UiDevice.getInstance(instrumentation)
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.onActivity { activity ->
                    activity.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_recite
                    activity.supportFragmentManager.executePendingTransactions()
                    activity.findViewById<View>(R.id.calc).performClick()
                    activity.supportFragmentManager.executePendingTransactions()
                }
                val pkg=context.packageName
                assertTrue(device.wait(Until.hasObject(By.res(pkg,"btnStart")),5000))
                scenario.onActivity { it.findViewById<View>(R.id.btnStart).performClick() }
                assertTrue(device.wait(Until.hasObject(By.res(pkg,"keyConfirm")),5000))
                scenario.onActivity { activity ->
                    repeat(9) {
                        assertTrue(activity.findViewById<View>(R.id.key1).performClick())
                        assertTrue(activity.findViewById<View>(R.id.keyConfirm).performClick())
                    }
                    assertTrue(activity.findViewById<View>(R.id.keySkip).performClick())
                }
                assertTrue(device.wait(Until.hasObject(By.res(pkg,"tvSummary")),5000))
                val row=store.rows(owner).filter { it.gid !in before }.single()
                testGid=row.gid
                assertEquals("local-only",row.state)
                assertEquals(0,store.pendingCount(owner))
                val items=row.payload.getJSONArray("items")
                assertEquals(10,items.length())
                assertTrue(items.getJSONObject(9).isNull("input"))
                assertTrue(items.getJSONObject(9).isNull("correct"))
                scenario.onActivity { activity ->
                    val button=android.view.inspector.WindowInspector.getGlobalWindowViews().mapNotNull {
                        it.findViewById<View>(R.id.btnBack) as? android.widget.TextView
                    }.single { it.text.toString()==activity.getString(R.string.calc_completion_back) }
                    assertTrue(button.performClick())
                    assertTrue(activity.findViewById<View>(R.id.setupView).isShown)
                    assertTrue(activity.findViewById<View>(R.id.btnHistory).performClick())
                }
                assertTrue(device.wait(Until.hasObject(By.res(pkg,"tvSync")),5000))
                assertTrue(device.wait(Until.hasObject(By.res(pkg,"tvMeta").textContains("仅本机")),5000))
                android.util.Log.i("StudyM1","actual calc UI complete gid=${row.gid} items=10 skipped=null local-only history=visible")
            }
        } finally {
            testGid?.let { sql.delete("study_sessions","owner=? AND gid=?", arrayOf(owner.key,it)) }
        }
    }
}
