package com.lytree.qbank.ui.review

import com.lytree.qbank.ui.review.VisualMeshContract.Mesh
import com.lytree.qbank.ui.review.VisualMeshContract.V
import com.lytree.qbank.ui.review.VisualMeshContract.View
import kotlin.math.*

/** Presentation only. Same narrow, bounded proof as Web, not a mesh repair or geometric inference. */
internal object VisualMeshSolid {
    private const val EPS=1e-10
    private const val CLEAR=1e-7
    private const val MAX_VERTICES=512
    private const val MAX_TRIANGLES=1024
    data class Face(val boundary:List<Int>,val normal:V)
    data class Proof(val faces:List<Face>)
    private data class EdgeUse(val from:Int,val to:Int,val face:Int)
    private data class Plane(val indices:List<Int>,val normal:V,val area:Double,val coplanar:Set<Int>)
    private data class Adjacent(val face:Int,val from:Int,val to:Int)
    private fun dot(a:V,b:V)=a.x*b.x+a.y*b.y+a.z*b.z
    private fun sub(a:V,b:V)=V(a.x-b.x,a.y-b.y,a.z-b.z)
    private fun cross(a:V,b:V)=V(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x)
    private fun mul(a:V,s:Double)=V(a.x*s,a.y*s,a.z*s)
    private fun norm(a:V)=sqrt(dot(a,a))
    fun certify(mesh:Mesh):Proof?{
        val v=mesh.vertices;val t=mesh.triangles
        if(v.size !in 4..MAX_VERTICES||t.size !in 4..MAX_TRIANGLES||v.any{!it.x.isFinite()||!it.y.isFinite()||!it.z.isFinite()})return null
        val min=V(v.minOf{it.x},v.minOf{it.y},v.minOf{it.z})
        val max=V(v.maxOf{it.x},v.maxOf{it.y},v.maxOf{it.z})
        val scale=norm(sub(max,min))
        if(!scale.isFinite()||scale<=EPS)return null
        val p=v.map{mul(sub(it,min),1/scale)}
        for(i in p.indices)for(j in i+1 until p.size)if(norm(sub(p[i],p[j]))<=CLEAR)return null
        val center=V(p.sumOf{it.x}/p.size,p.sumOf{it.y}/p.size,p.sumOf{it.z}/p.size)
        val faces=ArrayList<Plane>()
        val edges=LinkedHashMap<Pair<Int,Int>,MutableList<EdgeUse>>()
        val used=HashSet<Int>();val seen=HashSet<List<Int>>()
        var polarity=0
        for((face,tri) in t.withIndex()){
            val idx=listOf(tri.a,tri.b,tri.c)
            if(idx.toSet().size!=3||idx.any{it !in p.indices}||!seen.add(idx.sorted()))return null
            val a=p[idx[0]];val b=p[idx[1]];val c=p[idx[2]]
            val n=cross(sub(b,a),sub(c,a));val area=norm(n)
            if(area<=CLEAR)return null
            var normal=mul(n,1/area)
            val interior=dot(normal,sub(center,a))
            if(abs(interior)<=CLEAR)return null
            val sign=if(interior<0)1 else -1
            if(polarity!=0&&polarity!=sign)return null
            polarity=sign;normal=mul(normal,sign.toDouble())
            val ids=if(sign==1)idx else listOf(idx[0],idx[2],idx[1])
            val cop=HashSet<Int>()
            for((i,x) in p.withIndex()){
                val d=dot(normal,sub(x,a))
                if(abs(d)<=EPS)cop.add(i) else if(d>=-CLEAR)return null
            }
            faces.add(Plane(ids,normal,area,cop))
            for(k in 0..2){
                val from=ids[k];val to=ids[(k+1)%3];used.add(from)
                val key=minOf(from,to) to maxOf(from,to)
                val list=edges.getOrPut(key){ArrayList()}
                list.add(EdgeUse(from,to,face));if(list.size>2)return null
            }
        }
        if(used.size!=p.size||p.size-edges.size+faces.size!=2)return null
        val adjacent=faces.map{ArrayList<Adjacent>()}
        for(uses in edges.values){
            if(uses.size!=2)return null
            val (a,b)=uses
            if(a.from!=b.to||a.to!=b.from)return null
            adjacent[a.face].add(Adjacent(b.face,a.from,a.to))
            adjacent[b.face].add(Adjacent(a.face,b.from,b.to))
        }
        fun reachable(seed:Int,accept:(Int)->Boolean):Set<Int>{
            val found=HashSet<Int>();val queue=ArrayDeque<Int>()
            found.add(seed);queue.add(seed)
            while(queue.isNotEmpty()){
                for(a in adjacent[queue.removeLast()])if(a.face !in found&&accept(a.face)){found.add(a.face);queue.add(a.face)}
            }
            return found
        }
        if(reachable(0){true}.size!=faces.size)return null
        val fans=p.map{ArrayList<Int>()}
        for((i,f) in faces.withIndex())for(k in f.indices)fans[k].add(i)
        for((k,fan) in fans.withIndex())if(fan.size<3||reachable(fan[0]){k in faces[it].indices}.size!=fan.size)return null
        val assigned=HashSet<Int>();val patches=ArrayList<Face>()
        for((seed,f) in faces.withIndex()){
            if(seed in assigned)continue
            val patch=reachable(seed){i->faces[i].indices.all{it in f.coplanar}&&norm(sub(faces[i].normal,f.normal))<=EPS}
            val vertices=HashSet<Int>();val boundary=LinkedHashMap<Int,Int>();val ends=HashSet<Int>()
            var total=0.0
            for(i in patch){
                if(!assigned.add(i))return null
                val tri=faces[i];total+=tri.area;vertices.addAll(tri.indices)
                for(e in adjacent[i])if(e.face !in patch){
                    if(boundary.containsKey(e.from)||!ends.add(e.to))return null
                    boundary[e.from]=e.to
                }
            }
            if(vertices.size!=f.coplanar.size||boundary.size<3)return null
            val start=boundary.keys.first()
            val loop=ArrayList<Int>();val visited=HashSet<Int>();var current=start
            while(visited.add(current)){
                loop.add(current);current=boundary[current]?:return null
            }
            if(current!=start||loop.size!=boundary.size)return null
            for(i in loop.indices){
                val a=loop[i];val b=loop[(i+1)%loop.size];val edge=sub(p[b],p[a])
                for(j in vertices)if(j!=a&&j!=b){
                    val d=dot(cross(edge,sub(p[j],p[a])),f.normal)
                    if(if(j in visited)d<=CLEAR else d< -EPS||abs(d)<=CLEAR)return null
                }
            }
            var area=0.0;val origin=p[start]
            for(i in 1 until loop.size-1)area+=dot(cross(sub(p[loop[i]],origin),sub(p[loop[i+1]],origin)),f.normal)
            if(area<=CLEAR||abs(area-total)>EPS*max(1.0,total))return null
            patches.add(Face(loop,f.normal))
        }
        return if(patches.size>=4)Proof(patches) else null
    }

    /** Fixed orthographic convention shared with Web; opaque only on proven convex support faces. */
    fun visible(mesh:Mesh,proof:Proof,view:View,yaw:Double,pitch:Double):List<List<Pair<Double,Double>>>{
        val a=yaw*PI/180;val b=pitch*PI/180
        val toward=when(view){
            View.FRONT->V(0.0,0.0,1.0)
            View.TOP->V(0.0,1.0,0.0)
            View.SIDE->V(-1.0,0.0,0.0)
            View.ROTATE->V(-sin(a)*cos(b),sin(b),cos(a)*cos(b))
        }
        val points=VisualMeshContract.project(mesh,view,yaw,pitch)
        return proof.faces.filter{dot(it.normal,toward)>EPS}.map{f->f.boundary.map{points[it]}}
    }
}