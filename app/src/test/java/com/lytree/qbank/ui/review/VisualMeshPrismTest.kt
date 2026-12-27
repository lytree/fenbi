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
    private val u=Mesh(ring.map{V(it.first,it.second,0.0)}+ring.map{V(it.first,it.second,2.0)},
        caps.map{Triangle(it.a,it.c,it.b)}+caps.map{Triangle(it.a+8,it.b+8,it.c+8)}+ring.indices.flatMap{i->val j=(i+1)%8;listOf(Triangle(i,j,j+8),Triangle(i,j+8,i+8))})
    @Test fun certifiesUPrismAndDepthOrdersOrthographic(){
        assertNull(VisualMeshSolid.certify(u))
        val p=VisualMeshPrism.certify(u)!!;assertEquals(2,p.axis);assertEquals(8,p.sides.size)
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
        assertNull(VisualMeshPrism.certify(u.copy(vertices=diagonal)))
        val t=u.triangles.first();assertNull(VisualMeshPrism.certify(u.copy(triangles=listOf(Triangle(t.a,t.c,t.b))+u.triangles.drop(1))))
    }
    @Test fun axisSwapAndGlobalReversalStillSafe(){
        val swapped=u.copy(vertices=u.vertices.map{V(it.z,it.x,it.y)},triangles=u.triangles.map{Triangle(it.a,it.c,it.b)})
        val p=VisualMeshPrism.certify(swapped)!!;assertEquals(0,p.axis)
        assertEquals(2,p.caps.size);assertEquals(8,p.sides.size)
        assertNotNull(VisualMeshPrism.visible(swapped,p,View.SIDE,0.0,0.0))
    }
}