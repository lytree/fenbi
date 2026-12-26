package com.lytree.qbank.engine

import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal
import java.util.UUID

/** Owner is a host+account (or local space) key supplied by the authenticated adapter. */
data class ContrastMember(
    val wordId: String, val sourceItemId: String, val word: String, val meaning: String,
    val comparison: String, val collocation: String, val example: String?,
) {
    init {
        require(contrastText(wordId,160) && contrastText(sourceItemId,160) && contrastText(word,1024) &&
            contrastText(meaning,16000) && contrastText(comparison,16000,true) && contrastText(collocation,16000,true) &&
            (example == null || contrastText(example,16000,true)))
    }
    fun revealJson() = JSONObject().apply {
        put("wordId",wordId); put("sourceItemId",sourceItemId); put("word",word); put("meaning",meaning)
        put("comparison",comparison); put("collocation",collocation); put("example",example ?: JSONObject.NULL)
    }
}
data class ContrastOption(val wordId: String, val text: String)
@ConsistentCopyVisibility
data class ContrastChoice private constructor(
    val choiceId: String, val stem: String, val options: List<ContrastOption>, val correctId: String,
    val explanation: String, val confirmationHash: String, private val snapshotJson: String,
) {
    fun frozenSnapshot() = JSONObject(snapshotJson)
    internal fun frozenCopy()=copy(options=options.toList())
    companion object {
        internal fun fromTrustedRow(row: JSONObject, group: ContrastGroupSnapshot): ContrastChoice {
            require(group.source == "workspace" && group.explicit)
            val choiceId = cText(row,"choiceId",36).also { require(contrastUuid(it)) }
            val snapshot = JSONObject(row.getJSONObject("snapshot").toString())
            val hash = (row.opt("confirmationHash") as? String ?: snapshot.opt("confirmationHash") as? String)
                ?.also { require(contrastHash(it)) } ?: error("Choice not confirmed")
            // Never manufacture a fingerprint or a question from a word's definition.
            require(!snapshot.has("confirmationHash") || snapshot.opt("confirmationHash")==hash)
            require(!snapshot.has("choiceId") || snapshot.opt("choiceId")==choiceId)
            require(snapshot.getString("source")==group.source && snapshot.getString("groupGid")==group.groupGid &&
                cLong(snapshot,"contentRev",0,CONTRAST_MAX_SAFE)==group.contentRev &&
                snapshot.getString("contentHash")==group.contentHash)
            val correct = cText(snapshot,"correctId",160)
            require(correct==cText(snapshot,"wordId",160))
            val stem=cText(snapshot,"stem",4096)
            val explanation=cText(snapshot,"explanation",4096,true)
            val optionsRaw=snapshot.getJSONArray("options")
            require(optionsRaw.length() in 2..8)
            val options=List(optionsRaw.length()) { i ->
                val raw=optionsRaw.getJSONObject(i)
                ContrastOption(cText(raw,"wordId",160),cText(raw,"text",1024))
            }
            val memberIds=group.members.map { it.wordId }.toSet()
            require(options.all { it.wordId in memberIds } &&
                options.map { it.wordId }.toSet().size == options.size &&
                options.map { it.text.trim() }.toSet().size == options.size)
            val answer = options.singleOrNull { it.wordId==correct } ?: error("Correct choice missing")
            require(!stem.contains(answer.text.trim()))
            require(!snapshot.has("value") && !snapshot.has("reveal"))
            snapshot.put("choiceId",choiceId).put("confirmationHash",hash)
            // Server issued HMAC is opaque; never manufacture proof. Preserve signed content independently of selection.
            val proof=(row.opt("proof") as? String ?: snapshot.opt("proof") as? String)
                ?.also { require(contrastHash(it)) } ?: error("Choice proof unavailable")
            require(!snapshot.has("proof") || snapshot.opt("proof")==proof)
            snapshot.put("proof",proof)
            return ContrastChoice(choiceId,stem,options.toList(),correct,explanation,hash,snapshot.toString())
        }
    }
}
@ConsistentCopyVisibility
data class ContrastGroupSnapshot internal constructor(
    val groupGid: String, val contentRev: Long, val contentHash: String, val source: String,
    val library: String, val path: List<String>, val members: List<ContrastMember>,
    val explicit: Boolean, val choices: List<ContrastChoice> = emptyList(),
    val memberProofs: Map<String,String> = emptyMap(),
) {
    init {
        require(contrastUuid(groupGid) && contentRev in 0..CONTRAST_MAX_SAFE && contrastHash(contentHash))
        require(source=="legacy" || source=="workspace")
        require(contrastText(library,160) && path.size<=64 && path.all { contrastText(it,160) })
        require(members.size in 2..1000 && members.map { it.wordId }.toSet().size==members.size)
        require(choices.all { source=="workspace" && explicit } && choices.map { it.choiceId }.toSet().size==choices.size)
    }
    internal fun frozenCopy() = copy(path=path.toList(),members=members.toList(),choices=choices.map { it.frozenCopy() },memberProofs=memberProofs.toMap())
}
data class ContrastCatalog(val source: String, val contentRev: Long, val status: String,
    val groups: List<ContrastGroupSnapshot>, val unmappedCount: Int)

object ContrastCatalogCodec {
    /** Only call for a verified current-space catalog response or its protected same-space cache. */
    fun decode(catalog: JSONObject): ContrastCatalog {
        val source=cText(catalog,"source",20)
        require(source=="legacy" || source=="workspace")
        val rev=cLong(catalog,"contentRev",0,CONTRAST_MAX_SAFE)
        val status=cText(catalog,"status",80)
        val groupsRaw=catalog.getJSONArray("groups")
        if(status!="ready" && status!="ok") {
            // Keep no alternate source fallback. The caller can display unavailable/inactive without new practice.
            return ContrastCatalog(source,rev,status,emptyList(),catalog.optInt("unmappedCount",0))
        }
        val groups=List(groupsRaw.length()) { i ->
            val row=groupsRaw.getJSONObject(i)
            val g=row.getJSONObject("group")
            require(g.getString("source")==source)
            val members=g.getJSONArray("members")
            val path=g.getJSONArray("path")
            val proofRaw=row.optJSONObject("memberProofs")?:JSONObject()
            val proofs=proofRaw.keys().asSequence().mapNotNull { id ->
                (proofRaw.opt(id) as? String)?.takeIf { contrastHash(it) }?.let { id to it }
            }.toMap()
            val group=ContrastGroupSnapshot(cText(g,"groupGid",36),cLong(g,"contentRev",0,CONTRAST_MAX_SAFE),
                cText(g,"contentHash",64),source,cText(g,"library",160),
                List(path.length()) { index -> path.getString(index) },
                List(members.length()) { index ->
                    val m=members.getJSONObject(index)
                    ContrastMember(cText(m,"wordId",160),cText(m,"sourceItemId",160),cText(m,"word",1024),
                        cText(m,"meaning",16000),cText(m,"comparison",16000,true),cText(m,"collocation",16000,true),
                        if(m.isNull("example")) null else cText(m,"example",16000,true))
                },
                row.opt("explicit")==true,memberProofs=proofs)
            val questions=row.optJSONArray("questions") ?: JSONArray()
            // Malformed/unconfirmed choice does not disable valid compare/self-assess content.
            val choices=if(group.source=="workspace" && group.explicit)
                (0 until questions.length()).mapNotNull { n -> runCatching { ContrastChoice.fromTrustedRow(questions.getJSONObject(n),group) }.getOrNull() }
                    .groupBy { it.choiceId }.values.filter { it.size==1 }.map { it.single() } else emptyList()
            group.copy(choices=choices)
        }
        require(groups.map { it.groupGid }.toSet().size==groups.size)
        return ContrastCatalog(source,rev,status,groups,catalog.optInt("unmappedCount",0))
    }
}

enum class ContrastAssessment(val wire: String) { KNOWN("known"), UNSURE("unsure") }
enum class ContrastSaveResult { SAVED, ALREADY_SAVED, RETRY, CONFLICT }
data class ContrastCompletion(val owner: String,val gid: String,val payloadJson: String)
fun interface ContrastPracticePersistence {
    /** Durable atomic immutable row+outbox. Identical gid+payload repeats are idempotent. */
    fun save(completion: ContrastCompletion): ContrastSaveResult
}
/** A host recovering a previously persisted immutable pending completion must retry the exact same bytes. */
fun retryContrastCompletion(currentOwner:String?,frozen:ContrastCompletion,storage:ContrastPracticePersistence):ContrastSaveResult? {
    if(currentOwner!=frozen.owner||!contrastUuid(frozen.gid))return null
    return try { storage.save(frozen) } catch(_:Exception) { ContrastSaveResult.RETRY }
}
data class ContrastStoredSession(val owner: String,val gid: String,val payloadJson: String)
data class ContrastSessionSummary(val planCount:Int,val choiceAnswered:Int,val choiceCorrect:Int,val selfAssessed:Int) {
    val choiceRate: Double? get()=if(choiceAnswered==0)null else choiceCorrect.toDouble()/choiceAnswered
}
data class ContrastMistake(val source:String,val groupGid:String,val contentRev:Long,val correctId:String,val selectedId:String,
    val occurrences:Int,val latestFinishedAt:Long,val latestSnapshotJson:String, val canPractice:Boolean) {
    val latestSnapshot:JSONObject get()=JSONObject(latestSnapshotJson)
}

/** One frozen group/version at a time. New groups always create another controller/session UUID. */
class ContrastPracticeController(
    private val owner:String,
    group:ContrastGroupSnapshot,
    private val elapsed:()->Long,
    private val utcMillis:()->Long,
    private val uuid:()->String={UUID.randomUUID().toString()},
    val gid:String=uuid(),
) {
    private val group=group.frozenCopy()
    private val items=ArrayList<String>()
    private var itemBytes=0
    private var prompt:Prompt?=null
    private var elapsedAt:Long?=null
    private var completion:ContrastCompletion?=null
    private var committed=false
    private val memberIds=group.members.associateBy { it.wordId }
    private val choiceIds=group.choices.associateBy { it.choiceId }
    private sealed interface Prompt {
        data class Self(val wordId:String,var revealed:Boolean=false):Prompt
        data class Choice(val choiceId:String):Prompt
    }
    init { require(owner.isNotBlank() && contrastUuid(gid)) }

    fun groupSnapshot()=group.frozenCopy()
    @Synchronized fun matchesOwner(currentOwner:String?)=owner==currentOwner
    @Synchronized fun isFrozen()=completion!=null
    @Synchronized fun isCompleted()=committed
    @Synchronized fun itemCount()=items.size
    fun canAssess(wordId:String)=memberIds.containsKey(wordId)&&group.memberProofs[wordId]?.let(::contrastHash)==true

    private fun estimateItem(wordId:String,mode:String,correctId:String?,selectedId:String?,snapshot:JSONObject):Int =
        JSONObject().put("itemId","12345678-1234-4234-9234-000000000001").put("wordId",wordId).put("mode",mode)
            .put("correctId",correctId?:JSONObject.NULL).put("selectedId",selectedId?:JSONObject.NULL)
            .put("durationMs",CONTRAST_MAX_SAFE).put("snapshot",snapshot).toString().toByteArray(Charsets.UTF_8).size+1
    fun estimateSelf(wordId:String):Int {
        val m=memberIds.getValue(wordId);val proof=group.memberProofs[wordId]?:return 0
        val snapshot=scopeSnapshot(wordId).put("word",m.word).put("reveal",m.revealJson()).put("value","unsure").put("proof",proof)
        return estimateItem(wordId,"self-assessment",null,null,snapshot)
    }
    fun estimateChoice(choiceId:String):Int {
        val c=choiceIds.getValue(choiceId)
        return c.options.maxOf{estimateItem(c.correctId,"choice",c.correctId,it.wordId,c.frozenSnapshot())}
    }
    private val estimatedBytes by lazy {4096L+group.members.sumOf{estimateSelf(it.wordId).toLong()}+group.choices.sumOf{estimateChoice(it.choiceId).toLong()}}
    fun estimatedGroupBytes():Long=estimatedBytes
    fun needsSplit():Boolean=estimatedGroupBytes()>1_048_576L||group.members.count{canAssess(it.wordId)}+group.choices.size>1000
    @Synchronized fun fitsSelf(wordId:String):Boolean=estimateSelf(wordId)==0||items.size<1000&&itemBytes.toLong()+estimateSelf(wordId)+4096<=1_048_576L
    @Synchronized fun fitsChoice(choiceId:String):Boolean=items.size<1000&&itemBytes.toLong()+estimateChoice(choiceId)+4096<=1_048_576L
    @Synchronized fun browse() {
        prompt=null; elapsedAt=null // browsing and reveal-only never become items
    }
    @Synchronized fun beginSelf(wordId:String):ContrastMember {
        require(completion==null && items.size<1000)
        val member=memberIds.getValue(wordId)
        prompt=Prompt.Self(wordId); elapsedAt=elapsed()
        return member
    }
    @Synchronized fun reveal(wordId:String):ContrastMember? {
        val active=prompt as? Prompt.Self ?: return null
        if(active.wordId!=wordId || completion!=null)return null
        active.revealed=true
        return memberIds.getValue(wordId)
    }
    @Synchronized fun assess(wordId:String,value:ContrastAssessment):Boolean {
        val active=prompt as? Prompt.Self ?: return false
        if(active.wordId!=wordId || !active.revealed || completion!=null || items.size>=1000)return false
        val proof=group.memberProofs[wordId]?.takeIf(::contrastHash)?:return false
        val m=memberIds.getValue(wordId)
        val snapshot=scopeSnapshot(wordId).put("word",m.word).put("reveal",m.revealJson()).put("value",value.wire).put("proof",proof)
        if(!addItem(wordId,"self-assessment",null,null,snapshot))return false
        browse()
        return true
    }
    @Synchronized fun beginChoice(choiceId:String):ContrastChoice? {
        if(completion!=null || items.size>=1000)return null
        val choice=choiceIds[choiceId]?:return null
        prompt=Prompt.Choice(choiceId); elapsedAt=elapsed()
        return choice.frozenCopy()
    }
    @Synchronized fun choose(choiceId:String,selectedId:String?):Boolean {
        val active=prompt as? Prompt.Choice ?: return false
        if(active.choiceId!=choiceId || completion!=null || items.size>=1000)return false
        val choice=choiceIds[choiceId]?:return false
        if(selectedId!=null && choice.options.none { it.wordId==selectedId })return false
        if(!addItem(choice.correctId,"choice",choice.correctId,selectedId,choice.frozenSnapshot()))return false
        browse()
        return true
    }
    /** If background/back-to-app destroys timing continuity, keep the item time unknown. */
    @Synchronized fun markTimingUnknown() { elapsedAt=null }
    private fun scopeSnapshot(wordId:String)=JSONObject().put("wordId",wordId).put("source",group.source)
        .put("groupGid",group.groupGid).put("contentRev",group.contentRev).put("contentHash",group.contentHash)
    private fun addItem(wordId:String,mode:String,correctId:String?,selectedId:String?,snapshot:JSONObject):Boolean {
        val itemId=uuid().also { require(contrastUuid(it)) }
        require(items.none { JSONObject(it).getString("itemId")==itemId })
        val duration=elapsedAt?.let { start -> (elapsed()-start).takeIf { start>=0 && it in 0..CONTRAST_MAX_SAFE } }
        val item=JSONObject().put("itemId",itemId).put("wordId",wordId).put("mode",mode)
            .put("correctId",correctId ?: JSONObject.NULL).put("selectedId",selectedId ?: JSONObject.NULL)
            .put("durationMs",duration ?: JSONObject.NULL).put("snapshot",snapshot).toString()
        val size=item.toByteArray(Charsets.UTF_8).size+1
        if(itemBytes+size+4096>1_048_576)return false // leave the previously recorded items savable
        items.add(item); itemBytes+=size
        return true
    }
    @Synchronized fun summary():ContrastSessionSummary=ContrastPracticeStatistics.summarizeItems(items.map { JSONObject(it) })

    /**
     * Freeze once (same gid, payload, finishedAt and item IDs on retry). No rows if merely
     * read/revealed. A host must use the original owner partition for durable writes.
     */
    @Synchronized fun prepareCompletion(currentOwner:String?):ContrastCompletion? {
        if(currentOwner!=owner||items.isEmpty())return null
        completion?.let { return it }
        val finishedAt=utcMillis().also { require(it in 1..253402300799999L) }
        val payload=JSONObject().put("schemaVersion",1).put("finishedAt",finishedAt).put("source",group.source)
            .put("groupGid",group.groupGid).put("contentRev",group.contentRev).put("contentHash",group.contentHash)
            .put("items",JSONArray(items.map { JSONObject(it) }))
        require(payload.toString().toByteArray(Charsets.UTF_8).size<=1_048_576)
        completion=ContrastCompletion(owner,gid,payload.toString())
        browse()
        return completion
    }

    @Synchronized fun finish(currentOwner:String?,persistence:ContrastPracticePersistence):ContrastSaveResult? {
        if(currentOwner!=owner)return null
        val frozen=prepareCompletion(currentOwner)?:return null
        if(committed)return ContrastSaveResult.ALREADY_SAVED
        val result=try { persistence.save(frozen) } catch(_:Exception) { ContrastSaveResult.RETRY }
        acknowledge(frozen,result)
        return result
    }

    @Synchronized fun acknowledge(frozen:ContrastCompletion,result:ContrastSaveResult) {
        require(frozen==completion)
        if(result==ContrastSaveResult.SAVED || result==ContrastSaveResult.ALREADY_SAVED)committed=true
    }
}

object ContrastPracticeStatistics {
    internal fun summarizeItems(items:List<JSONObject>):ContrastSessionSummary {
        val choices=items.filter { it.optString("mode")=="choice" && !it.isNull("selectedId") }
        val self=items.count { it.optString("mode")=="self-assessment" &&
            it.optJSONObject("snapshot")?.optString("value") in listOf("known","unsure") }
        return ContrastSessionSummary(choices.size+self,choices.size,
            choices.count { it.getString("selectedId")==it.getString("correctId") },self)
    }
    fun summarize(payload:JSONObject):ContrastSessionSummary =
        if(payload.has("deletedAt"))ContrastSessionSummary(0,0,0,0)
        else summarizeItems((payload.getJSONArray("items")).let { a-> List(a.length()){a.getJSONObject(it)} })

    /** Directed confusions, partitioned by owner/source/group. Only active rows supplied by host; tombstones excluded. */
    fun mistakes(owner:String,activeGroups:List<ContrastGroupSnapshot>,sessions:List<ContrastStoredSession>):List<ContrastMistake> {
        data class Key(val source:String,val group:String,val correct:String,val selected:String)
        data class Acc(var count:Int,var finished:Long,var gid:String,var itemId:String,var rev:Long,var raw:String)
        val map=linkedMapOf<Key,Acc>()
        for(session in sessions.filter { it.owner==owner }.groupBy { it.gid }.values) {
            // An authoritative tombstone wins; conflicting duplicates cannot be safely reconstructed.
            val rawValues=session.distinctBy { it.payloadJson }
            if(rawValues.size!=1)continue
            val row=rawValues.single()
            val p=runCatching { JSONObject(row.payloadJson) }.getOrNull()?:continue
            if(p.has("deletedAt"))continue
            val items=p.optJSONArray("items")?:continue
            val source=p.optString("source"); val groupGid=p.optString("groupGid")
            if(source!="legacy" && source!="workspace" || !contrastUuid(groupGid))continue
            val finished=p.optLong("finishedAt",-1)
            val rev=p.optLong("contentRev",-1)
            if(finished<=0||rev<0)continue
            repeat(items.length()) { i ->
                val item=items.optJSONObject(i)?:return@repeat
                if(item.optString("mode")!="choice"||item.isNull("selectedId"))return@repeat
                val c=item.optString("correctId"); val s=item.optString("selectedId")
                if(c.isBlank()||s.isBlank()||c==s)return@repeat
                val snapshot=item.optJSONObject("snapshot")?:return@repeat
                val key=Key(source,groupGid,c,s)
                val itemId=item.optString("itemId")
                val prev=map[key]
                if(prev==null)map[key]=Acc(1,finished,row.gid,itemId,rev,snapshot.toString())
                else {
                    prev.count++
                    if(finished>prev.finished||finished==prev.finished&&(row.gid>prev.gid||row.gid==prev.gid&&itemId>prev.itemId)) {
                        prev.finished=finished;prev.gid=row.gid;prev.itemId=itemId;prev.rev=rev;prev.raw=snapshot.toString()
                    }
                }
            }
        }
        return map.entries.sortedWith(compareByDescending<Map.Entry<Key,Acc>>{it.value.count}.thenByDescending{it.value.finished}
            .thenBy{it.key.source}.thenBy{it.key.group}.thenBy{it.key.correct}.thenBy{it.key.selected}).map { (key,a) ->
            val active=activeGroups.firstOrNull { it.source==key.source && it.groupGid==key.group }
            val ids=active?.members?.map { it.wordId }.orEmpty().toSet()
            val canPractice=key.correct in ids && key.selected in ids &&
                active?.choices?.any { it.correctId==key.correct && it.options.any { option->option.wordId==key.selected } }==true
            ContrastMistake(key.source,key.group,a.rev,key.correct,key.selected,a.count,a.finished,a.raw,canPractice)
        }
    }
}

private const val CONTRAST_MAX_SAFE=9_007_199_254_740_991L
private fun contrastText(s:String,max:Int,empty:Boolean=false)=s.length<=max&&(empty||s.isNotBlank())
private fun contrastHash(s:String)=s.length==64&&s.all { it in '0'..'9'||it in 'a'..'f' }
private fun contrastUuid(s:String)=s.length==36&&runCatching {
    UUID.fromString(s).toString().equals(s,true)&&s!="00000000-0000-0000-0000-000000000000"
}.getOrDefault(false)
private fun cText(o:JSONObject,key:String,max:Int,empty:Boolean=false):String =
    (o.get(key) as? String)?.also { require(contrastText(it,max,empty)) }?:error("Invalid field: $key")
private fun cLong(o:JSONObject,key:String,min:Long,max:Long):Long =
    BigDecimal((o.get(key) as? Number ?: error("Invalid field: $key")).toString()).longValueExact().also { require(it in min..max) }
