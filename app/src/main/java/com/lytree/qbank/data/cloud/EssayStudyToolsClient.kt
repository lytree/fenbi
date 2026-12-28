package com.lytree.qbank.data.cloud

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** Personal essay-only tools. Never writes an answer, calls a model, or retries a mutation automatically. */
internal class EssayStudyToolsClient(context:Context) {
    private val api=EssayLearningClient(context)
    private fun route(record:String,kind:String,question:String)="/"+api.enc(record)+"/"+kind+"/"+api.enc(question)
    data class Ref(val materialGid:String,val paragraphId:String) {
        fun json()=JSONObject().put("materialGid",materialGid).put("paragraphId",paragraphId)
        companion object { fun parse(j:JSONObject)=Ref(j.getString("materialGid"),j.getString("paragraphId")).also{require(it.materialGid.isNotBlank()&&it.paragraphId.isNotBlank())} }
    }
    data class Selection(val reference:Ref,val tag:String,val note:String){
        fun json()=JSONObject().put("reference",reference.json()).put("tag",tag).put("note",note)
    }
    data class Node(val id:String,val title:String,val text:String,val references:List<Ref>){
        fun json()=JSONObject().put("id",id).put("title",title).put("text",text).put("references",JSONArray(references.map{it.json()}))
    }
    data class Document(val selections:List<Selection>,val outline:List<Node>){
        fun json()=JSONObject().put("selections",JSONArray(selections.map{it.json()})).put("outline",JSONArray(outline.map{it.json()}))
        fun valid(allowed:Set<Ref>)=selections.size<=1000&&outline.size<=100&&
            selections.map{it.reference}.distinct().size==selections.size&&selections.all{it.reference in allowed&&it.tag.length<=64&&it.note.length<=20000}&&
            outline.map{it.id}.distinct().size==outline.size&&outline.all{it.id.matches(Regex("[a-zA-Z0-9_-]{1,160}"))&&it.title.length<=200&&it.text.length<=20000&&it.references.size<=100&&it.references.distinct()==it.references&&it.references.all{r->r in allowed}}
        companion object{
            fun parse(j:JSONObject)=Document(j.getJSONArray("selections").objects().map{Selection(Ref.parse(it.getJSONObject("reference")),it.getString("tag"),it.getString("note"))},
                j.getJSONArray("outline").objects().map{Node(it.getString("id"),it.getString("title"),it.getString("text"),it.getJSONArray("references").objects().map(Ref::parse))})
        }
    }
    data class Paragraph(val ref:Ref,val title:String,val text:String)
    data class Study(val configRevision:Int,val revision:Int,val document:Document,val paragraphs:List<Paragraph>){
        val allowed get()=paragraphs.map{it.ref}.toSet()
    }
    suspend fun study(s:CloudSync.Session,r:String,q:String):Study=StudyParser.parse(api.call(s,route(r,"study",q)))
    suspend fun save(s:CloudSync.Session,r:String,q:String,base:Study,d:Document):Int{
        require(d.valid(base.allowed)&&base.configRevision>0&&base.revision>=0)
        val body=JSONObject().put("schemaVersion",1).put("configRevision",base.configRevision).put("baseRev",base.revision).put("document",d.json())
        require(body.toString().toByteArray(Charsets.UTF_8).size<=700*1024)
        val result=api.call(s,route(r,"study",q),"PUT",body)
        return result.getInt("revision").also{require(it==base.revision+1&&result.getLong("updatedAt")>0)}
    }
    object StudyParser{
        fun parse(j:JSONObject):Study{
            require(j.getInt("schemaVersion")==1)
            val paragraphs=j.getJSONArray("materials").objects().flatMap{m->
                require(m.getInt("revision")>0)
                m.getJSONArray("paragraphs").objects().map{p->Paragraph(Ref(m.getString("gid"),p.getString("id")),m.getString("title"),p.getString("text"))}
            }
            val x=Study(j.getInt("configRevision"),j.getInt("revision"),Document.parse(j.getJSONObject("document")),paragraphs)
            require(x.configRevision>0&&x.revision>=0&&paragraphs.map{it.ref}.distinct().size==paragraphs.size&&x.document.valid(x.allowed))
            return x
        }
    }
    data class Source(val kind:String,val revision:Int,val title:String,val text:String,val ref:Ref?,val field:String?,val index:Int){
        fun json()=JSONObject().put("sourceKind",kind).put("sourceRevision",revision).apply{
            ref?.let{put("materialGid",it.materialGid);put("paragraphId",it.paragraphId)}
            field?.let{put("field",it);put("index",index)}
        }
        companion object{
            fun parse(j:JSONObject):Source{
                val kind=j.getString("sourceKind");require(kind in setOf("material","confirmed_comment","grading_report"))
                val ref=if(kind=="material")Ref(j.getString("materialGid"),j.getString("paragraphId"))else null
                val field=if(kind=="grading_report")j.getString("field")else null
                return Source(kind,j.getInt("sourceRevision"),j.getString("title"),j.getString("text"),ref,field,j.optInt("index",-1)).also{require(it.revision>0)}
            }
        }
    }
    data class Card(val gid:String,val record:String,val question:String,val configRevision:Int,val sourceKind:String,val sourceRevision:Int,val sourceHash:String,
        val excerpt:String,val note:String,val kind:String,val queued:Boolean,val due:Long,val count:Int,val revision:Int){
        companion object{
            fun parse(j:JSONObject)=Card(j.getString("gid"),j.getString("recordGid"),j.getString("questionGid"),j.getInt("configRevision"),j.getString("sourceKind"),
                j.getInt("sourceRevision"),j.getString("sourceHash"),j.getString("excerpt"),j.getString("note"),j.getString("kind"),j.getBoolean("queued"),j.getLong("nextReviewAt"),
                j.getInt("reviewCount"),j.getInt("revision")).also{c->require(c.gid.matches(Regex("[0-9a-f]{64}"))&&c.record.isNotBlank()&&c.question.isNotBlank()&&c.configRevision>0&&c.sourceRevision>0&&c.sourceHash.matches(Regex("[0-9a-f]{64}"))&&c.kind in setOf("argument","phrase")&&c.excerpt.isNotBlank()&&c.excerpt.length<=2000&&c.note.length<=4000&&c.revision>0&&c.count>=0&&c.due>=0)}
        }
    }
    data class Recitation(val configRevision:Int,val now:Long,val sources:List<Source>,val cards:List<Card>)
    suspend fun recitation(s:CloudSync.Session,r:String,q:String):Recitation {
        val j=api.call(s,route(r,"recitation",q));require(j.opt("learningEnabled")==true)
        val rev=j.getInt("configRevision");val now=j.getLong("serverNow");val cards=j.getJSONArray("cards").objects().map(Card::parse)
        require(rev>0&&now>0&&cards.size<=200&&cards.all{it.record==r&&it.question==q&&it.configRevision==rev})
        return Recitation(rev,now,j.getJSONArray("sources").objects().map(Source::parse),cards)
    }
    suspend fun create(s:CloudSync.Session,r:String,q:String,rev:Int,source:Source,kind:String,excerpt:String,note:String):Card{
        require(rev>0&&kind in setOf("argument","phrase")&&excerpt.isNotBlank()&&excerpt.length<=2000&&source.text.contains(excerpt)&&note.length<=4000)
        val body=source.json().put("schemaVersion",1).put("configRevision",rev).put("kind",kind).put("excerpt",excerpt).put("note",note)
        return Card.parse(api.call(s,route(r,"recitation",q),"POST",body)).also{require(it.record==r&&it.question==q&&it.configRevision==rev&&it.sourceKind==source.kind&&it.sourceRevision==source.revision&&it.excerpt==excerpt&&it.note==note&&it.kind==kind)}
    }
    suspend fun action(s:CloudSync.Session,c:Card,action:String,note:String=""):Card{
        require(action in setOf("queue","known","again","note")&&note.length<=4000)
        val body=JSONObject().put("schemaVersion",1).put("baseRev",c.revision).put("action",action).put("note",note)
        val x=Card.parse(api.call(s,route(c.record,"recitation",c.question)+"/"+api.enc(c.gid)+"/action","POST",body))
        require(x.gid==c.gid&&x.record==c.record&&x.question==c.question&&x.configRevision==c.configRevision&&x.sourceKind==c.sourceKind&&x.sourceRevision==c.sourceRevision&&x.sourceHash==c.sourceHash&&x.excerpt==c.excerpt&&x.kind==c.kind&&x.revision==c.revision+1)
        when(action){"queue"->require(x.queued&&x.count==c.count);"known","again"->require(x.queued&&x.count==c.count+1);"note"->require(x.note==note&&x.queued==c.queued&&x.count==c.count)}
        return x
    }
    data class Cursor(val due:Long,val gid:String)
    data class DueItem(val card:Card,val paperName:String,val position:Int)
    data class Due(val now:Long,val total:Int,val entries:List<DueItem>,val next:Cursor?)
    suspend fun queue(s:CloudSync.Session,cursor:Cursor?=null):Due{
        require(api.recitationQueueCapability(s)){"中心未开放申论到期队列"}
        val suffix="/recitation-queue?limit=30"+(cursor?.let{"&afterDue="+it.due+"&afterGid="+api.enc(it.gid)}?:"")
        return parseDue(api.call(s,suffix),cursor)
    }
    companion object {
        private fun JSONArray.objects()=(0 until length()).map{getJSONObject(it)}
        fun parseDue(j:JSONObject,cursor:Cursor?):Due{
            require(j.getInt("schemaVersion")==1)
            val now=j.getLong("serverNow");val total=j.getInt("totalDue")
            val entries=j.getJSONArray("entries").objects().map{DueItem(Card.parse(it.getJSONObject("card")),it.getString("paperName"),it.getInt("position"))}
            require(now>0&&total>=0&&entries.size<=30&&entries.all{it.card.queued&&it.card.due<=now&&it.position>=0}&&entries.map{it.card.gid}.distinct().size==entries.size)
            val points=entries.map{Cursor(it.card.due,it.card.gid)}
            fun after(a:Cursor,b:Cursor)=a.due>b.due||(a.due==b.due&&a.gid>b.gid)
            require(points.zipWithNext().all{after(it.second,it.first)}&&(cursor==null||points.all{after(it,cursor)}))
            val next=j.optJSONObject("next")?.let{Cursor(it.getLong("afterDue"),it.getString("afterGid"))}
            require(j.getBoolean("hasMore")== (next!=null)&&(next==null||next==points.lastOrNull()))
            return Due(now,total,entries,next)
        }
    }
}