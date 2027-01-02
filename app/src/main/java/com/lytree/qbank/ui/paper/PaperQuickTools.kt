package com.lytree.qbank.ui.paper

import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.core.content.ContextCompat
import com.lytree.qbank.R

/** Top, icon-first practice panel. All entries route to existing local features. */
internal object PaperQuickTools {
    data class Action(@DrawableRes val icon: Int, val label: String, val open: () -> Unit)

    data class Group(val title: String, val actions: List<Action>)

    fun show(context: Context, actions: List<Action>): Dialog =
        show(context, "练习工具", listOf(Group("", actions)))

    fun show(context: Context, title: String, groups: List<Group>): Dialog {
        fun dp(value: Int) = (value * context.resources.displayMetrics.density + .5f).toInt()
        fun color(res: Int) = ContextCompat.getColor(context, res)
        val dialog = Dialog(context).apply { requestWindowFeature(Window.FEATURE_NO_TITLE) }
        val radius = dp(16).toFloat()
        val root = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(20))
            background = GradientDrawable().apply {
                setColor(color(R.color.fb_card_bg))
                cornerRadii = floatArrayOf(0f,0f,0f,0f,radius,radius,radius,radius)
            }
        }
        val head = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        head.addView(TextView(context).apply {
            text = title
            gravity = Gravity.CENTER_VERTICAL
            setTextColor(color(R.color.fb_text_title))
            textSize = 20f
            setTypeface(null, Typeface.BOLD)
        }, LinearLayout.LayoutParams(0, dp(48), 1f).apply { gravity = Gravity.CENTER_VERTICAL })
        head.addView(ImageView(context).apply {
            setImageResource(R.drawable.ic_fb_close)
            setColorFilter(color(R.color.fb_text_secondary))
            contentDescription = "关闭$title"
            setPadding(dp(12),dp(12),dp(12),dp(12))
            isFocusable = true
            setOnClickListener { dialog.dismiss() }
        }, LinearLayout.LayoutParams(dp(48),dp(48)))
        root.addView(head)
        val content = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        root.addView(ScrollView(context).apply { addView(content) })
        val maxColumns = if (context.resources.configuration.screenWidthDp >= 600) 6 else 3
        for ((heading, actions) in groups) {
            if (heading.isNotEmpty()) {
                content.addView(TextView(context).apply {
                    text = heading
                    textSize = 15f
                    setTypeface(null, Typeface.BOLD)
                    setTextColor(color(R.color.fb_text_title))
                    setPadding(0, dp(12), 0, dp(4))
                    androidx.core.view.ViewCompat.setAccessibilityHeading(this, true)
                })
            }
            val columns = actions.size.coerceIn(1, maxColumns)
            actions.chunked(columns).forEach { row ->
                val line = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL }
                row.forEach { action ->
                    val item = LinearLayout(context).apply {
                        orientation = LinearLayout.VERTICAL
                        gravity = Gravity.CENTER
                        minimumHeight = dp(86)
                        isFocusable = true
                        contentDescription = action.label
                        val typed = android.util.TypedValue()
                        if (context.theme.resolveAttribute(android.R.attr.selectableItemBackground,typed,true))
                            setBackgroundResource(typed.resourceId)
                        addView(ImageView(context).apply {
                            setImageResource(action.icon)
                            setColorFilter(color(R.color.fb_primary))
                            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                        }, LinearLayout.LayoutParams(dp(28), dp(28)))
                        addView(TextView(context).apply {
                            text = action.label
                            textSize = 13f
                            setTextColor(color(R.color.fb_text_secondary))
                            gravity = Gravity.CENTER
                            maxLines = 2
                            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                            topMargin = dp(8)
                        })
                        setOnClickListener { dialog.dismiss(); action.open() }
                    }
                    line.addView(item, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                }
                repeat(columns-row.size) { line.addView(View(context),LinearLayout.LayoutParams(0,dp(86),1f)) }
                content.addView(line)
            }
        }
        dialog.setContentView(root)
        dialog.setCanceledOnTouchOutside(true)
        dialog.show()
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.WRAP_CONTENT)
            setGravity(Gravity.TOP)
            addFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setDimAmount(.35f)
        }
        return dialog
    }
}
