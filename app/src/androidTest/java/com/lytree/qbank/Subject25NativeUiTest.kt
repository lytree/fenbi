package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import androidx.recyclerview.widget.RecyclerView
import androidx.viewpager2.widget.ViewPager2
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.RecordSyncCoordinator
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.databinding.ItemOptionBinding
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.QuestionReviewActivity
import com.lytree.qbank.ui.ReportActivity
import com.lytree.qbank.ui.exam.QuestionPagerAdapter
import com.lytree.qbank.ui.paper.PaperDetailActivity
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Same published design cases, actual native widgets, actual persisted submissions and report/review.
 * The downloaded-source path requires the dedicated synthetic loopback center and an empty QA app.
 * Fallback locally seeds content only. Neither path seeds answers, marks or grading results.
 * Essay specialized and strict mathematical photo/formula receipt paths require separate tests.
 */
@RunWith(AndroidJUnit4::class)
class Subject25NativeUiTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val device = UiDevice.getInstance(inst)
    private val args = InstrumentationRegistry.getArguments()

    private fun sha(raw: ByteArray) = MessageDigest.getInstance("SHA-256").digest(raw).joinToString("") { "%02x".format(it) }
    private fun array(a: JSONArray) = (0 until a.length()).map { a.getJSONObject(it) }
    private fun views(v: View): List<View> = listOf(v) + if (v is ViewGroup) (0 until v.childCount).flatMap { views(v.getChildAt(it)) } else emptyList()
    private fun jsonEqual(expected: Any?, actual: Any?) {
        when (expected) {
            is JSONObject -> {
                assertTrue("expected JSON object, got $actual", actual is JSONObject)
                actual as JSONObject
                assertEquals(expected.keys().asSequence().toSet(), actual.keys().asSequence().toSet())
                expected.keys().forEach { jsonEqual(expected.get(it), actual.get(it)) }
            }
            is JSONArray -> {
                assertTrue(actual is JSONArray); actual as JSONArray
                assertEquals(expected.length(), actual.length())
                for (i in 0 until expected.length()) jsonEqual(expected.get(i), actual.get(i))
            }
            is Number -> { assertTrue(actual is Number); assertEquals(expected.toDouble(), (actual as Number).toDouble(), 0.0) }
            else -> assertEquals(expected, actual)
        }
    }

    @Test fun publishedDesignSamplesActualNativeAnswerSubmitReview() {
        assumeTrue(ctx.packageName == "com.lytree.qbank.bankqa" && args.getString("subject25Qa") == "true")
        require(CloudSync.savedIdentity(ctx) == null) { "QA app must not contain an existing account" }
        val raw = inst.context.assets.open("fenbi-subject-samples.json").use { it.readBytes() }
        val samples = array(JSONObject(raw.toString(Charsets.UTF_8)).getJSONArray("samples"))
        val ids = (1..13).map { "A%02d".format(it) }.toSet() + (1..12).map { "B%02d".format(it) }.toSet()
        require(samples.size == 25 && samples.map { it.getString("id") }.toSet() == ids)
        val groups = samples.groupBy { it.getString("profile") }
        require(groups.mapValues { it.value.size } == mapOf("SHENLUN" to 6, "CHINESE" to 6, "MATH" to 6, "ENGLISH" to 7))
        val run = System.currentTimeMillis().toString()
        val dir = File(ctx.getExternalFilesDir(null), "subject25-native-$run")
        require(dir.mkdirs())
        val db = QBankDb.get(ctx)
        val downloaded = args.getString("subject25Base") != null
        val source = if (downloaded) "actual_published_center_download" else "local_content_seed_only"
        // Require a clean QA database for downloaded runs; do not merge with unknown cached content.
        if (downloaded) {
            val w = db.readableDatabase
            listOf("papers", "questions", "records").forEach { table ->
                w.rawQuery("SELECT COUNT(*) FROM $table", null).use { assertTrue(it.moveToFirst()); assertEquals("clean QA $table", 0, it.getInt(0)) }
            }
        }
        val prefs = ctx.getSharedPreferences("exam_prefs", Context.MODE_PRIVATE)
        val prefKeys = listOf("multi_browse", "review_multi_browse", "auto_next", "tablet_split_seen")
        val previous = prefKeys.associateWith { prefs.all[it] }
        val results = JSONArray()
        val report = JSONObject().put("fixtureSha256",sha(raw)).put("source",source).put("package",ctx.packageName)
            .put("explicitLimitations",JSONArray(listOf("native ordinary full-paper lane; separate specialized essay/strict mathematical receipt paths are not implied; server receipt is verified separately for downloaded mode")))
            .put("results", results)
        val localPaperIds = ArrayList<Long>()
        val localQuestionIds = ArrayList<Long>()
        fun saveReport() = File(dir, "result.json").writeText(report.toString(2), Charsets.UTF_8)
        try {
            prefs.edit().putBoolean("multi_browse", false).putBoolean("review_multi_browse", false)
                .putBoolean("auto_next", false).putBoolean("tablet_split_seen", true).commit()
            val papers = if (downloaded) downloadPapers(db, groups.keys) else seedPapers(db, groups, localPaperIds, localQuestionIds)
            for ((profile, group) in groups) {
                val paper = requireNotNull(papers[profile])
                assertEquals(profile,paper.profile.code)
                assertEquals(group.size,paper.questions.size)
                // Read the actual installed questions in paper order, not the imported fixture order.
                val byId = group.associateBy { it.getString("id") }
                val paperSamples = paper.questions.map { q ->
                    val id = Regex("【([AB]\\d{2})】").find(q.stem)?.groupValues?.get(1)
                    val expected = requireNotNull(byId[requireNotNull(id)]) { "wrong downloaded question: ${q.stem.take(80)}" }
                    assertEquals(expected.getString("stem"),q.stem)
                    assertEquals(expected.getString("material"),q.material)
                    assertEquals(QuestionType.parse(expected.getString("type")),q.type)
                    assertEquals(expected.getDouble("score"),q.score,0.0)
                    if (downloaded) { assertEquals("subject-$id", q.gid); verifyEvidenceSpec(expected,q.material,q.gradingJson) }
                    assertEquals(expected.getString("reference"),q.answer)
                    val spec = expected.getJSONObject("responseSpec")
                    val actualSpec = JSONObject(q.responseJson)
                    spec.keys().forEach { key -> jsonEqual(spec.get(key), actualSpec.get(key)) }
                    expected
                }
                val rows = paperSamples.map { s ->
                    JSONObject().put("id",s.getString("id")).put("profile",profile).put("paperId",paper.id)
                        .put("input",false).put("submitted",false).put("review",false).put("pass",false).also { results.put(it) }
                }
                try {
                    inst.startActivitySync(Intent(ctx,PaperDetailActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        .putExtra(PaperDetailActivity.EXTRA_PAPER_ID,paper.id).putExtra(PaperDetailActivity.EXTRA_PAPER_NAME,paper.name))
                    UiTestSync.awaitActivity(PaperDetailActivity::class.java,"实际试卷详情 $profile")
                    clickId("btnStart")
                    val exam = UiTestSync.awaitActivity(ExamActivity::class.java,"真实开卷 $profile") { it.intent.getLongExtra(ExamActivity.EXTRA_PAPER_ID,-1)==paper.id }
                    for ((i,s) in paperSamples.withIndex()) {
                        val row=rows[i]
                        try {
                            val card = card(exam.findViewById(R.id.pager), i)
                            val sampleId=s.getString("id")
                            UiTestSync.main { scrollTo(card); assertCardMarker(card,sampleId); assertEvidenceHidden(card) }
                            answer(card, s, paper.questions[i].id)
                            row.put("input",true).put("evidenceHiddenDuringAnswer",true)
                            shot(dir, "$sampleId-answer.png")
                        } catch(e: Exception) { row.put("error",e.toString().take(800)); saveReport() }
                        catch(e: AssertionError) { row.put("error",e.toString().take(800)); saveReport() }
                    }
                    // Real answer-card + submit widgets. Opening confirmation does not itself freeze.
                    clickId("btnCard")
                    clickId("btnSubmit")
                    UiTestSync.visible(UiSelector().text("确认交卷"),"确认交卷弹窗 $profile")
                    val confirm = listOf("交卷","仍然交卷").map { device.findObject(UiSelector().text(it).clickable(true)) }
                    UiTestSync.await("真实交卷确认按钮 $profile") { confirm.any { it.exists() } }
                    assertTrue(confirm.first{it.exists()}.click())
                    val reportActivity=UiTestSync.awaitActivity(ReportActivity::class.java,"真实提交报告 $profile")
                    val rid=reportActivity.intent.getLongExtra(ReportActivity.EXTRA_RECORD_ID,0L)
                    assertTrue(rid>0)
                    DbWrites.flush()
                    val record=requireNotNull(db.getRecord(rid))
                    assertEquals(QBankDb.STATUS_DONE,record.status)
                    assertEquals(paper.id,record.paperId)
                    assertEquals(paperSamples.size,record.results.size)
                    for ((i,s) in paperSamples.withIndex()) {
                        val row=rows[i]
                        try {
                            val r=record.results.single { it.question.id==paper.questions[i].id }
                            assertResult(s,r)
                            row.put("submitted",true).put("recordId",rid).put("userAnswer",r.userAnswer)
                                .put("earned",r.earned).put("correct",r.correct).put("pendingReview",r.pendingReview)
                                .put("answerState",r.answerState?.toEnvelopeJson())
                        } catch(e: Exception) { row.put("recordError",e.toString().take(800)) }
                        catch(e: AssertionError) { row.put("recordError",e.toString().take(800)) }
                    }
                    if(downloaded){
                        try {
                            verifyCenterReceipt(db,rid,record.results,rows)
                        } catch(e:Exception){ rows.forEach{it.put("centerReceiptError",e.toString().take(800))} }
                        catch(e:AssertionError){rows.forEach{it.put("centerReceiptError",e.toString().take(800))}}
                    }
                    shot(dir,"$profile-report.png")
                    // Open the actual report's all-question analysis action.
                    val all=UiTestSync.main { reportActivity.findViewById<View>(R.id.btnAllAnalysis).also {scrollTo(it)} }
                    UiTestSync.main { assertTrue(all.performClick()) }
                    val review=UiTestSync.awaitActivity(QuestionReviewActivity::class.java,"实际全部解析 $profile") { it.intent.getLongExtra(QuestionReviewActivity.EXTRA_RECORD_ID,0L)==rid }
                    for ((i,s) in paperSamples.withIndex()) {
                        val row=rows[i]
                        try {
                            val card=card(review.findViewById(R.id.pager),i)
                            val opts=card.findViewById<View>(R.id.optionsBox)
                            UiTestSync.main {
                                scrollTo(opts); assertCardMarker(card,s.getString("id"))
                                assertTrue("复盘答案文本不可编辑",views(opts).filterIsInstance<EditText>().all{it.keyListener==null})
                                assertTrue("复盘选项不可修改",views(opts).filter { it.tag is ItemOptionBinding }.none{it.isClickable})
                            }
                            shot(dir,"${s.getString("id")}-review.png")
                            if(downloaded && s.has("reviewEvidence")){
                                verifyEvidenceReview(card,s,dir)
                                row.put("reviewEvidence",true)
                            }
                            row.put("review",true)
                        } catch(e: Exception) { row.put("reviewError",e.toString().take(800)) }
                        catch(e: AssertionError) { row.put("reviewError",e.toString().take(800)) }
                        row.put("pass",row.getBoolean("input")&&row.getBoolean("submitted")&&row.getBoolean("review")&&(!downloaded||row.optBoolean("centerReceipt")))
                        saveReport()
                    }
                } catch(e: Exception) { rows.forEach{it.put("paperError",e.toString().take(800))} }
                catch(e: AssertionError) { rows.forEach{it.put("paperError",e.toString().take(800))} }
                finally {
                    UiTestSync.finishMatching { it is ExamActivity || it is ReportActivity || it is QuestionReviewActivity || it is PaperDetailActivity }
                    saveReport()
                }
            }
        } finally {
            UiTestSync.finishMatching { it is ExamActivity || it is ReportActivity || it is QuestionReviewActivity || it is PaperDetailActivity }
            DbWrites.flush()
            if (!downloaded) {
                val w=db.writableDatabase
                localPaperIds.forEach { pid ->
                    val recordIds=w.rawQuery("SELECT id FROM records WHERE paper_id=?",arrayOf(pid.toString())).use { c->generateSequence{if(c.moveToNext())c.getLong(0) else null}.toList() }
                    recordIds.forEach { db.deleteRecord(it) }
                    w.execSQL("DELETE FROM exam_progress WHERE paper_id=?",arrayOf(pid))
                    w.execSQL("DELETE FROM paper_questions WHERE paper_id=?",arrayOf(pid))
                    w.execSQL("DELETE FROM papers WHERE id=?",arrayOf(pid))
                }
                localQuestionIds.forEach { w.execSQL("DELETE FROM questions WHERE id=?",arrayOf(it)) }
            }
            if (downloaded) CloudSync.clear(ctx)
            val editor=prefs.edit()
            previous.forEach { (k,v)->if(v is Boolean) editor.putBoolean(k,v) else editor.remove(k) }; editor.commit()
            QBankDb.closeInstance()
            report.put("passed",array(results).count{it.optBoolean("pass")}).put("total",results.length())
            saveReport()
        }
        assertEquals("25 actual native evidence rows",25,results.length())
        assertEquals("Failed design IDs: "+array(results).filterNot{it.optBoolean("pass")},25,array(results).count{it.optBoolean("pass")})
    }

    private fun verifyCenterReceipt(db:QBankDb,rid:Long,local:List<AnswerResult>,rows:List<JSONObject>){
        val session=requireNotNull(CloudSync.load(ctx))
        require(session.accountId=="qa-subject-owner")
        // Normal native outbox (not HTTP fabrication); then GET the immutable snapshot from the same center.
        val sync=runBlocking { withTimeout(90000){RecordSyncCoordinator.sync(ctx,session,pushOnly=true)} }
        assertTrue("normal record sync errors: ${sync.errors}",sync.errors.isEmpty());assertEquals(0,sync.conflicts)
        val gid=requireNotNull(db.gidOf("record",rid));require(gid.matches(Regex("^[a-zA-Z0-9_-]{1,100}$")))
        val conn=URL(session.baseUrl+"/v1/records/"+gid+"?snapshotOnly=true").openConnection() as HttpURLConnection
        conn.setRequestProperty("Authorization","Bearer "+session.token)
        conn.connectTimeout=8000;conn.readTimeout=12000;conn.instanceFollowRedirects=false
        val data=try{assertEquals(200,conn.responseCode);JSONObject(conn.inputStream.bufferedReader().use{it.readText()})}finally{conn.disconnect()}
        assertEquals("done",data.getString("status"))
        val remote=array(data.getJSONArray("answers"));assertEquals(local.size,remote.size)
        for(r in local){
            val row=rows.single{"subject-"+it.getString("id")==r.question.gid}
            val candidate=remote.single{it.getString("questionGid")==r.question.gid}
            assertEquals(r.question.stem,candidate.getString("stem"))
            assertEquals(r.userAnswer,candidate.getString("userAnswer"))
            assertEquals(r.correct,candidate.getBoolean("correct"))
            assertEquals(r.pendingReview,candidate.getBoolean("pendingReview"))
            assertEquals(r.earned,candidate.getDouble("earned"),0.0001)
            assertTrue("strict remote history must preserve snapshot",candidate.getBoolean("snapshotAvailable"))
            row.put("centerReceipt",true).put("serverRecordGid",gid).put("snapshotAvailable",true)
        }
    }
    private fun verifyEvidenceSpec(s:JSONObject,material:String,grading:String){
        if(!s.has("reviewEvidence"))return
        val expected=s.getJSONObject("reviewEvidence")
        val actual=JSONObject(grading).getJSONObject("materialEvidence")
        val quote=expected.getString("quote")
        assertEquals("linked",actual.getString("state"));assertEquals(1,actual.getInt("version"))
        assertEquals(sha(material.toByteArray(Charsets.UTF_8)),actual.getString("materialSha256"))
        assertEquals(quote,actual.getString("quote"))
        assertEquals(quote,material.substring(actual.getInt("start"),actual.getInt("end")))
    }
    private fun assertCardMarker(card:View,id:String){
        assertTrue("actual native card renders $id",views(card).filterIsInstance<TextView>().any{it.text?.contains("【$id】")==true})
    }
    private fun evidenceButton(card:View):View?{
        val id=ctx.resources.getIdentifier("btnMaterialEvidence","id",ctx.packageName)
        return if(id==0)null else card.findViewById(id)
    }
    private fun assertEvidenceHidden(card:View){
        assertTrue("author evidence cannot be visible in active answer UI",evidenceButton(card)?.isShown!=true)
    }
    private fun verifyEvidenceReview(card:View,s:JSONObject,dir:File){
        val quote=s.getJSONObject("reviewEvidence").getString("quote")
        UiTestSync.main {
            val button=requireNotNull(evidenceButton(card))
            assertTrue("linked evidence visible in actual historical review",button.isShown)
            scrollTo(button);assertTrue(button.performClick())
        }
        UiTestSync.visible(UiSelector().text("材料原文 · 标注位置"),"历史依据定位")
        UiTestSync.visible(UiSelector().textContains(quote),"标注原文")
        shot(dir,"${s.getString("id")}-evidence.png")
        device.pressBack()
        UiTestSync.await("依据弹窗关闭"){!device.findObject(UiSelector().text("材料原文 · 标注位置")).exists()}
    }

    private fun downloadPapers(db:QBankDb, profiles:Set<String>):Map<String,Paper>{
        val base=requireNotNull(args.getString("subject25Base"))
        val port=Regex("^http://127\\.0\\.0\\.1:(\\d{4,5})$").matchEntire(base)?.groupValues?.get(1)?.toIntOrNull()
        require(port!=null && port in 10240..65535 && port!=8787) { "dedicated synthetic loopback center only" }
        val gidOf=profiles.associateWith {"subject-qa-"+it.lowercase()}
        return runBlocking {
            val session=CloudSync.login(ctx,base,"qa-subject","subject-only-QA-2027!")
            require(session.accountId=="qa-subject-owner") { "unexpected account" }
            val catalog=CloudSync.pullCatalog(session)
            val catalogGids=catalog.flatMap{it.papers}.map{it.gid}.toSet()
            require(catalogGids.containsAll(gidOf.values))
            db.applyCatalog(catalog)
            val repository=com.lytree.qbank.data.offline.PaperDownloads.bindSession(ctx,session)
            gidOf.values.forEach{requireNotNull(repository.enqueuePaper(it))}
            withTimeout(120_000){repository.awaitIdle(gidOf.values.toList())}
            gidOf.mapValues{(_,gid)->
                require(db.findDownloadTask(gid)?.state==com.lytree.qbank.data.offline.DownloadTask.STATE_DOWNLOADED)
                requireNotNull(db.getPaper(requireNotNull(db.localIdOf("paper",gid))))
            }
        }
    }

    private fun seedPapers(db:QBankDb,groups:Map<String,List<JSONObject>>,pids:MutableList<Long>,qids:MutableList<Long>):Map<String,Paper>{
        val base=9_997_250_000L
        val w=db.writableDatabase
        groups.keys.forEachIndexed{i,_ ->
            w.rawQuery("SELECT 1 FROM papers WHERE id=?",arrayOf((base+i).toString())).use{require(!it.moveToFirst())}
        }
        var counter=0
        return groups.entries.mapIndexed { i,(profile,samples) ->
            val pid=base+i; pids+=pid
            w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,?,?,0,'exam',?)",arrayOf(pid,"合成25题·$profile",System.currentTimeMillis(),profile))
            samples.forEachIndexed{ pos,s->
                val qid=base+100+counter++; w.rawQuery("SELECT 1 FROM questions WHERE id=?",arrayOf(qid.toString())).use{require(!it.moveToFirst())}; qids+=qid
                w.execSQL("INSERT INTO questions(id,type,stem,material,options,answer,analysis,score,response_json,grading_json) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    arrayOf(qid,s.getString("type"),s.getString("stem"),s.getString("material"),s.optJSONArray("options")?.toString()?:"[]",s.getString("reference"),"合成复盘："+s.getString("reference"),s.getDouble("score"),s.getJSONObject("responseSpec").toString(),s.getJSONObject("gradingSpec").toString()))
                w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,?)",arrayOf(pid,qid,pos))
            }
            profile to requireNotNull(db.getPaper(pid))
        }.toMap()
    }

    private fun clickId(name:String){
        val v=UiTestSync.visible(UiSelector().resourceId("${ctx.packageName}:id/$name").clickable(true),name)
        assertTrue("actual click $name",v.click())
    }

    /** Real pager page selection and CardHolder identity. Shared-material groups may contain several cards. */
    private fun card(pager:ViewPager2,index:Int):View{
        var page=-1
        UiTestSync.await("native pager attached $index"){
            UiTestSync.main{
                val adapter=pager.adapter as? QuestionPagerAdapter
                if(adapter==null || adapter.itemCount==0) false else {
                    page=adapter.pageOfQuestion(index); true
                }
            }
        }
        UiTestSync.main { pager.setCurrentItem(page,false) }
        var card:View?=null
        UiTestSync.await("native actual card $index page $page"){
            card=UiTestSync.main{
                val owner=(pager.getChildAt(0) as RecyclerView).findViewHolderForAdapterPosition(page)?.itemView
                if(pager.currentItem!=page||owner==null)null else views(owner).firstOrNull{
                    (it.tag as? QuestionPagerAdapter.CardHolder)?.index==index &&
                    it.findViewById<TextView>(R.id.tvIndex)?.text?.toString()=="${index+1}."
                }
            }
            card!=null
        }
        return card!!
    }
    private fun scrollTo(v:View){
        v.requestRectangleOnScreen(Rect(0,0,v.width.coerceAtLeast(1),v.height.coerceAtLeast(1)),true)
    }

    private fun answer(card:View,s:JSONObject,qid:Long){
        val box=card.findViewById<View>(R.id.optionsBox)
        val spec=s.getJSONObject("responseSpec")
        val kind=spec.getString("kind"); val user=s.getString("user")
        fun inputs()=views(box).filterIsInstance<EditText>().filter{it.keyListener!=null && it.isEnabled}
        fun enter(v:EditText,text:String){
            scrollTo(v); assertTrue(v.isEnabled && v.keyListener!=null); v.setText(text)
            assertEquals(text,v.text.toString())
        }
        fun press(predicate:(TextView)->Boolean){
            val v=views(box).filterIsInstance<TextView>().firstOrNull{it.isClickable&&it.isEnabled&&predicate(it)}
                ?: error("real structured control missing: ${s.getString("id")}")
            scrollTo(v); assertTrue(v.performClick())
        }
        fun itemText(items:JSONArray,id:String)=array(items).single{it.getString("id")==id}.getString("text")
        UiTestSync.main{
            when(kind){
                "single"->{
                    val v=views(box).firstOrNull{(it.tag as? ItemOptionBinding)?.tvKey?.tag==user}
                        ?: error("actual choice $user missing")
                    scrollTo(v); assertTrue(v.performClick())
                }
                "blanks"->{
                    val parts=s.getJSONArray("structuredAnswer")
                    val edits=inputs().filter{it.tag is Int}.sortedBy{it.tag as Int}
                    assertEquals(parts.length(),edits.size)
                                        if(spec.optBoolean("cloze") && edits.size>1) {
                        enter(edits[0],"temporary")
                        assertTrue("完形部分输入不提前判分",views(box).filterIsInstance<TextView>().any{it.text?.contains("部分完成")==true})
                    }
                    edits.forEachIndexed{i,v->enter(v,parts.getString(i))}
                    if(spec.optBoolean("cloze")){
                        assertTrue("完形全部完成仍仅待交卷",views(box).filterIsInstance<TextView>().any{it.text?.contains("整卷交卷后统一判分")==true&&it.text?.contains("全部完成")==true})
                    }
                }
                "number"->{
                    val edits=inputs();assertEquals(2,edits.size)
                    val parts=user.split(" ",limit=2)
                    val n=edits.single{it.hint?.toString()=="数值"}
                    val unit=edits.single{it.hint?.toString()?.startsWith("单位")==true}
                    enter(n,parts[0])
                    // Optional unit must not be auto-filled merely because the standard contains it.
                    assertEquals("",unit.text.toString())
                    if(parts.size>1)enter(unit,parts[1])
                }
                "match"->{
                    val p=s.getJSONObject("structuredAnswer")
                    p.keys().forEach{left->
                        val l=itemText(spec.getJSONArray("lefts"),left)
                        val r=itemText(spec.getJSONArray("rights"),p.getString(left))
                        press{it.contentDescription?.toString()?.startsWith("$l 的配对选择")==true}
                        press{it.text.toString()==r}
                    }
                }
                "order"->{
                    val p=s.getJSONArray("structuredAnswer")
                    for(i in 0 until p.length()){
                        val name=itemText(spec.getJSONArray("fragments"),p.getString(i))
                        press{it.text.toString()=="＋ $name"}
                    }
                }
                "longText"->{
                    val edit=inputs().single{it.tag==qid}
                    enter(edit,user)
                }
                else->error("unhandled fixture kind $kind")
            }
        }
        inst.waitForIdleSync()
    }

    private fun assertResult(s:JSONObject,r:AnswerResult){
        val kind=s.getJSONObject("responseSpec").getString("kind")
        if(kind=="match"||kind=="order"||kind=="blanks"){
            val payload=requireNotNull(r.answerState).toEnvelopeJson().get("payload")
            jsonEqual(s.get("structuredAnswer"),payload)
        }else assertEquals(s.getString("user"),r.userAnswer)
        if(s.getString("type")=="subjective"){
            assertTrue("未确认主观题必须待人工评分",r.pendingReview)
            assertFalse(r.correct);assertEquals(0.0,r.earned,0.0)
        }else{
            assertTrue("客观题实际判分应正确",r.correct)
            assertFalse(r.pendingReview)
            assertEquals(s.getDouble("score"),r.earned,0.0)
        }
    }

    private fun shot(dir:File,name:String){
        device.waitForIdle(1500);Thread.sleep(200)
        assertTrue("capture $name",device.takeScreenshot(File(dir,name)))
    }
}
