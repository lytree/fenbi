package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.view.View
import androidx.core.widget.NestedScrollView
import com.lytree.qbank.ui.MaterialPopupActivity
import com.lytree.qbank.ui.layout.MaterialReadingStore
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class MaterialReadingStoreTest {
    private val app = RuntimeEnvironment.getApplication()
    private fun key(owner: String = "owner", session: String = "session", record: Long = 1,
                    question: String = "qid", material: String = "English passage", profile: String = "ENGLISH",
                    subject: String = "", surface: String = "split") =
        MaterialReadingStore.key(owner, session, record, question, material, profile, subject, surface)

    @Test fun englishKeyIsolationAndBoundedLocalCoordinates() {
        val k = key()
        assertNotEquals("", k)
        assertEquals(k, key(profile = "GENERAL", subject = "英语"))
        MaterialReadingStore.save(app, k, 780)
        assertEquals(780, MaterialReadingStore.load(app,k))
        for (other in listOf(key(owner="other"), key(session="retry"), key(record=2), key(question="q2"),
            key(material="changed"), key(profile="CHINESE"), key(surface="full"), key(record=0)))
            assertEquals(0, MaterialReadingStore.load(app, other))
        val prefs = app.getSharedPreferences("english_material_reading_v1", Context.MODE_PRIVATE)
        assertFalse(prefs.all.toString().contains("English passage"))
        for(i in 1..102) MaterialReadingStore.save(app, key(session="s$i"), i)
        assertEquals(0,MaterialReadingStore.load(app,k))
        assertEquals(102,MaterialReadingStore.load(app,key(session="s102")))
        prefs.edit().putString("positions","{broken").commit()
        assertEquals(0,MaterialReadingStore.load(app,k))
    }

    @Test fun actualFullPageRestoresAndSavesReadingScroll() {
        val material=(1..100).joinToString("\n\n") { "Paragraph $it. A long English reading comprehension passage." }
        val k=key(material=material,surface="full")
        MaterialReadingStore.save(app,k,420)
        val intent=Intent(app,MaterialPopupActivity::class.java).putExtra(MaterialPopupActivity.EXTRA_MATERIAL,material)
            .putExtra(MaterialPopupActivity.EXTRA_READING_KEY,k)
        val controller=Robolectric.buildActivity(MaterialPopupActivity::class.java,intent).setup()
        val activity=controller.get(); val content=activity.window.decorView
        content.measure(View.MeasureSpec.makeMeasureSpec(480,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(800,View.MeasureSpec.EXACTLY))
        content.layout(0,0,480,800)
        val scroll=activity.findViewById<NestedScrollView>(R.id.materialScroll)
        scroll.viewTreeObserver.dispatchOnPreDraw()
        assertEquals(420,scroll.scrollY)
        scroll.scrollTo(0,720)
        controller.pause().stop().destroy()
        assertEquals(720,MaterialReadingStore.load(app,k))
        assertEquals(0,MaterialReadingStore.load(app,key(material=material,surface="split")))
    }
}