package com.lytree.qbank.ui.paper

import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.RippleDrawable
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import androidx.annotation.DrawableRes
import androidx.core.view.isVisible
import com.lytree.qbank.R
import com.lytree.qbank.databinding.DialogPaperMenuBinding
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.study.StudyHistoryFragment
import com.lytree.qbank.ui.widget.FbTitleBar

internal fun FbTitleBar.addPaperAction(@DrawableRes icon: Int, description: String, action: () -> Unit) {
    val size = resources.getDimensionPixelSize(R.dimen.fb_compact_bar_h)
    addIconAction(icon, description, size, action).apply {
        layoutParams.height = ViewGroup.LayoutParams.MATCH_PARENT
        val inset = resources.getDimensionPixelSize(R.dimen.fb_space_4)
        val tile = GradientDrawable().apply {
            cornerRadius = resources.getDimension(R.dimen.fb_radius_card)
            setColor(context.getColor(if (icon == R.drawable.ic_fb_close) R.color.fb_fill else R.color.fb_card_bg))
        }
        val ripple = ColorStateList.valueOf(context.getColor(R.color.fb_primary_glow))
        background = InsetDrawable(RippleDrawable(ripple, tile, null), inset)
        val pad = resources.getDimensionPixelSize(R.dimen.fb_space_8)
        setPadding(pad, pad, pad, pad)
        setColorFilter(context.getColor(R.color.fb_text_title))
        isFocusable = true
    }
}

internal class PaperMenuDialog(
    activity: MainActivity,
    onArchive: () -> Unit,
    onDownload: () -> Unit,
) : Dialog(activity, R.style.Theme_QBank_Popup) {
    private val binding = DialogPaperMenuBinding.inflate(layoutInflater)

    init {
        setContentView(binding.root)
        window?.apply {
            addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setDimAmount(0.68f)
        }
        binding.root.setOnClickListener { dismiss() }
        binding.titleBar.apply {
            usePageTitleStyle(compact = true)
            setTitle("练习")
            setBackgroundResource(R.color.fb_sheet_bg)
            addPaperAction(R.drawable.ic_fb_close, context.getString(R.string.action_close), ::dismiss)
        }
        fun View.open(action: () -> Unit) = setOnClickListener {
            dismiss()
            action()
        }
        binding.scores.open { activity.openScores() }
        binding.history.open {
            activity.supportFragmentManager.beginTransaction()
                .replace(R.id.container, StudyHistoryFragment())
                .addToBackStack(null)
                .commit()
        }
        binding.wrong.open { activity.openReview("weak") }
        binding.favorite.open { activity.openReview("favorite") }
        binding.archive.open(onArchive)
        binding.download.open(onDownload)
    }

    fun update(archiveCount: Int, canDownload: Boolean) {
        binding.archive.text = if (archiveCount == 0) context.getString(R.string.action_archive)
            else context.getString(R.string.action_archive_count, archiveCount)
        binding.download.isVisible = canDownload
    }
}
