package com.lytree.qbank.ui.review

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.*

/** Read-only reviewed static triangle mesh: strict historical receipt, exact hashes, no external assets. */
internal object VisualMeshContract {
    private val id=Regex("^[A-Za-z0-9_-]{1,64}$")
    private val hash=Regex("^[a-f0-9]{64}$")
    const val MAX_SCENE=1024*1024
    const val MAX_RESPONSE=4*1024*1024
    const val MAX_MESH=512*1024
    data class V(val x:Double,val y:Double,val z:Double)
    data class Triangle(val a:Int,val b:Int,val c:Int)
    data class Mesh(val vertices:List<V>,val triangles:List<Triangle>)
    data class Scene(val questionRev:Int,val sceneRev:Int,val mesh:Mesh)
    enum class View { ROTATE,FRONT,TOP,SIDE }
    private fun exact(j:JSONObject,vararg keys:String)=j.keys().asSequence().toSet()==keys.toSet()
    private fun string(j:JSONObject,k:String)=j.opt(k) as? String
    private fun long(o:Any?)=when(o){is Int->o.toLong();is Long->o;else->null}
    private fun number(o:Any?):Double?=(o as? Number)?.toDouble()?.takeIf{it.isFinite()&&abs(it)<=1000}
    fun capable(raw:String):Boolean=VisualCubeContract.supportsKind(raw,"static-mesh")
    fun response(raw:String,b:VisualCubeContract.Binding):Scene? {
        if(!VisualCubeContract.validBinding(b))return null
        val j=VisualCubeContract.strictObject(raw,MAX_RESPONSE)?:return null
        if(!exact(j,"schemaVersion","kind","recordGid","questionGid","position","questionRev","questionFingerprint","sceneRevision","recordSubmittedAt","snapshotFrozenAt","snapshotSchemaVersion","publishedAt","snapshotHash","sceneJson","answerEditable")||
            long(j.opt("schemaVersion"))!=1L||string(j,"kind")!="static-mesh"||string(j,"recordGid")!=b.recordGid||
            string(j,"questionGid")!=b.questionGid||long(j.opt("position"))!=b.position.toLong()||string(j,"questionFingerprint")!=b.fingerprint||
            long(j.opt("recordSubmittedAt"))!=b.submittedAt||long(j.opt("snapshotSchemaVersion"))!=1L||j.opt("answerEditable")!=false)return null
        val frozen=long(j.opt("snapshotFrozenAt"))?:return null;val published=long(j.opt("publishedAt"))?:return null
        val qRev=long(j.opt("questionRev"))?:return null;val sceneRev=long(j.opt("sceneRevision"))?:return null
        if(frozen !in 1..b.submittedAt||published !in 1..b.submittedAt||qRev !in 1..Int.MAX_VALUE.toLong()||sceneRev !in 1..Int.MAX_VALUE.toLong())return null
        val body=string(j,"sceneJson")?:return null;val digest=string(j,"snapshotHash")?:return null
        if(body.length>MAX_SCENE||body.toByteArray(Charsets.UTF_8).size>MAX_SCENE||!hash.matches(digest)||VisualCubeContract.sha(body)!=digest)return null
        return parse(body,b.questionGid,qRev.toInt(),sceneRev.toInt(),published)
    }
    fun parse(raw:String,gid:String,qRev:Int,sRev:Int,published:Long):Scene? {
        val s=VisualCubeContract.strictObject(raw,MAX_SCENE)?:return null
        if(!exact(s,"schemaVersion","kind","sceneId","questionGid","questionRev","sceneRev","assetHashes","meshJson","meshHash","humanReview")||
            long(s.opt("schemaVersion"))!=1L||string(s,"kind")!="static-mesh"||string(s,"sceneId")?.let(id::matches)!=true||
            string(s,"questionGid")!=gid||!id.matches(gid)||long(s.opt("questionRev"))!=qRev.toLong()||qRev<1||
            long(s.opt("sceneRev"))!=sRev.toLong()||sRev<1||s.optJSONArray("assetHashes")?.length()!=0)return null
        val meshJson=string(s,"meshJson")?:return null;val meshHash=string(s,"meshHash")?:return null
        if(meshJson.length>MAX_MESH||meshJson.toByteArray(Charsets.UTF_8).size>MAX_MESH||!hash.matches(meshHash)||VisualCubeContract.sha(meshJson)!=meshHash)return null
        val review=s.optJSONObject("humanReview")?:return null
        val reviewed=long(review.opt("reviewedAt"))?:return null;val note=string(review,"note")?:return null
        if(!exact(review,"meshHash","reviewedAt","note")||string(review,"meshHash")!=meshHash||reviewed !in 1..published||
            note.isBlank()||note.length>500||note.any{it.isISOControl()&&it !in "\n\r\t"})return null
        return parseMesh(meshJson)?.let{Scene(qRev,sRev,it)}
    }
    fun parseMesh(raw:String):Mesh?{
        val j=VisualCubeContract.strictObject(raw,MAX_MESH)?:return null
        if(!exact(j,"vertices","triangles"))return null
        val vs=j.optJSONArray("vertices")?:return null;val ts=j.optJSONArray("triangles")?:return null
        if(vs.length() !in 3..4096||ts.length() !in 1..8192)return null
        val vertices=ArrayList<V>(vs.length())
        for(i in 0 until vs.length()){
            val p=vs.optJSONArray(i)?:return null;if(p.length()!=3)return null
            vertices+=V(number(p.opt(0))?:return null,number(p.opt(1))?:return null,number(p.opt(2))?:return null)
        }
        val seen=HashSet<String>();val triangles=ArrayList<Triangle>(ts.length())
        for(i in 0 until ts.length()){
            val t=ts.optJSONArray(i)?:return null;if(t.length()!=3)return null
            fun ix(k:Int)=long(t.opt(k))?.takeIf{it in 0 until vertices.size.toLong()}?.toInt()
            val ai=ix(0)?:return null;val bi=ix(1)?:return null;val ci=ix(2)?:return null
            if(ai==bi||ai==ci||bi==ci||!seen.add(listOf(ai,bi,ci).sorted().joinToString(",")))return null
            val a=vertices[ai];val b=vertices[bi];val c=vertices[ci]
            val x=b.x-a.x;val y=b.y-a.y;val z=b.z-a.z;val u=c.x-a.x;val v=c.y-a.y;val w=c.z-a.z
            if(abs(y*w-z*v)<1e-12&&abs(z*u-x*w)<1e-12&&abs(x*v-y*u)<1e-12)return null
            triangles+=Triangle(ai,bi,ci)
        }
        return Mesh(vertices,triangles)
    }
    /** Same fixed orthographic convention and bounding diagonal scale as Web. Hidden edges intentionally retained. */
    fun project(mesh:Mesh,view:View,yaw:Double,pitch:Double):List<Pair<Double,Double>>{
        val vs=mesh.vertices
        val minX=vs.minOf{it.x};val maxX=vs.maxOf{it.x};val minY=vs.minOf{it.y};val maxY=vs.maxOf{it.y};val minZ=vs.minOf{it.z};val maxZ=vs.maxOf{it.z}
        val cx=(minX+maxX)/2;val cy=(minY+maxY)/2;val cz=(minZ+maxZ)/2
        val scale=230/max(1e-9,sqrt((maxX-minX).pow(2)+(maxY-minY).pow(2)+(maxZ-minZ).pow(2)))
        val a=yaw*PI/180;val b=pitch*PI/180
        return vs.map{p->val x=p.x-cx;val y=p.y-cy;val z=p.z-cz
            val xy=when(view){
                View.FRONT->x to y
                View.TOP->x to -z
                View.SIDE->z to y
                View.ROTATE->{val xx=x*cos(a)+z*sin(a);val zz=-x*sin(a)+z*cos(a);xx to (y*cos(b)-zz*sin(b))}
            }
            150+xy.first*scale to 150-xy.second*scale
        }
    }
}