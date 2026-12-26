package com.lytree.qbank.engine

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

enum class StudyExportTemplate(val code:String,val label:String,val version:String?) {
    REDO("redo-paper","错题重做卷","study-redo-v1"),
    REVIEW("review-book","错题复盘册","study-redo-v1"),
    FOLD("fold-memorization","A4 对折默写纸","study-fold-v1"), // requires explicit version capability
}
data class StudyHistoricalRef(
    val recordGid:String,val recordRev:Int,val position:Int,val questionGid:String,
    val contentRev:Int,val snapshotFingerprint:String,val useCurrentIfMissing:Boolean=false,
) {
    init {
        require(recordGid.isNotBlank()&&recordGid.length<=256&&recordRev>0&&position in 0..9999&&
            questionGid.isNotBlank()&&questionGid.length<=256&&contentRev>=0&&
            snapshotFingerprint.length==64&&snapshotFingerprint.all{it in '0'..'9'||it in 'a'..'f'||it in 'A'..'F'})
    }
    val key:String get()=JSONObject().put("recordGid",recordGid).put("position",position).toString()
    fun json()=JSONObject().put("recordGid",recordGid).put("recordRev",recordRev).put("position",position)
        .put("questionGid",questionGid).put("contentRev",contentRev).put("snapshotFingerprint",snapshotFingerprint)
        .put("useCurrentIfMissing",useCurrentIfMissing)
}
data class StudyFoldRef(val source:String,val groupGid:String,val contentRev:Long,val contentHash:String,val wordId:String) {
    init {
        require(source in listOf("legacy","workspace")&&studyExportUuid(groupGid)&&contentRev in 0..9_007_199_254_740_991L&&
            contentHash.length==64&&contentHash.all{it in '0'..'9'||it in 'a'..'f'}&&wordId.isNotBlank()&&wordId.length<=160)
    }
    val key:String get()=JSONObject().put("source",source).put("groupGid",groupGid).put("wordId",wordId).toString()
    fun json()=JSONObject().put("source",source).put("groupGid",groupGid).put("contentRev",contentRev)
        .put("contentHash",contentHash).put("wordId",wordId)
}
data class StudyExportCandidate(val key:String,val label:String,val historical:StudyHistoricalRef?,
    val currentFallback:StudyHistoricalRef?=null,val word:StudyFoldRef?=null) {
    init {
        require(key.isNotBlank()&&label.isNotBlank())
        word?.let{require(it.key==key&&historical==null&&currentFallback==null)}
        historical?.let { require(!it.useCurrentIfMissing&&it.key==key) }
        currentFallback?.let { require(it.useCurrentIfMissing&&it.key==key) }
        if(historical!=null&&currentFallback!=null)require(historical.questionGid==currentFallback.questionGid&&historical.recordRev==currentFallback.recordRev)
    }
    companion object {
        fun occurrence(recordGid:String,position:Int)=JSONObject().put("recordGid",recordGid).put("position",position).toString()
    }
}
data class StudyExportIssue(val index:Int,val code:String,val label:String?=null)
data class StudyExportPreflight(val ready:Boolean,val issues:List<StudyExportIssue>,val itemCount:Int,
    val template:String,val templateVersion:String)
data class StudyExportJob(val jobId:String,val template:String,val templateVersion:String,val status:String,
    val createdAt:Long,val expiresAt:Long,val pageCount:Int?,val errorCode:String?,val replayed:Boolean) {
    val running get()=status in listOf("queued","rendering")
    val ready get()=status=="ready"
}
class StudyExportFailure(val code:String,val httpStatus:Int?=null,val issues:List<StudyExportIssue> = emptyList()):Exception(code)

/** Authenticated transport; paths must be fixed same-origin by concrete implementation. */
interface StudyExportTransport {
    suspend fun capabilities():JSONObject
    suspend fun preflight(body:String):StudyExportPreflight
    suspend fun submit(body:String,idempotencyKey:String):StudyExportJob
    suspend fun status(jobId:String):StudyExportJob
    suspend fun cancel(jobId:String):StudyExportJob
    suspend fun pdf(jobId:String):File
    suspend fun pageSvg(jobId:String,page:Int):ByteArray
}

/** Host local persistence only; never sync request selection, job ID or PDF as learning entities. */
interface StudyExportDraftStorage {
    fun load(owner:String,draftId:String):String?
    fun save(owner:String,draftId:String,draftJson:String):Boolean
}
data class StudyExportDraft(
    val template:StudyExportTemplate,
    val selected:List<String>,
    val fallbacks:Set<String>,
    val frozenBody:String?=null,
    val idempotencyKey:String?=null,
    val jobId:String?=null,
) {
    init {
        require(selected.size<=1000&&selected.distinct().size==selected.size&&fallbacks.all{it in selected})
        require((frozenBody==null)==(idempotencyKey==null))
        if(jobId!=null)require(studyExportUuid(jobId)&&frozenBody!=null)
        if(idempotencyKey!=null)require(idempotencyKey.isNotBlank()&&idempotencyKey.length<=200)
    }
    val locked get()=frozenBody!=null
    fun encode()=JSONObject().put("schemaVersion",1).put("template",template.code).put("selected",JSONArray(selected))
        .put("fallbacks",JSONArray(fallbacks.toList())).put("frozenBody",frozenBody?:JSONObject.NULL)
        .put("idempotencyKey",idempotencyKey?:JSONObject.NULL).put("jobId",jobId?:JSONObject.NULL).toString()
    companion object {
        fun decode(raw:String):StudyExportDraft {
            val p=JSONObject(raw);require(p.getInt("schemaVersion")==1)
            fun strings(k:String):List<String> { val a=p.getJSONArray(k);return List(a.length()){a.getString(it)} }
            val template=StudyExportTemplate.entries.single { it.code==p.getString("template") }
            val frozen=if(p.isNull("frozenBody"))null else p.getString("frozenBody")
            if(frozen!=null) {
                val body=JSONObject(frozen)
                require(body.getString("template")==template.code&&body.getString("templateVersion")==template.version)
                require(body.getJSONArray("refs").length() in 1..1000 && frozen.toByteArray(Charsets.UTF_8).size<=512*1024)
            }
            return StudyExportDraft(template,strings("selected"),strings("fallbacks").toSet(),frozen,
                if(p.isNull("idempotencyKey"))null else p.getString("idempotencyKey"),
                if(p.isNull("jobId"))null else p.getString("jobId"))
        }
    }
}

/**
 * Offline selection and immutable submission state; caller serializes UI actions on Main.
 * Always confirm owner before/after I/O. A lost create receipt replays the exact persisted body/key;
 * changing selected refs or fallback explicitly invalidates only a not-yet-submitted preflight.
 */
class StudyExportController(
    private val owner:String,
    private val draftId:String,
    candidates:List<StudyExportCandidate>,
    private val storage:StudyExportDraftStorage,
    private val transport:StudyExportTransport,
    private val currentOwner:()->String?,
    private val key:()->String={UUID.randomUUID().toString()},
    private val now:()->Long=System::currentTimeMillis,
) {
    private val byKey=candidates.associateBy { it.key }
    private val mutex=Mutex()
    private var state=storage.load(owner,draftId)?.let(StudyExportDraft::decode)
        ?:StudyExportDraft(StudyExportTemplate.REDO,emptyList(),emptySet())
    private var checkedBody:String?=null
    var preflight:StudyExportPreflight?=null;private set
    var job:StudyExportJob?=null;private set
    var supported:Boolean?=null;private set
    private var supportedTemplates: Set<StudyExportTemplate> = emptySet()
    init { require(owner.isNotBlank()&&draftId.isNotBlank()&&byKey.size==candidates.size) }

    fun ownerCurrent()=currentOwner()==owner
    private fun compatible(candidate:StudyExportCandidate,template:StudyExportTemplate)=
        if(template==StudyExportTemplate.FOLD)candidate.word!=null else candidate.word==null
    fun candidates()=byKey.values.filter{compatible(it,state.template)}
    fun templateAvailable(template:StudyExportTemplate):Boolean = byKey.values.any{compatible(it,template)} &&
        (if(template==StudyExportTemplate.FOLD)template in supportedTemplates else supported!=true||template in supportedTemplates)
    fun draft()=state.copy(selected=state.selected.toList(),fallbacks=state.fallbacks.toSet())
    private fun active(){if(!ownerCurrent())throw CancellationException("Study export owner changed")}
    private fun replace(next:StudyExportDraft) {
        active()
        if(!storage.save(owner,draftId,next.encode()))throw StudyExportFailure("LOCAL_DRAFT_SAVE_FAILED")
        state=next
    }
    private fun editable(next:StudyExportDraft) {
        active();require(!state.locked)
        replace(next)
        checkedBody=null;preflight=null;job=null
    }

    fun select(template:StudyExportTemplate) {
        if(!templateAvailable(template))throw StudyExportFailure("TEMPLATE_NOT_READY")
        val selected=state.selected.filter{byKey[it]?.let{c->compatible(c,template)}==true}
        editable(state.copy(template=template,selected=selected,fallbacks=state.fallbacks.intersect(selected.toSet())))
    }
    fun toggle(occurrenceKey:String) {
        require(byKey[occurrenceKey]?.let{compatible(it,state.template)}==true)
        val selected=if(occurrenceKey in state.selected)state.selected.filter{it!=occurrenceKey}else state.selected+occurrenceKey
        editable(state.copy(selected=selected,fallbacks=state.fallbacks.intersect(selected.toSet())))
    }
    /** The UI must ask explicitly before passing true; never silently set fallback. */
    fun allowCurrent(occurrenceKey:String,allowed:Boolean) {
        require(occurrenceKey in state.selected&&byKey.getValue(occurrenceKey).currentFallback!=null)
        editable(state.copy(fallbacks=if(allowed)state.fallbacks+occurrenceKey else state.fallbacks-occurrenceKey))
    }
    private fun body():Pair<String?,List<StudyExportIssue>> {
        val issues=ArrayList<StudyExportIssue>()
        val refs=JSONArray()
        if(state.selected.isEmpty())issues.add(StudyExportIssue(-1,"EMPTY_SELECTION"))
        state.selected.forEachIndexed { i,k->
            val candidate=byKey[k]
            val ref=if(state.template==StudyExportTemplate.FOLD)candidate?.word?.json()
                else (if(k in state.fallbacks)candidate?.currentFallback else candidate?.historical)?.json()
            if(candidate==null)issues.add(StudyExportIssue(i,"REFERENCE_UNAVAILABLE"))
            else if(ref==null)issues.add(StudyExportIssue(i,if(state.template==StudyExportTemplate.FOLD)"REFERENCE_UNAVAILABLE"else "SNAPSHOT_UNAVAILABLE",candidate.label))
            else refs.put(ref)
        }
        val version=state.template.version
        if(version==null)issues.add(StudyExportIssue(-1,"TEMPLATE_NOT_READY"))
        if(issues.isNotEmpty())return null to issues
        val body=JSONObject().put("template",state.template.code).put("templateVersion",version).put("refs",refs)
            .put("options",JSONObject().put("includePersonalNotes",false)).toString()
        if(body.toByteArray(Charsets.UTF_8).size>512*1024)return null to listOf(StudyExportIssue(-1,"VALIDATION_FAILED"))
        return body to emptyList()
    }
    suspend fun checkCapability():Boolean=mutex.withLock { capability() }
    private suspend fun capability():Boolean {
        active();val raw=transport.capabilities();active()
        val features=raw.optJSONObject("studyFeatures")
        supported=features?.opt("studyExports")==true
        val versions=features?.optJSONObject("studyExportTemplates")
        val advertised=features?.optJSONArray("studyExportTemplates")?.let{a->(0 until a.length()).map{a.optString(it)}.toSet()}
        supportedTemplates=if(supported==true)StudyExportTemplate.entries.filter { t->
            if(advertised!=null)t.code in advertised
            else if(t==StudyExportTemplate.FOLD)versions?.optString(t.code)==t.version||features?.opt("studyExportFold")==true
            else versions==null||versions.optString(t.code)==t.version
        }.toSet()else emptySet()
        return supported==true
    }
    private suspend fun requireSupported() {
        if(!capability())throw StudyExportFailure("FEATURE_DISABLED")
        if(state.template !in supportedTemplates)throw StudyExportFailure("TEMPLATE_NOT_READY")
    }

    suspend fun runPreflight():StudyExportPreflight=mutex.withLock {
        active();require(!state.locked)
        val (body,localIssues)=body()
        if(body==null) {
            return@withLock StudyExportPreflight(false,localIssues,state.selected.size,state.template.code,state.template.version.orEmpty())
                .also{preflight=it;checkedBody=null}
        }
        requireSupported()
        val result=transport.preflight(body)
        active()
        validatePreflight(result,body)
        preflight=result
        checkedBody=if(result.ready&&result.issues.isEmpty())body else null
        result
    }

    suspend fun submit():StudyExportJob=mutex.withLock {
        active();requireSupported()
        if(state.jobId!=null)return@withLock readCurrent()
        if(state.frozenBody==null) {
            val (body,_)=body()
            if(body==null||body!=checkedBody||preflight?.ready!=true)throw StudyExportFailure("PRECHECK_REQUIRED")
            replace(state.copy(frozenBody=body,idempotencyKey=key()))
        }
        val frozen=state.frozenBody!!
        val receipt=try{transport.submit(frozen,state.idempotencyKey!!)}catch(e:StudyExportFailure){
            active()
            if(e.httpStatus==422&&e.code=="PRECHECK_FAILED"){
                // Definitive no-creation response: selection can now be corrected.
                replace(state.copy(frozenBody=null,idempotencyKey=null,jobId=null))
                checkedBody=null
                preflight=StudyExportPreflight(false,e.issues,state.selected.size,state.template.code,state.template.version.orEmpty())
            }
            throw e
        }
        active();validateJob(receipt)
        // If this commit fails the old frozen body/key is still recoverable on next attempt.
        replace(state.copy(jobId=receipt.jobId))
        job=receipt
        receipt
    }

    suspend fun refresh():StudyExportJob=mutex.withLock { active();requireSupported();readCurrent() }
    private suspend fun readCurrent():StudyExportJob {
        val id=state.jobId?:throw StudyExportFailure("NO_JOB")
        val latest=transport.status(id)
        active();validateJob(latest)
        require(latest.jobId==id)
        job=latest;return latest
    }
    suspend fun cancel():StudyExportJob=mutex.withLock {
        active();requireSupported()
        val id=state.jobId?:throw StudyExportFailure("NO_JOB")
        val latest=transport.cancel(id)
        active();validateJob(latest)
        require(latest.jobId==id)
        job=latest;latest
    }
    /** Only explicit reset of a terminal server job may release a previously submitted draft. */
    fun resetTerminal() {
        active()
        require(state.jobId!=null&&job?.status in listOf("failed","cancelled","expired","ready"))
        replace(state.copy(frozenBody=null,idempotencyKey=null,jobId=null))
        job=null;checkedBody=null;preflight=null
    }
    suspend fun downloadPdf():File=mutex.withLock {
        active();requireSupported()
        val latest=readCurrent()
        if(!latest.ready||latest.expiresAt<=now())throw StudyExportFailure("EXPORT_NOT_READY")
        val file=transport.pdf(latest.jobId)
        if(!ownerCurrent()) {
            // Concrete transport uses private per-owner cache; no file handed to a different account.
            throw CancellationException("Study export owner changed")
        }
        if(latest.expiresAt<=now())throw StudyExportFailure("EXPORT_EXPIRED")
        file
    }
    suspend fun pageSvg(page:Int):ByteArray=mutex.withLock {
        active();requireSupported()
        val latest=readCurrent()
        if(!latest.ready||latest.expiresAt<=now()||page !in 1..(latest.pageCount?:0))throw StudyExportFailure("EXPORT_NOT_READY")
        val bytes=transport.pageSvg(latest.jobId,page)
        active()
        if(latest.expiresAt<=now())throw StudyExportFailure("EXPORT_EXPIRED")
        bytes
    }

    private fun validatePreflight(p:StudyExportPreflight,body:String) {
        val refs=JSONObject(body).getJSONArray("refs")
        require(p.template==state.template.code&&p.templateVersion==state.template.version&&p.itemCount==refs.length())
        require(p.issues.all{it.index in -1 until p.itemCount}&&(!p.ready||p.issues.isEmpty()))
    }
    private fun validateJob(j:StudyExportJob) {
        require(studyExportUuid(j.jobId)&&j.template==state.template.code&&j.templateVersion==state.template.version&&
            j.status in listOf("queued","rendering","ready","failed","cancelled","expired")&&j.createdAt>=0&&j.expiresAt>j.createdAt)
        if(j.ready)require(j.pageCount!=null&&j.pageCount in 1..10000)
    }
}
internal fun studyExportUuid(gid:String):Boolean=gid.length==36&&runCatching {
    UUID.fromString(gid).toString().equals(gid,true)&&gid!="00000000-0000-0000-0000-000000000000"
}.getOrDefault(false)
