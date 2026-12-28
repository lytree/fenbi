package com.lytree.qbank.ui.review

import com.lytree.qbank.ui.review.VisualMeshContract.Mesh
import com.lytree.qbank.ui.review.VisualMeshContract.V
import com.lytree.qbank.ui.review.VisualMeshContract.View
import com.lytree.qbank.ui.review.VisualMeshSolid.Face
import kotlin.math.*

/** Strict two-plane concave straight prism proof and conservative orthographic painter, matching the Web scope. */
internal object VisualMeshPrism {
    private const val EPS=1e-10
    private const val CLEAR=1e-7
    private const val MAX_VERTICES=256
    private const val MAX_TRIANGLES=512
    private data class P(val x:Double,val y:Double)
    enum class Kind { ORTHOGONAL, NONORTHOGONAL }
    data class Proof(val axis:Int,val plane:List<Int>,val caps:List<Face>,val sides:List<Face>,val kind:Kind)
    private data class Boundary(val loop:List<Int>,val signed:Double)
    private fun V.coord(i:Int)=when(i){0->x;1->y;else->z}
    private fun vec(a:DoubleArray)=V(a[0],a[1],a[2])
    private fun edge(a:Int,b:Int)=minOf(a,b) to maxOf(a,b)
    private fun turn(a:P,b:P,c:P)=(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)
    private fun norm(a:P,b:P)=hypot(a.x-b.x,a.y-b.y)
    private fun area(p:List<P>)=p.indices.sumOf{i->val a=p[i];val b=p[(i+1)%p.size];a.x*b.y-a.y*b.x}
    private fun dot(a:V,b:V)=a.x*b.x+a.y*b.y+a.z*b.z
    private fun distanceToSegment(p:P,a:P,b:P):Double{
        val x=b.x-a.x;val y=b.y-a.y
        val t=(((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y)).coerceIn(0.0,1.0)
        return hypot(p.x-a.x-t*x,p.y-a.y-t*y)
    }
    /** Bounding boxes are broad phase only; require clearance and a clear separating supporting line. */
    private fun edgesUnsafe(a:P,b:P,c:P,d:P):Boolean{
        fun gap(x1:Double,x2:Double,y1:Double,y2:Double)=max(min(x1,x2)-max(y1,y2),min(y1,y2)-max(x1,x2))
        if(gap(a.x,b.x,c.x,d.x)>CLEAR||gap(a.y,b.y,c.y,d.y)>CLEAR)return false
        if(minOf(distanceToSegment(a,c,d),distanceToSegment(b,c,d),distanceToSegment(c,a,b),distanceToSegment(d,a,b))<=CLEAR)return true
        fun sameSide(x:Double,y:Double)=(x>EPS&&y>EPS)||(x< -EPS&&y< -EPS)
        return !(sameSide(turn(a,b,c),turn(a,b,d))||sameSide(turn(c,d,a),turn(c,d,b)))
    }
    fun certify(mesh:Mesh):Proof?{
        val v=mesh.vertices;val t=mesh.triangles
        if(v.size !in 8..MAX_VERTICES||t.size !in 12..MAX_TRIANGLES||v.size%2!=0||v.any{!it.x.isFinite()||!it.y.isFinite()||!it.z.isFinite()})return null
        val used=HashSet<Int>();val seen=HashSet<List<Int>>();val edges=HashMap<Pair<Int,Int>,MutableList<Pair<Int,Int>>>()
        val tris=t.map{listOf(it.a,it.b,it.c)}
        for(f in tris){
            if(f.toSet().size!=3||f.any{it !in v.indices}||!seen.add(f.sorted()))return null
            for(i in 0..2){
                val a=f[i];val b=f[(i+1)%3];used.add(a)
                val uses=edges.getOrPut(edge(a,b)){ArrayList()};uses.add(a to b);if(uses.size>2)return null
            }
        }
        if(used.size!=v.size||v.size-edges.size+tris.size!=2||edges.values.any{it.size!=2||it[0].first!=it[1].second||it[0].second!=it[1].first})return null
        val min=(0..2).map{i->v.minOf{it.coord(i)}};val max=(0..2).map{i->v.maxOf{it.coord(i)}}
        val scale=sqrt((0..2).sumOf{i->(max[i]-min[i]).pow(2)})
        if(!scale.isFinite()||scale<=EPS)return null
        fun prove(axis:Int):Proof?{
            val levels=v.map{it.coord(axis)}.distinct().sorted()
            if(levels.size!=2||(levels[1]-levels[0])/scale<=CLEAR)return null
            val plane=(0..2).filter{it!=axis};val aAxis=plane[0];val bAxis=plane[1]
            fun layer(i:Int)=if(v[i].coord(axis)==levels[0])0 else 1
            fun point(i:Int)=P((v[i].coord(aAxis)-min[aAxis])/scale,(v[i].coord(bAxis)-min[bAxis])/scale)
            fun xy(i:Int)=P(v[i].coord(aAxis),v[i].coord(bAxis))
            val low=v.indices.filter{layer(it)==0};val high=v.indices.filter{layer(it)==1}
            if(low.size!=high.size||low.size<4)return null
            val counterpart=HashMap<Int,Int>();val paired=HashSet<Int>()
            for(a in low){
                val pa=xy(a);val same=high.filter{ val pb=xy(it);pa.x==pb.x&&pa.y==pb.y }
                if(same.size!=1||!paired.add(same[0]))return null;counterpart[a]=same[0]
            }
            for(i in low.indices)for(j in i+1 until low.size)if(norm(point(low[i]),point(low[j]))<=CLEAR)return null
            val bottom=tris.filter{f->f.all{layer(it)==0}};val top=tris.filter{f->f.all{layer(it)==1}}
            val walls=tris.filter{f->f.any{layer(it)==0}&&f.any{layer(it)==1}}
            if(bottom.size!=low.size-2||top.size!=high.size-2||walls.size!=2*low.size)return null
            fun boundary(ts:List<List<Int>>):Boundary?{
                val uses=LinkedHashMap<Pair<Int,Int>,MutableList<Pair<Int,Int>>>()
                var polarity=0.0;var total=0.0
                for(f in ts){
                    val (a,b,c)=f;val d=turn(point(a),point(b),point(c));val sign=d.sign
                    if(abs(d)<=CLEAR||(polarity!=0.0&&polarity!=sign))return null
                    polarity=sign;total+=d
                    for((x,y) in listOf(a to b,b to c,c to a))uses.getOrPut(edge(x,y)){ArrayList()}.add(x to y)
                }
                val next=LinkedHashMap<Int,Int>();val ends=HashSet<Int>()
                for(list in uses.values){
                    if(list.size==2){if(list[0].first!=list[1].second||list[0].second!=list[1].first)return null;continue}
                    if(list.size!=1)return null
                    val (a,b)=list[0];if(next.containsKey(a)||!ends.add(b))return null;next[a]=b
                }
                if(next.size!=low.size)return null
                val start=next.keys.firstOrNull()?:return null
                val loop=ArrayList<Int>();val visited=HashSet<Int>();var current=start
                while(visited.add(current)){loop.add(current);current=next[current]?:return null}
                val signed=area(loop.map(::point))
                if(current!=start||loop.size!=low.size||signed.sign!=polarity||abs(signed-total)>EPS*max(1.0,abs(total)))return null
                return Boundary(loop,signed)
            }
            val b=boundary(bottom)?:return null;val h=boundary(top)?:return null
            if(b.signed.sign==h.signed.sign)return null
            val ring=if(b.signed>0)b.loop else b.loop.reversed();val points=ring.map(::point);val n=ring.size
            if(abs(area(points))<=CLEAR)return null
            var reflex=false;var orthogonal=true
            for(i in 0 until n){
                val a=points[i];val c=points[(i+1)%n];val d=points[(i+2)%n];val oa=xy(ring[i]);val ob=xy(ring[(i+1)%n])
                if(norm(a,c)<=CLEAR)return null
                if(oa.x!=ob.x&&oa.y!=ob.y)orthogonal=false
                val z=turn(a,c,d);if(abs(z)<=CLEAR)return null;if(z<0)reflex=true
            }
            if(!reflex)return null
            for(i in 0 until n)for(j in i+1 until n){
                if(j==i+1||i==0&&j==n-1)continue
                val a=points[i];val b=points[(i+1)%n];val c=points[j];val d=points[(j+1)%n]
                if(edgesUnsafe(a,b,c,d))return null
            }
            val topRing=ring.map{counterpart[it]!!};val topEdges=h.loop.indices.map{i->edge(h.loop[i],h.loop[(i+1)%n])}.toSet()
            if(topRing.indices.any{i->edge(topRing[i],topRing[(i+1)%n]) !in topEdges})return null
            val sides=ArrayList<Face>();val consumed=HashSet<Int>()
            for(i in 0 until n){
                val a=ring[i];val b=ring[(i+1)%n];val A=counterpart[a]!!;val B=counterpart[b]!!
                val allowed=setOf(a,b,A,B);val pair=walls.withIndex().filter{it.value.all{q->q in allowed}}
                if(pair.size!=2||pair.any{it.index in consumed})return null
                val diag=pair[0].value.filter{it in pair[1].value}
                if(diag.size!=2||!((a in diag&&B in diag)||(b in diag&&A in diag)))return null
                pair.forEach{consumed.add(it.index)}
                val dx=points[(i+1)%n].x-points[i].x;val dy=points[(i+1)%n].y-points[i].y;val len=hypot(dx,dy)
                val normal=DoubleArray(3);normal[aAxis]=dy/len;normal[bAxis]=-dx/len
                sides.add(Face(listOf(a,b,B,A),vec(normal)))
            }
            if(consumed.size!=walls.size)return null
            val below=DoubleArray(3);val above=DoubleArray(3);below[axis]=-1.0;above[axis]=1.0
            return Proof(axis,plane,listOf(Face(ring,vec(below)),Face(topRing,vec(above))),sides,if(orthogonal)Kind.ORTHOGONAL else Kind.NONORTHOGONAL)
        }
        for(a in 0..2)prove(a)?.let{return it}
        return null
    }
    private data class Depth(val u:Double,val d:Double)
    private data class Span(val x:Depth,val y:Depth)
    fun visible(mesh:Mesh,proof:Proof,view:View,yaw:Double,pitch:Double):List<List<Pair<Double,Double>>>?{
        val a=yaw*PI/180;val b=pitch*PI/180
        val toward=when(view){
            View.FRONT->V(0.0,0.0,1.0);View.TOP->V(0.0,1.0,0.0);View.SIDE->V(-1.0,0.0,0.0)
            View.ROTATE->V(-sin(a)*cos(b),sin(b),cos(a)*cos(b))
        }
        val walls=proof.sides.filter{dot(it.normal,toward)>EPS};val cap=proof.caps.firstOrNull{dot(it.normal,toward)>EPS}
        val (i,j)=proof.plane;val ux=toward.coord(i);val uy=toward.coord(j);val len=hypot(ux,uy)
        val order=ArrayList<Int>()
        if(walls.isNotEmpty()){
            if(len<=EPS)return null
            val dx=ux/len;val dy=uy/len
            val min=(0..2).map{k->mesh.vertices.minOf{it.coord(k)}};val max=(0..2).map{k->mesh.vertices.maxOf{it.coord(k)}}
            val scale=sqrt((0..2).sumOf{k->(max[k]-min[k]).pow(2)})
            if(!scale.isFinite()||scale<=0)return null
            fun coord(k:Int):Depth{
                val p=mesh.vertices[k];val x=(p.coord(i)-min[i])/scale;val y=(p.coord(j)-min[j])/scale
                return Depth(-dy*x+dx*y,dx*x+dy*y)
            }
            val spans=walls.map{f->val x=coord(f.boundary[0]);val y=coord(f.boundary[1]);if(x.u>y.u)Span(y,x) else Span(x,y)}
            if(spans.any{it.y.u-it.x.u<=EPS})return null
            val edges=walls.map{ArrayList<Int>()};val incoming=IntArray(walls.size)
            fun depth(s:Span,u:Double)=s.x.d+(s.y.d-s.x.d)*(u-s.x.u)/(s.y.u-s.x.u)
            for(a in spans.indices)for(b in a+1 until spans.size){
                val x=spans[a];val y=spans[b];val lo=max(x.x.u,y.x.u);val hi=min(x.y.u,y.y.u)
                if(hi-lo<=EPS)continue
                // Depth difference is linear across the overlap; require the same clear sign at both ends.
                val d0=depth(x,lo)-depth(y,lo);val d1=depth(x,hi)-depth(y,hi)
                if(!d0.isFinite()||!d1.isFinite()||abs(d0)<=EPS||abs(d1)<=EPS||d0.sign!=d1.sign)return null
                val far=if(d0<0)a else b;val near=if(d0<0)b else a
                edges[far].add(near);incoming[near]++
            }
            val ready=ArrayDeque<Int>();incoming.indices.filter{incoming[it]==0}.forEach{ready.add(it)}
            while(ready.isNotEmpty()){val at=ready.removeFirst();order.add(at);for(to in edges[at]){incoming[to]--;if(incoming[to]==0)ready.add(to)}}
            if(order.size!=walls.size)return null
        }
        val points=VisualMeshContract.project(mesh,view,yaw,pitch)
        val faces=order.map{walls[it]}+listOfNotNull(cap)
        return faces.map{f->f.boundary.map{points[it]}}
    }
}