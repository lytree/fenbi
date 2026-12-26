package com.lytree.qbank.ui.calculation

import com.lytree.qbank.data.cloud.StudyContract
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

/** Only fully frozen legacy data is eligible. Ambiguous historical tolerance or timestamps are never invented. */
internal object LegacyCalculationImport {
    enum class Category { REPLAYABLE, READ_ONLY, INVALID }
    data class Entry(val sourceKey:String,val gid:String,val title:String,val category:Category,val payload:JSONObject?,val reason:String)
    private fun digest(text:String)=MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it)}
    private fun timestamp(row:JSONObject):Long? {
        val numeric=row.opt("finishedAt") as? Number
        if(numeric!=null)return numeric.toLong().takeIf { it>0 && it.toDouble()==numeric.toDouble() }
        val date=row.optString("date")
        runCatching { Instant.parse(date).toEpochMilli() }.getOrNull()?.let{return it}
        val zone=row.optString("zoneId").takeIf { it.isNotBlank() } ?: return null
        return runCatching {
            val local=LocalDateTime.parse(date,DateTimeFormatter.ofPattern("uuuu-M-d H:m:s",Locale.ROOT))
            val rules=ZoneId.of(zone).rules
            // Ambiguous or impossible wall time cannot be resolved into a single original completion time.
            val offset=rules.getValidOffsets(local).single()
            local.toInstant(offset).toEpochMilli()
        }.getOrNull()
    }

    fun scan(raw:String,installation:String):List<Entry> {
        val array=runCatching{JSONArray(raw)}.getOrElse { return listOf(Entry("","", "旧历史数据",Category.INVALID,null,"JSON 无法解析")) }
        val duplicates=HashMap<String,Int>()
        return (0 until array.length()).map { i ->
            val row=array.optJSONObject(i) ?: return@map Entry("","", "记录 ${i+1}",Category.INVALID,null,"不是对象")
            val fingerprint=digest(row.toString())
            val ordinal=(duplicates[fingerprint]?:0)+1;duplicates[fingerprint]=ordinal
            val sourceKey="$installation/$fingerprint/$ordinal"
            val gid=UUID.nameUUIDFromBytes(sourceKey.toByteArray(Charsets.UTF_8)).toString()
            val title=row.optString("tixing").ifBlank { "记录 ${i+1}" }
            val questions=row.optJSONArray("questions")
            if(questions==null||questions.length()==0)return@map Entry(sourceKey,gid,title,Category.READ_ONLY,null,"逐题明细已裁剪或缺失")
            val at=timestamp(row) ?: return@map Entry(sourceKey,gid,title,Category.READ_ONLY,null,"原完成时区或时间不明")
            val kind=runCatching{enumValueOf<CalculationKind>(row.getString("tihao"))}.getOrNull()
                ?: return@map Entry(sourceKey,gid,title,Category.INVALID,null,"题型无法解析")
            val items=JSONArray()
            for(j in 0 until questions.length()) {
                val q=questions.optJSONObject(j) ?: return@map Entry(sourceKey,gid,title,Category.INVALID,null,"题次无法解析")
                val tolerance=q.optJSONObject("tolerance")
                    ?: return@map Entry(sourceKey,gid,title,Category.READ_ONLY,null,"旧题缺少冻结容差")
                if(!q.has("targets") || !q.has("targetMs") || q.opt("questionTime") !is Number ||
                    !q.has("userAnswer") || !q.has("isCorrect") || !q.has("correctValue") || !q.has("decimals") || !q.has("percentInput"))
                    return@map Entry(sourceKey,gid,title,Category.READ_ONLY,null,"旧题缺少冻结参数或逐题用时")
                val itemKind=runCatching{enumValueOf<CalculationKind>(q.optString("tihao",kind.name))}.getOrNull()
                    ?: return@map Entry(sourceKey,gid,title,Category.INVALID,null,"题次题型无法解析")
                val p=JSONObject().put("kind",itemKind.name.lowercase(Locale.ROOT).replace('_','-')).put("title",title)
                    .put("correctValue",q.opt("correctValue")).put("decimals",q.opt("decimals"))
                    .put("percentInput",q.opt("percentInput")).put("tolerance",tolerance).put("targets",q.opt("targets"))
                q.opt("correctAnswer")?.takeIf { it is String }?.let{p.put("correctAnswer",it)}
                val input=q.opt("userAnswer")
                // For explicitly recorded skips require null or blank input; localized old unanswered labels are ambiguous.
                val skipped=input==JSONObject.NULL || input is String && input.isBlank()
                if(!skipped && input !is String)return@map Entry(sourceKey,gid,title,Category.INVALID,null,"旧作答格式无效")
                val correct=if(skipped)JSONObject.NULL else q.opt("isCorrect")
                items.put(JSONObject().put("itemId",UUID.nameUUIDFromBytes("$gid:$j".toByteArray(Charsets.UTF_8)).toString())
                    .put("prompt",q.optString("question")).put("parameters",p).put("input",if(skipped)JSONObject.NULL else input)
                    .put("correct",correct).put("durationMs",q.opt("questionTime")).put("targetMs",q.opt("targetMs"))
                    .put("originItemId",JSONObject.NULL))
            }
            val payload=JSONObject().put("schemaVersion",1).put("finishedAt",at)
                .put("kind",kind.name.lowercase(Locale.ROOT).replace('_','-')).put("mode","legacy-import")
                .put("ruleVersion",StudyContract.RULE_VERSION).put("sourceGid",JSONObject.NULL).put("items",items)
            if(!StudyContract.validPayload(payload))return@map Entry(sourceKey,gid,title,Category.INVALID,null,"冻结对象不符合契约")
            // A partial/truncated record cannot be promoted as if it were a complete history.
            val counts=CalculationReplay.stats((0 until items.length()).map{items.getJSONObject(it)})
            if(row.optInt("tishu",counts.answered)!=counts.answered || row.optInt("duishu",counts.correct)!=counts.correct)
                return@map Entry(sourceKey,gid,title,Category.READ_ONLY,null,"原记录汇总与明细不一致")
            Entry(sourceKey,gid,title,Category.REPLAYABLE,payload,"")
        }
    }
}
