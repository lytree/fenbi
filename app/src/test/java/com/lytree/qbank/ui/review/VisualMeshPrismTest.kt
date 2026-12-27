package com.lytree.qbank.ui.review

import com.lytree.qbank.ui.review.VisualMeshContract.Mesh
import com.lytree.qbank.ui.review.VisualMeshContract.V
import com.lytree.qbank.ui.review.VisualMeshContract.Triangle
import com.lytree.qbank.ui.review.VisualMeshContract.View
import org.junit.Assert.*
import org.junit.Test

class VisualMeshPrismTest{
    private val ring=listOf(0.0 to 0.0,4.0 to 0.0,4.0 to 4.0,3.0 to 4.0,3.0 to 1.0,1.0 to 1.0,1.0 to 4.0,0.0 to 4.0)
    private val caps=listOf(Triangle(0,1,4),Triangle(1,2,3),Triangle(1,3,4),Triangle(0,4,5),Triangle(0,5,7),Triangle(5,6,7))
    private fun prism(ring:List<Pair<Double,Double>>,cap:List<Triangle>):Mesh{
        val n=ring.size
        return Mesh(ring.map{V(it.first,it.second,0.0)}+ring.map{V(it.first,it.second,2.0)},
            cap.map{Triangle(it.a,it.c,it.b)}+cap.map{Triangle(it.a+n,it.b+n,it.c+n)}+ring.indices.flatMap{i->val j=(i+1)%n;listOf(Triangle(i,j,j+n),Triangle(i,j+n,i+n))})
    }
    private val u=prism(ring,caps)
    private val l=prism(listOf(0.0 to 0.0,2.0 to 0.0,2.0 to 1.0,1.0 to 1.0,1.0 to 2.0,0.0 to 2.0),
        listOf(Triangle(0,1,2),Triangle(0,2,3),Triangle(0,3,4),Triangle(0,4,5)))
    private fun shear(m:Mesh)=m.copy(vertices=m.vertices.map{V(it.x+.75*it.y,it.y+.5*it.x,it.z)})
    @Test fun certifiesUPrismAndDepthOrdersOrthographic(){
        assertNull(VisualMeshSolid.certify(u))
        val p=VisualMeshPrism.certify(u)!!;assertEquals(2,p.axis);assertEquals(8,p.sides.size);assertEquals(VisualMeshPrism.Kind.ORTHOGONAL,p.kind)
        val front=VisualMeshPrism.visible(u,p,View.FRONT,25.0,-25.0)!!
        assertEquals(1,front.size);assertEquals(8,front[0].size)
        val left=VisualMeshPrism.visible(u,p,View.SIDE,25.0,-25.0)!!;assertEquals(2,left.size)
        assertEquals(4,left[0].size);assertTrue(left[0].maxOf{it.second}-left[0].minOf{it.second}<left[1].maxOf{it.second}-left[1].minOf{it.second})
        val top=VisualMeshPrism.visible(u,p,View.TOP,25.0,-25.0)!!;assertEquals(3,top.size)
        val iso=VisualMeshPrism.visible(u,p,View.ROTATE,25.0,-25.0)!!;assertTrue(iso.isNotEmpty())
        assertEquals(iso,VisualMeshPrism.visible(u,p,View.ROTATE,25.0,-25.0))
    }
    @Test fun rejectsOpenMismatchNearPlaneCrossingAndBadWinding(){
        assertNull(VisualMeshPrism.certify(u.copy(triangles=u.triangles.dropLast(1))))
        val modified=u.vertices.toMutableList();modified[8]=V(0.0,0.0,2.000000001)
        assertNull(VisualMeshPrism.certify(u.copy(vertices=modified)))
        val diagonal=u.vertices.toMutableList();diagonal[3]=V(3.1,4.0,0.0);diagonal[11]=V(3.1,4.0,2.0)
        assertEquals(VisualMeshPrism.Kind.NONORTHOGONAL,VisualMeshPrism.certify(u.copy(vertices=diagonal))?.kind)
        val t=u.triangles.first();assertNull(VisualMeshPrism.certify(u.copy(triangles=listOf(Triangle(t.a,t.c,t.b))+u.triangles.drop(1))))
    }
    @Test fun certifiesDartAndShearedLUWithoutReconstructingCoordinates(){
        val dart=prism(listOf(0.0 to 0.0,3.0 to 0.0,1.0 to 1.0,0.0 to 3.0),listOf(Triangle(0,1,2),Triangle(0,2,3)))
        for (m in listOf(dart,shear(l),shear(u))){
            val before=m.copy(vertices=m.vertices.toList(),triangles=m.triangles.toList());val n=m.vertices.size/2
            assertNull(VisualMeshSolid.certify(m))
            val proof=VisualMeshPrism.certify(m)!!;assertEquals(VisualMeshPrism.Kind.NONORTHOGONAL,proof.kind)
            assertEquals(n,proof.sides.size);assertEquals(listOf(n,n),proof.caps.map{it.boundary.size})
            val reversed=m.copy(triangles=m.triangles.map{Triangle(it.a,it.c,it.b)})
            assertEquals(VisualMeshPrism.Kind.NONORTHOGONAL,VisualMeshPrism.certify(reversed)?.kind)
            val permuted=m.copy(vertices=m.vertices.map{V(it.y,it.z,it.x)})
            assertEquals(1,VisualMeshPrism.certify(permuted)?.axis)
            val front=VisualMeshPrism.visible(m,proof,View.FRONT,70.0,-35.0)!!
            assertEquals(1,front.size);assertEquals(n,front.single().distinct().size)
            for(view in View.values()){
                val polys=VisualMeshPrism.visible(m,proof,view,70.0,-35.0)!!
                assertTrue(polys.isNotEmpty());assertTrue(polys.size<m.triangles.size)
                val originals=VisualMeshContract.project(m,view,70.0,-35.0).toSet()
                assertTrue(polys.flatten().all{it in originals})
            }
            assertEquals(before,m)
        }
    }
    @Test fun rejectsNearContactHoleAndShiftedOrCrossingRings(){
        fun notch(x:Double)=prism(listOf(0.0 to 0.0,4.0 to 0.0,4.0 to 4.0,x to 3.5,3.0 to 1.0,1.0 to 1.0,1.0 to 4.0,0.0 to 4.0),caps)
        assertEquals(VisualMeshPrism.Kind.NONORTHOGONAL,VisualMeshPrism.certify(notch(1.1))?.kind)
        for(x in listOf(1.0,1.00000001)){assertNull(VisualMeshPrism.certify(notch(x)));assertNull(VisualMeshSolid.certify(notch(x)))}
        val ample=notch(1.1);assertNull(VisualMeshPrism.certify(ample.copy(vertices=ample.vertices.mapIndexed{i,v->if(i>=8)V(v.x+1,v.y,v.z)else v})))
        val annularRing=listOf(0.0 to 0.0,4.0 to 0.0,4.0 to 4.0,0.0 to 4.0,1.0 to 1.0,3.0 to 1.0,3.0 to 3.0,1.0 to 3.0)
        val n=annularRing.size;val faces=ArrayList<Triangle>()
        for(i in 0..3){val j=(i+1)%4;val a=i+4;val b=j+4;val ts=listOf(Triangle(i,j,b),Triangle(i,b,a))
            faces.addAll(ts.map{Triangle(it.a,it.c,it.b)});faces.addAll(ts.map{Triangle(it.a+n,it.b+n,it.c+n)})
            faces.addAll(listOf(Triangle(i,j,j+n),Triangle(i,j+n,i+n),Triangle(b,a,a+n),Triangle(b,a+n,b+n)))
        }
        assertNull(VisualMeshPrism.certify(Mesh(annularRing.map{V(it.first,it.second,0.0)}+annularRing.map{V(it.first,it.second,2.0)},faces)))
        val crossing=l.vertices.toMutableList();for(offset in listOf(0,6)){val a=crossing[1+offset];crossing[1+offset]=crossing[3+offset];crossing[3+offset]=a}
        assertNull(VisualMeshPrism.certify(l.copy(vertices=crossing)))
        val repeated=l.vertices.toMutableList();for(offset in listOf(0,6))repeated[1+offset]=repeated[offset]
        assertNull(VisualMeshPrism.certify(l.copy(vertices=repeated)))
        assertNull(VisualMeshPrism.certify(l.copy(vertices=l.vertices.map{V(it.x,it.y,it.z*1e-9)})))
        assertNull(VisualMeshPrism.certify(u.copy(triangles=listOf(Triangle(0,6,1))+u.triangles.drop(1))))
    }
    @Test fun axisSwapAndGlobalReversalStillSafe(){
        val swapped=u.copy(vertices=u.vertices.map{V(it.z,it.x,it.y)},triangles=u.triangles.map{Triangle(it.a,it.c,it.b)})
        val p=VisualMeshPrism.certify(swapped)!!;assertEquals(0,p.axis)
        assertEquals(2,p.caps.size);assertEquals(8,p.sides.size)
        assertNotNull(VisualMeshPrism.visible(swapped,p,View.SIDE,0.0,0.0))
    }
}