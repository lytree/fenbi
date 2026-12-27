package com.lytree.qbank.ui.review

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import kotlin.math.*

/** G4 pure native fold contract. No arbitrary scripts, assets, network or persistence. */
internal object VisualCubeContract {
    private val safeId=Regex("^[A-Za-z0-9_-]{1,64}$")
    private val hash=Regex("^[a-f0-9]{64}$")
    data class Binding(val recordGid:String,val questionGid:String,val position:Int,val submittedAt:Long,val fingerprint:String)
    data class Face(val id:String,val x:Int,val y:Int,val parent:String?,val arrowQuarterTurn:Int)
    data class Scene(val sceneId:String,val questionGid:String,val questionRev:Int,val sceneRev:Int,val faces:List<Face>)
    data class V(val x:Double,val y:Double,val z:Double) {
        operator fun plus(b:V)=V(x+b.x,y+b.y,z+b.z)
        operator fun times(n:Double)=V(x*n,y*n,z*n)
        fun key()=listOf(x,y,z).joinToString(","){round(it*1_000_000).toLong().toString()}
    }
    private data class Pose(val center:V,val u:V,val v:V,val n:V)
    data class Folded(val id:String,val center:V,val normal:V,val vertices:List<V>,val arrow:List<V>)
    private val unit=Pose(V(0.0,0.0,0.0),V(1.0,0.0,0.0),V(0.0,1.0,0.0),V(0.0,0.0,1.0))
    private val corners=listOf(V(-.5,-.5,0.0),V(.5,-.5,0.0),V(.5,.5,0.0),V(-.5,.5,0.0))
    private val arrow=listOf(V(-.12,-.28,0.0),V(.12,-.28,0.0),V(.12,.05,0.0),V(.27,.05,0.0),V(0.0,.34,0.0),V(-.27,.05,0.0),V(-.12,.05,0.0))
    fun validBinding(b:Binding)=safeId.matches(b.recordGid)&&safeId.matches(b.questionGid)&&b.position>=0&&b.submittedAt>0&&hash.matches(b.fingerprint)
    fun sha(text:String)=MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it)}
    private fun integer(j:JSONObject,k:String):Long? {
        val n=j.opt(k)
        return when(n){is Int->n.toLong();is Long->n;else->null}
    }
    private fun string(j:JSONObject,k:String)=j.opt(k) as? String
    private fun exact(j:JSONObject,vararg keys:String)=j.keys().asSequence().toSet()==keys.toSet()
    /** Small bounded structural scan before JSONObject; Android org.json otherwise accepts duplicate keys. */
    private class StrictReader(private val s:String) {
        var at=0
        fun ws(){while(at<s.length&&s[at] in " \r\n\t")at++}
        private fun eat(ch:Char){ws();require(at<s.length&&s[at++]==ch)}
        private fun text():String {
            ws();val start=at;require(at<s.length&&s[at++]=='"')
            while(at<s.length){
                val c=s[at++]
                if(c=='"')return JSONArray("["+s.substring(start,at)+"]").getString(0)
                require(c.code>=32)
                if(c=='\\'){
                    require(at<s.length)
                    val e=s[at++];require(e in "\"\\/bfnrtu")
                    if(e=='u'){require(at+4<=s.length&&s.substring(at,at+4).all{it in "0123456789abcdefABCDEF"});at+=4}
                }
            }
            error("Unterminated JSON string")
        }
        fun read(depth:Int=0){
            require(depth<=16);ws();require(at<s.length)
            when(s[at]){
                '{'->{at++;ws();val seen=HashSet<String>();if(at<s.length&&s[at]=='}'){at++;return}
                    while(true){require(seen.add(text()));eat(':');read(depth+1);ws();require(at<s.length);if(s[at]=='}'){at++;return};eat(',')}}
                '['->{at++;ws();if(at<s.length&&s[at]==']'){at++;return}
                    while(true){read(depth+1);ws();require(at<s.length);if(s[at]==']'){at++;return};eat(',')}}
                '"'->text()
                else->{
                    val start=at
                    while(at<s.length&&s[at] !in " \r\n\t,]}")at++
                    val t=s.substring(start,at)
                    require(t in setOf("true","false","null")||Regex("-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?").matches(t))
                }
            }
        }
    }
    fun strictObject(s:String,maxBytes:Int=128*1024):JSONObject? = runCatching {
        require(s.toByteArray(Charsets.UTF_8).size in 2..maxBytes)
        val scan=StrictReader(s);scan.read();scan.ws();require(scan.at==s.length)
        JSONObject(s)
    }.getOrNull()

    fun capable(body:String):Boolean = supportsKind(body,"cube-net")
    fun supportsKind(body:String,kind:String):Boolean {
        val j=strictObject(body,2048)?:return false
        val kinds=j.optJSONArray("kinds")?:return false
        return exact(j,"enabled","schemaVersion","kinds")&&j.opt("enabled")==true&&integer(j,"schemaVersion")==1L&&
            kinds.length() in 1..8&&(0 until kinds.length()).all{kinds.opt(it) is String}&&(0 until kinds.length()).any{kinds.optString(it)==kind}
    }
    fun response(raw:String,b:Binding):Scene? {
        if(!validBinding(b))return null
        val j=strictObject(raw)?:return null
        if(!exact(j,"schemaVersion","kind","recordGid","questionGid","position","questionRev","questionFingerprint","sceneRevision","recordSubmittedAt","snapshotFrozenAt","snapshotSchemaVersion","publishedAt","snapshotHash","sceneJson","answerEditable")||
            integer(j,"schemaVersion")!=1L||string(j,"kind")!="cube-net"||string(j,"recordGid")!=b.recordGid||
            string(j,"questionGid")!=b.questionGid||integer(j,"position")!=b.position.toLong()||string(j,"questionFingerprint")!=b.fingerprint||
            integer(j,"recordSubmittedAt")!=b.submittedAt||integer(j,"snapshotSchemaVersion")!=1L||j.opt("answerEditable")!=false)return null
        val frozen=integer(j,"snapshotFrozenAt")?:return null;val published=integer(j,"publishedAt")?:return null
        val qRev=integer(j,"questionRev")?:return null;val sRev=integer(j,"sceneRevision")?:return null
        if(frozen !in 1..b.submittedAt||published !in 1..b.submittedAt||qRev !in 1..Int.MAX_VALUE.toLong()||sRev !in 1..Int.MAX_VALUE.toLong())return null
        val rawScene=string(j,"sceneJson")?:return null;val digest=string(j,"snapshotHash")?:return null
        if(rawScene.toByteArray(Charsets.UTF_8).size>16*1024||!hash.matches(digest)||sha(rawScene)!=digest)return null
        val scene=parse(rawScene)?:return null
        return scene.takeIf{it.questionGid==b.questionGid&&it.questionRev==qRev.toInt()&&it.sceneRev==sRev.toInt()}
    }
    fun parse(raw:String):Scene? {
        val j=strictObject(raw,16*1024)?:return null
        if(!exact(j,"schemaVersion","kind","sceneId","questionGid","questionRev","sceneRev","assetHashes","faces")||
            integer(j,"schemaVersion")!=1L||string(j,"kind")!="cube-net"||j.optJSONArray("assetHashes")?.length()!=0)return null
        val sceneId=string(j,"sceneId")?.takeIf(safeId::matches)?:return null
        val gid=string(j,"questionGid")?.takeIf(safeId::matches)?:return null
        val rev=integer(j,"questionRev")?.takeIf{it in 1..Int.MAX_VALUE.toLong()}?.toInt()?:return null
        val sRev=integer(j,"sceneRev")?.takeIf{it in 1..Int.MAX_VALUE.toLong()}?.toInt()?:return null
        val arr=j.optJSONArray("faces")?.takeIf{it.length()==6}?:return null
        val faces=ArrayList<Face>()
        for(i in 0..5){
            val f=arr.optJSONObject(i)?:return null
            if(!exact(f,"id","x","y","parent","arrowQuarterTurn"))return null
            val id=string(f,"id")?.takeIf(safeId::matches)?:return null
            val x=integer(f,"x")?.takeIf{it in -5..5}?.toInt()?:return null
            val y=integer(f,"y")?.takeIf{it in -5..5}?.toInt()?:return null
            val parent=if(f.isNull("parent"))null else string(f,"parent")?.takeIf(safeId::matches)?:return null
            val turns=integer(f,"arrowQuarterTurn")?.takeIf{it in 0..3}?.toInt()?:return null
            faces+=Face(id,x,y,parent,turns)
        }
        val s=Scene(sceneId,gid,rev,sRev,faces)
        return s.takeIf(::valid)
    }
    private fun distance(a:Face,b:Face)=abs(a.x-b.x)+abs(a.y-b.y)
    private fun valid(s:Scene):Boolean{
        if(s.faces.size!=6||s.faces.map{it.id}.toSet().size!=6||s.faces.map{it.x to it.y}.toSet().size!=6)return false
        val roots=s.faces.filter{it.parent==null};if(roots.size!=1||roots[0].x!=0||roots[0].y!=0)return false
        val map=s.faces.associateBy{it.id}
        for(f in s.faces){
            if(f.parent!=null&&distance(f,map[f.parent]?:return false)!=1)return false
            val seen=HashSet<String>();var cur=f
            while(cur.parent!=null){if(!seen.add(cur.id))return false;cur=map[cur.parent]?:return false}
        }
        for(i in 0..5)for(k in i+1..5){val a=s.faces[i];val b=s.faces[k];if(distance(a,b)==1&&a.parent!=b.id&&b.parent!=a.id)return false}
        val folded=foldUnchecked(s,1.0)
        val vertices=HashSet<String>();val edges=HashMap<String,Int>()
        folded.forEach{f->f.vertices.forEachIndexed{i,a->val b=f.vertices[(i+1)%4];vertices.add(a.key());val k=listOf(a.key(),b.key()).sorted().joinToString("|");edges[k]=(edges[k]?:0)+1}}
        return folded.map{it.center.key()}.toSet().size==6&&folded.map{it.normal.key()}.toSet().size==6&&vertices.size==8&&edges.size==12&&edges.values.all{it==2}
    }
    private fun map(p:Pose,v:V)=p.u*v.x+p.v*v.y+p.n*v.z
    private fun world(p:Pose,v:V)=p.center+map(p,v)
    private fun foldUnchecked(s:Scene,t:Double):List<Folded>{
        val faces=s.faces.associateBy{it.id};val poses=HashMap<String,Pose>()
        fun get(f:Face):Pose{
            poses[f.id]?.let{return it}
            if(f.parent==null)return unit.also{poses[f.id]=it}
            val parent=faces.getValue(f.parent);val p=get(parent);val dx=f.x-parent.x;val dy=f.y-parent.y
            val c=cos(t*PI/2);val sn=sin(t*PI/2)
            fun r(v:V)=if(dx!=0)V(v.x*c-dx*v.z*sn,v.y,dx*v.x*sn+v.z*c)else V(v.x,v.y*c-dy*v.z*sn,dy*v.y*sn+v.z*c)
            val d=V(dx/2.0,dy/2.0,0.0)
            return Pose(world(p,d+r(d)),map(p,r(unit.u)),map(p,r(unit.v)),map(p,r(unit.n))).also{poses[f.id]=it}
        }
        return s.faces.map{f->val p=get(f);val q=f.arrowQuarterTurn*PI/2
            Folded(f.id,p.center,p.n,corners.map{world(p,it)},arrow.map{a->world(p,V(a.x*cos(q)-a.y*sin(q),a.x*sin(q)+a.y*cos(q),0.0))})}
    }
    fun fold(s:Scene,t:Double):List<Folded> = if(t.isFinite()&&t in 0.0..1.0&&valid(s))foldUnchecked(s,t)else emptyList()
    fun project(p:V,yaw:Double,pitch:Double):V {
        val a=yaw*PI/180;val b=pitch*PI/180
        val x=p.x*cos(a)+p.z*sin(a);val z=-p.x*sin(a)+p.z*cos(a)
        return V(x,p.y*cos(b)-z*sin(b),p.y*sin(b)+z*cos(b))
    }
}