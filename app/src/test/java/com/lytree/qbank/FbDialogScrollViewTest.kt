import android.content.Context
import android.view.View
import android.view.View.MeasureSpec
import com.lytree.qbank.ui.widget.FbDialogScrollView
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class FbDialogScrollViewTest {

    @Test
    fun `height is capped while shorter content still wraps`() {
        val context: Context = RuntimeEnvironment.getApplication()
        val view = FbDialogScrollView(context).apply { maxHeightPx = 50 }
        val child = View(context).apply { minimumHeight = 500 }
        view.addView(child)

        view.measure(
            MeasureSpec.makeMeasureSpec(200, MeasureSpec.EXACTLY),
            MeasureSpec.UNSPECIFIED,
        )
        assertTrue("measured=${view.measuredHeight}", view.measuredHeight <= 50)

        child.minimumHeight = 10
        view.requestLayout()
        view.measure(
            MeasureSpec.makeMeasureSpec(200, MeasureSpec.EXACTLY),
            MeasureSpec.UNSPECIFIED,
        )
        assertTrue("measured=${view.measuredHeight}", view.measuredHeight <= 10)
    }
}
