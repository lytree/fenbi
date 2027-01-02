package com.lytree.qbank

import android.view.View
import android.widget.TextView
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.paper.PaperMenuDialog
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class PaperMenuDialogTest {
    @Test
    fun archiveCountAndDownloadFollowCatalogChanges() {
        val activity = Robolectric.buildActivity(MainActivity::class.java).get()
        val actions = mutableListOf<String>()
        val menu = PaperMenuDialog(activity, { actions.add("archive") }, { actions.add("download") })
        val archive = menu.findViewById<TextView>(R.id.archive)!!
        val download = menu.findViewById<TextView>(R.id.download)!!

        menu.update(0, canDownload = false)
        assertEquals(activity.getString(R.string.action_archive), archive.text)
        assertEquals(View.GONE, download.visibility)
        archive.performClick()

        menu.update(3, canDownload = true)
        assertEquals(activity.getString(R.string.action_archive_count, 3), archive.text)
        assertEquals(View.VISIBLE, download.visibility)
        download.performClick()
        assertEquals(listOf("archive", "download"), actions)
    }
}
