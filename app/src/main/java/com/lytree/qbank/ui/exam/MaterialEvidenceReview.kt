package com.lytree.qbank.ui.exam

import com.lytree.qbank.ui.widget.FbDialog
import android.text.SpannableString
import android.text.Spanned
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.view.View
import android.widget.Button
import android.widget.ScrollView
import android.widget.TextView
import com.lytree.qbank.R
import com.lytree.qbank.data.model.Question

/** The caller is history review only. Recycled cards always clear old listeners. */
internal object MaterialEvidenceReview {
    fun bind(button:Button,q:Question,historySnapshot:Boolean,night:Boolean){
        button.visibility=View.GONE
        button.setOnClickListener(null)
        if(!historySnapshot)return
        val anchors=MaterialEvidence.verifiedAll(q.gradingJson,q.material)
        if(anchors.isEmpty())return
        button.visibility=View.VISIBLE
        button.setOnClickListener{
            val context=button.context
            val selected=MaterialEvidence.verifiedAll(q.gradingJson,q.material)
            if(selected!=anchors || selected.isEmpty())return@setOnClickListener
            val body=SpannableString(q.material).apply{
                for(anchor in selected){
                    setSpan(BackgroundColorSpan(context.getColor(if(night) R.color.fb_night_primary_bg else R.color.fb_primary_bg)),anchor.start,anchor.end,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    setSpan(ForegroundColorSpan(context.getColor(if(night) R.color.fb_night_primary else R.color.fb_primary)),anchor.start,anchor.end,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
                }
            val dialog=FbDialog.text(context,body,title=context.getString(R.string.material_evidence_dialog_title))
            val content=dialog.findViewById<TextView>(R.id.tvBody)
            val scroll=dialog.findViewById<ScrollView>(R.id.scroll)
            content?.post {
                val layout=content.layout?:return@post
                scroll?.post {
                    scroll.scrollTo(0,(layout.getLineTop(layout.getLineForOffset(selected.first().start))-scroll.height/3).coerceAtLeast(0))
                }
            }
        }
    }
}
