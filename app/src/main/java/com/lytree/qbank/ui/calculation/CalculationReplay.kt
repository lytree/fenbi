package com.lytree.qbank.ui.calculation

import com.lytree.qbank.data.db.StudyStore
import org.json.JSONObject
import java.util.Locale

/** Shared M3 rules mirrored in tools/contracts/calc-replay.mjs. Never rejudge historical results. */
internal object CalculationReplay {
    data class Stats(val answered:Int,val graded:Int,val correct:Int,val timed:Int,val over:Int,val indices:List<Int>)
    data class Root(val rootGid:String,val rootItem:JSONObject,val latest:JSONObject,val latestGid:String,
        val latestAt:Long,val latestIndex:Int,val attempts:Int,val needsReplay:Boolean,val kind:String,val ruleVersion:String,val wrongEver:Boolean,val overEver:Boolean) {
        val key get() = key(rootGid,rootItem.getString("itemId"))
        val state get() = reviewState(latest)
    }
    data class Group(val rootGid:String,val roots:List<Root>) { val kind get()=roots.first().kind; val ruleVersion get()=roots.first().ruleVersion }
    fun answered(item:JSONObject)=(item.opt("input") as? String)?.isNotBlank()==true
    fun graded(item:JSONObject)=answered(item)&&item.opt("correct") is Boolean
    private fun safeLong(item:JSONObject,key:String):Long?{
        val n=item.opt(key) as? Number ?: return null
        val v=n.toLong()
        return v.takeIf { it in 0..9007199254740991L && n.toDouble()==v.toDouble() }
    }
    fun timed(item:JSONObject)=answered(item) && safeLong(item,"durationMs")!=null && (safeLong(item,"targetMs")?:0)>0
    fun over(item:JSONObject)=timed(item) && item.getLong("durationMs")>item.getLong("targetMs")
    fun reviewState(item:JSONObject)=when {
        !answered(item)->"skipped"
        !graded(item)->"unknown"
        !item.getBoolean("correct") || over(item)->"pending"
        (safeLong(item,"targetMs")?:0)>0 && !timed(item)->"unknown"
        else->"met"
    }
    fun stats(items:List<JSONObject>)=Stats(items.count(::answered),items.count(::graded),
        items.count { graded(it)&&it.getBoolean("correct") },items.count(::timed),items.count(::over),
        items.indices.filter { graded(items[it])&&!items[it].getBoolean("correct")||over(items[it]) })

    private fun key(gid:String,itemId:String)=gid.lowercase(Locale.ROOT)+"/"+itemId.lowercase(Locale.ROOT)
    private fun items(row:StudyStore.Row)=row.payload.getJSONArray("items").let{a->(0 until a.length()).map { a.getJSONObject(it) }}
    private fun source(row:StudyStore.Row)=row.payload.optString("sourceGid").takeIf { !row.payload.isNull("sourceGid") && it.isNotBlank() }
    fun roots(rows:List<StudyStore.Row>):List<Root> {
        val ordered=rows.filter { !it.deleted && !it.payload.has("deletedAt") && it.payload.has("items") && it.payload.optString("ruleVersion")==com.lytree.qbank.data.cloud.StudyContract.RULE_VERSION }.sortedWith(
            compareBy<StudyStore.Row>({it.payload.getLong("finishedAt")},{it.gid.lowercase(Locale.ROOT)}))
        val roots=linkedMapOf<String,Root>()
        for(row in ordered) if(source(row)==null) items(row).forEachIndexed { i,item ->
            val root=Root(row.gid,item,item,row.gid,row.payload.getLong("finishedAt"),i,1,
                graded(item)&&!item.getBoolean("correct")||over(item),row.payload.getString("kind"),row.payload.getString("ruleVersion"),graded(item)&&!item.getBoolean("correct"),over(item))
            roots[root.key]=root
        }
        for(row in ordered) {
            val rootGid=source(row)?:continue
            items(row).forEachIndexed { i,item ->
                if(item.isNull("originItemId") || !answered(item))return@forEachIndexed
                val key=key(rootGid,item.getString("originItemId"))
                val root=roots[key]?:return@forEachIndexed
                val at=row.payload.getLong("finishedAt")
                val newer=at>root.latestAt || at==root.latestAt &&
                    (row.gid.lowercase(Locale.ROOT)>root.latestGid.lowercase(Locale.ROOT) || row.gid.equals(root.latestGid,true)&&i>root.latestIndex)
                val count=root.copy(attempts=root.attempts+1,
                    needsReplay=root.needsReplay||graded(item)&&!item.getBoolean("correct")||over(item),
                    wrongEver=root.wrongEver||graded(item)&&!item.getBoolean("correct"),overEver=root.overEver||over(item))
                roots[key]=if(newer)count.copy(latest=item,latestGid=row.gid,latestAt=at,latestIndex=i) else count
            }
        }
        return roots.values.filter { it.needsReplay }
    }

    fun groups(roots:List<Root>):List<Group> = roots.distinctBy { it.key }.groupBy { it.rootGid }.map { (gid,list) -> Group(gid,list) }
}
