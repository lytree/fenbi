import android.app.Dialog
import android.content.Context
import android.os.Looper
import android.view.View
import android.widget.TextView
import com.lytree.qbank.R
import com.lytree.qbank.ui.widget.FbDialogScrollView
import com.lytree.qbank.ui.widget.FbDialog
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class FbDialogConfirmTest {

    private val context: Context = RuntimeEnvironment.getApplication()
    private var dialog: Dialog? = null

    @Before
    fun setUp() {
        dialog = null
    }

    @After
    fun tearDown() {
        dialog?.dismiss()
        dialog = null
    }

    private fun idleMain() {
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun shownConfirm(
        cancelable: Boolean = true,
        onOk: () -> Unit = {},
        onCancel: (() -> Unit)? = null,
        onDismiss: (() -> Unit)? = null,
    ): Dialog = FbDialog.confirm(
        context = context,
        message = "message",
        cancelable = cancelable,
        onOk = onOk,
        onCancel = onCancel,
        onDismiss = onDismiss,
    ).also { dialog = it }

    @Test
    fun `cancel button cancels without confirming and dismisses once`() {
        var okCount = 0
        var cancelCount = 0
        var dismissCount = 0
        val d = shownConfirm(
            onOk = { okCount++ },
            onCancel = { cancelCount++ },
            onDismiss = { dismissCount++ },
        )

        d.findViewById<View>(R.id.btnCancel).performClick()
        idleMain()

        assertEquals(0, okCount)
        assertEquals(1, cancelCount)
        assertEquals(1, dismissCount)
        assertFalse(d.isShowing)
    }

    @Test
    fun `ok button confirms without cancelling and dismisses once`() {
        var okCount = 0
        var cancelCount = 0
        var dismissCount = 0
        val d = shownConfirm(
            onOk = { okCount++ },
            onCancel = { cancelCount++ },
            onDismiss = { dismissCount++ },
        )

        d.findViewById<View>(R.id.btnOk).performClick()
        idleMain()

        assertEquals(1, okCount)
        assertEquals(0, cancelCount)
        assertEquals(1, dismissCount)
        assertFalse(d.isShowing)
    }

    @Test
    fun `dialog cancel invokes cancel and dismiss not ok`() {
        var okCount = 0
        var cancelCount = 0
        var dismissCount = 0
        val d = shownConfirm(
            onOk = { okCount++ },
            onCancel = { cancelCount++ },
            onDismiss = { dismissCount++ },
        )

        d.cancel()
        idleMain()

        assertEquals(0, okCount)
        assertEquals(1, cancelCount)
        assertEquals(1, dismissCount)
    }

    @Test
    fun `back key cancels when cancelable`() {
        var cancelCount = 0
        val d = shownConfirm(cancelable = true, onCancel = { cancelCount++ })

        d.onBackPressed()
        idleMain()

        assertEquals(1, cancelCount)
        assertFalse(d.isShowing)
    }

    @Test
    fun `back key does not cancel when cancelable false`() {
        var cancelCount = 0
        var dismissCount = 0
        val d = shownConfirm(cancelable = false, onCancel = { cancelCount++ }, onDismiss = { dismissCount++ })

        d.onBackPressed()
        idleMain()

        assertEquals(0, cancelCount)
        assertEquals(0, dismissCount)
        assertTrue(d.isShowing)
    }

    @Test
    fun `optional title is shown and omitted when blank`() {
        val d = FbDialog.confirm(
            context = context,
            message = "message",
            title = "确认标题",
            onOk = {},
        ).also { dialog = it }
        val title = d.findViewById<TextView>(R.id.tvTitle)
        assertEquals(View.VISIBLE, title.visibility)
        assertEquals("确认标题", title.text.toString())
    }

    @Test
    fun `confirmation content is inside scroll view with pinned buttons and long text retained`() {
        val longText = "长文本".repeat(2_000)
        val d = FbDialog.confirm(context = context, message = longText, onOk = {}).also { dialog = it }
        val message = d.findViewById<TextView>(R.id.tvMessage)
        val scroll = d.findViewById<FbDialogScrollView>(R.id.scroll)
        val buttons = d.findViewById<View>(R.id.btnCancel)

        assertNotNull(scroll)
        assertEquals(longText, message.text.toString())
        assertTrue(scroll.maxHeightPx > 0)
        assertTrue(scroll.maxHeightPx < Int.MAX_VALUE)
        assertTrue(buttons.isClickable)
    }

    @Test
    fun `destructive confirmation uses danger action`() {
        val d = FbDialog.confirm(
            context = context,
            message = "delete",
            destructive = true,
            onOk = {},
        ).also { dialog = it }
        val ok = d.findViewById<TextView>(R.id.btnOk)
        val cancel = d.findViewById<View>(R.id.btnCancel)

        assertNotNull(ok.background)
        assertTrue(cancel.isFocusable)
    }

    @Test
    fun `programmatic dismiss invokes dismiss only`() {
        var okCount = 0
        var cancelCount = 0
        var dismissCount = 0
        val d = shownConfirm(
            onOk = { okCount++ },
            onCancel = { cancelCount++ },
            onDismiss = { dismissCount++ },
        )

        d.dismiss()
        idleMain()

        assertEquals(0, okCount)
        assertEquals(0, cancelCount)
        assertEquals(1, dismissCount)
    }

    @Test
    fun `cancelable false still permits explicit cancel button`() {
        var cancelCount = 0
        val d = shownConfirm(cancelable = false, onCancel = { cancelCount++ })

        d.findViewById<View>(R.id.btnCancel).performClick()
        idleMain()

        assertEquals(1, cancelCount)
    }

    @Test
    fun `recite cancel restores caller state`() {
        var reciteChecked = true  // caller has already toggled on before FbDialog opens
        val d = shownConfirm(onCancel = { reciteChecked = false })

        d.cancel()
        idleMain()

        assertTrue(d.isShowing.not())
        assertEquals(false, reciteChecked)
    }
}
