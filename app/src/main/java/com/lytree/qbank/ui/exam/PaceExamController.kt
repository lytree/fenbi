package com.lytree.qbank.ui.exam

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.PaceStore
import com.lytree.qbank.engine.*

/** Visible activity lifecycle adapter. UI events and core snapshots share the one monotonic accumulator. */
internal class PaceExamController(
    private val timer:PaceExamTimer,private val owner:String,private val recordId:Long,private val store:PaceStore,
    private val notifyFailure:()->Unit,private val notice:(String)->Unit,private val display:(PaceExamCheckpoint)->Unit
) {
    private val handler=Handler(Looper.getMainLooper())
    @Volatile private var active=false
    @Volatile private var closed=false
    private var version=timer.snapshot().draftVersion
    private var saveScheduled=false
    private val ticker=object:Runnable{
        override fun run(){
            if(!active||closed)return
            timer.tick()
            alarm()
            display(timer.snapshot())
            if(timer.needsCheckpoint())schedule()
            handler.postDelayed(this,250)
        }
    }
    private fun alarm(){
        val alarms=timer.takeAlarms()
        if(alarms.isNotEmpty()){
            schedule()
            val names=timer.snapshot().config.template.sections.associateBy{it.key}
            alarms.forEach{notice((names[it.sectionKey]?.name?:"模块")+(if(it.alarm==PaceExamAlarm.ZERO)" 配时已用完" else " 配时即将用完"))}
        }
    }
    fun show(target:PaceExamFocus) {
        if(closed)return
        active=true
        timer.transition(target)
        alarm();schedule()
        handler.removeCallbacks(ticker);handler.post(ticker)
    }
    fun focus(target:PaceExamFocus) {
        if(closed)return
        if(active)timer.transition(target) else timer.focusWhilePaused(target)
        alarm();if(timer.needsCheckpoint())schedule()
    }
    fun visible(visible:Boolean) {
        if(closed)return
        active=visible
        if(visible){timer.resume();handler.removeCallbacks(ticker);handler.post(ticker)}
        else {timer.pause();handler.removeCallbacks(ticker)}
        schedule()
    }
    fun pauseForSubmit():PaceExamCheckpoint {
        active=false;timer.pause();handler.removeCallbacks(ticker)
        return timer.snapshot()
    }
    /** Called on the submission IO path after pausing. Refuse submission if the checkpoint was not durable. */
    fun persistBeforeSubmit():PaceExamCheckpoint {
        val snapshot=saveNow()
        check(snapshot is PaceCheckpointSave.Saved){"控时检查点未保存，请重试交卷"}
        return snapshot.checkpoint
    }
    fun finished() {closed=true;active=false;handler.removeCallbacks(ticker);timer.finish();schedule()}
    fun resumeAfterFailedSubmit(target:PaceExamFocus){if(!closed)show(target)}
    fun stop(){visible(false);handler.removeCallbacks(ticker)}
    fun current():PaceExamCheckpoint=timer.snapshot()

    @Synchronized private fun saveNow():PaceCheckpointSave {
        version++
        return timer.persistCheckpoint(version,true){store.saveCheckpoint(owner,recordId,it)}
    }
    @Synchronized private fun schedule() {
        if(saveScheduled)return
        saveScheduled=true
        DbWrites.submit {
            try{
                val r=saveNow()
                if(r is PaceCheckpointSave.Failed)handler.post{notifyFailure()}
            } finally { synchronized(this){saveScheduled=false} }
        }
    }
    companion object {
        fun new(config:PaceExamConfig,owner:String,recordId:Long,store:PaceStore,notify:()->Unit,notice:(String)->Unit,display:(PaceExamCheckpoint)->Unit)=
            PaceExamController(PaceExamTimer.start(config,SystemClock::elapsedRealtime),owner,recordId,store,notify,notice,display)
        fun restored(c:PaceExamCheckpoint,owner:String,recordId:Long,store:PaceStore,notify:()->Unit,notice:(String)->Unit,display:(PaceExamCheckpoint)->Unit)=
            PaceExamController(PaceExamTimer.restore(c,SystemClock::elapsedRealtime),owner,recordId,store,notify,notice,display)
    }
}
