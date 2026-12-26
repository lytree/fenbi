package com.lytree.qbank.ui.study

import com.lytree.qbank.data.cloud.CloudSync
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID

/** Independent plan outbox and history; a single persisted row commits each page with its own cursor. */
internal class PlanState(raw: String?) {
    private var json = runCatching { JSONObject(raw ?: "{}") }.getOrDefault(JSONObject())
    val cursor get() = json.optLong("cursor")
    val pending get() = json.optString("pending").takeIf { it.isNotBlank() }
    val issue get() = json.optString("issue")
    val contrastEnabled get()=json.optBoolean("contrastEnabled")
    fun setContrastCapability(enabled:Boolean){json.put("contrastEnabled",enabled)}
    val calcReplayEnabled get()=json.optBoolean("calcReplayEnabled")
    fun setCalcCapability(enabled:Boolean){json.put("calcReplayEnabled",enabled)}
    val draft get() = json.optJSONObject("draft") ?: json.optJSONObject("plan")?.takeIf { pending != null }
    val remote get() = json.optJSONObject("remote")
    val summary get() = json.optJSONObject("summary")
    val latest: JSONObject? get() = json.optJSONObject("latest") ?: versions().maxByOrNull { it.optInt("rev") }
        ?: json.optJSONObject("plan")?.takeIf { pending == null }
    val future get() = summary?.optJSONObject("futurePlan")

    /** Preview builds stored device-local plans as pending; keep them local rather than uploading/locking them. */
    fun migrateLocalPreview() {
        if(pending==null)return
        val old=draft ?: return
        val local=JSONObject(old.toString()).put("rev",old.optInt("rev")+1)
        retainVersion(json,local)
        json.remove("draft"); json.remove("plan"); json.remove("pending"); json.remove("batch"); json.remove("remote"); json.remove("issue")
    }
    fun serialize() = json.toString()
    fun versions(): List<JSONObject> = json.optJSONArray("versions")?.let { list ->
        (0 until list.length()).map { list.getJSONObject(it) }
    }.orEmpty()

    fun current(day: LocalDate): JSONObject? {
        return versions().filter { effectiveDay(it) <= day.toString() }.maxWithOrNull(compareBy<JSONObject>({effectiveDay(it)},{it.optInt("rev")}))
            ?: summary?.optJSONObject("plan")?.takeIf { effectiveDay(it) <= day.toString() }
            ?: json.optJSONObject("plan")?.takeIf { pending == null && effectiveDay(it) <= day.toString() }
    }

    private fun effectiveDay(version: JSONObject) = version.optJSONObject("payload")?.optString("effectiveDay").orEmpty()

    fun putDraft(base: JSONObject?, payload: JSONObject, cloud: Boolean) {
        check(pending == null || issue.isNotBlank() || remote != null) { "已有未确认保存" }
        val gid = base?.getString("gid") ?: UUID.randomUUID().toString()
        val rev = base?.getInt("rev") ?: 0
        val version = JSONObject().put("gid", gid).put("rev",rev).put("payload",JSONObject(payload.toString()))
        json.remove("issue"); json.remove("remote")
        if(cloud) {
            json.put("draft",version).put("pending",UUID.randomUUID().toString())
            json.put("batch",makeBatch(version).toString())
        } else {
            val data=version.getJSONObject("payload")
            val previous=latest?.optJSONObject("payload")
            data.remove("futurePolicy")
            val now=System.currentTimeMillis()
            val zone=zoneAt(previous,now)
            val next=ZoneId.of(data.getString("zoneId"))
            val history=JSONArray()
            previous?.optJSONArray("zoneChanges")?.let { list ->
                for(i in 0 until list.length()) if(list.getJSONObject(i).getLong("at")<=now) history.put(list.getJSONObject(i))
            }
            if(previous!=null && zone!=next) {
                val at=Instant.ofEpochMilli(now).atZone(zone).toLocalDate().plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
                history.put(JSONObject().put("at",at).put("from",zone.id).put("to",next.id))
            }
            if(history.length()>0)data.put("zoneChanges",history) else data.remove("zoneChanges")
            version.put("rev",rev+1)
            retainVersion(json,version)
        }
        json.remove("plan")
    }

    private fun makeBatch(version: JSONObject): JSONArray {
        // Retain old field ordering for already-issued M2 preview requests.
        val item=JSONObject(version.toString())
        item.put("entity","study_plan").put("op","upsert").put("baseRev",item.remove("rev"))
        return JSONArray().put(item)
    }

    fun batch(): JSONArray = JSONArray(json.optString("batch").ifBlank { makeBatch(requireNotNull(draft)).toString() })

    fun acknowledge(outcome: CloudSync.PushOutcome) {
        require(outcome.index==0)
        when(outcome.status) {
            "applied" -> {
                require(outcome.rev>0)
                // The server canonicalizes timezone history. Do not synthesize a confirmed revision.
                json.remove("draft"); json.remove("plan"); json.remove("pending"); json.remove("batch"); json.remove("remote"); json.remove("issue")
            }
            "conflict" -> {
                val version=JSONObject(requireNotNull(outcome.serverPayload).toString()).put("rev",outcome.serverRev)
                validateVersion(version)
                json.put("remote",version).put("issue","版本冲突")
            }
            "rejected" -> json.put("issue",outcome.error?.optString("code").orEmpty().ifBlank { "VALIDATION_FAILED" })
            else -> error("未确认的结果")
        }
    }

    fun adoptRemote() {
        remote?.let { retainVersion(json,it) }
        json.remove("draft"); json.remove("plan"); json.remove("pending"); json.remove("batch"); json.remove("issue"); json.remove("remote")
    }

    fun applyPage(page: CloudSync.ChangesPage) {
        val nextState=JSONObject(json.toString())
        var seq=cursor
        require(page.nextCursor>=cursor && (!page.hasMore || page.nextCursor>cursor))
        for(change in page.changes) {
            require(change.entity=="study_plan" && change.op=="upsert" && change.seq>seq && change.seq<=page.nextCursor)
            val version=JSONObject().put("rev",change.rev).put("gid",change.gid).put("payload",requireNotNull(change.payload))
            validateVersion(version)
            retainVersion(nextState,version)
            seq=change.seq
        }
        require(seq==page.nextCursor)
        nextState.put("cursor",seq)
        json=nextState
    }

    fun acceptDay(day: JSONObject) {
        val nextState=JSONObject(json.toString())
        for(key in listOf("plan","latestPlan","futurePlan")) {
            day.optJSONObject(key)?.let {
                validateVersion(it)
                retainVersion(nextState,it)
            }
        }
        nextState.put("summary",day)
        json=nextState
    }

    companion object {
        private fun validateVersion(version: JSONObject) {
            require(version.getInt("rev")>0)
            require(UUID.fromString(version.getString("gid")).toString().equals(version.getString("gid"),true))
            val p=version.getJSONObject("payload")
            require(p.getInt("schemaVersion")==1)
            require(p.get("enabled") is Boolean)
            ZoneId.of(p.getString("zoneId"))
            LocalDate.parse(p.getString("effectiveDay"))
            for(k in listOf("weekdayTargets","weekendTargets")) for(task in listOf("exam","redo","calc","contrast")) require(p.getJSONObject(k).getInt(task)>=0)
        }

        private fun retainVersion(state: JSONObject, version: JSONObject) {
            val old=state.optJSONArray("versions") ?: JSONArray()
            val list=(0 until old.length()).map { old.getJSONObject(it) }.toMutableList()
            val match=list.firstOrNull { it.getInt("rev")==version.getInt("rev") }
            if(match==null) list.add(JSONObject(version.toString()))
            else require(match.getString("gid")==version.getString("gid")) { "计划 ID 不一致" }
            state.put("versions",JSONArray(list))
            val latest=state.optJSONObject("latest")
            if(latest==null || latest.optInt("rev")<=version.getInt("rev")) state.put("latest",JSONObject(version.toString()))
        }

        fun supported(status: JSONObject): Boolean {
            val features=status.optJSONObject("studyFeatures") ?: return false
            val versions=features.optJSONObject("entityVersions")?.optJSONArray("study_plan") ?: return false
            return features.optString("scope")=="study-v1" && features.optBoolean("entityFilter") &&
                (0 until versions.length()).any { versions.optInt(it)==1 }
        }

        fun zoneAt(payload: JSONObject?, instant: Long): ZoneId {
            if(payload==null)return ZoneId.systemDefault()
            val changes=payload.optJSONArray("zoneChanges") ?: JSONArray()
            for(i in 0 until changes.length()) {
                val change=changes.getJSONObject(i)
                if(instant<change.getLong("at"))return ZoneId.of(change.getString("from"))
            }
            return ZoneId.of(changes.optJSONObject(changes.length()-1)?.optString("to")?.takeIf { it.isNotBlank() }
                ?: payload.optString("clockZoneId").takeIf { it.isNotBlank() } ?: payload.optString("zoneId",ZoneId.systemDefault().id))
        }

        fun dateAt(payload: JSONObject?, instant: Long): LocalDate =
            Instant.ofEpochMilli(instant).atZone(zoneAt(payload,instant)).toLocalDate()
    }
}
