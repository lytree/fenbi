package com.lytree.qbank.ui.review

import com.lytree.qbank.ui.review.VisualMeshContract.Mesh
import com.lytree.qbank.ui.review.VisualMeshContract.V
import com.lytree.qbank.ui.review.VisualMeshContract.Triangle
import com.lytree.qbank.ui.review.VisualMeshContract.View
import org.junit.Assert.*
import org.junit.Test

class VisualMeshSolidTest{
    private val cube=Mesh(
        listOf(V(-1.0,-1.0,-1.0),V(1.0,-1.0,-1.0),V(1.0,1.0,-1.0),V(-1.0,1.0,-1.0),
            V(-1.0,-1.0,1.0),V(1.0,-1.0,1.0),V(1.0,1.0,1.0),V(-1.0,1.0,1.0)),
        listOf(Triangle(0,2,1),Triangle(0,3,2),Triangle(4,5,6),Triangle(4,6,7),
            Triangle(0,1,5),Triangle(0,5,4),Triangle(3,7,6),Triangle(3,6,2),
            Triangle(0,4,7),Triangle(0,7,3),Triangle(1,2,6),Triangle(1,6,5)))
    @Test fun cubeClosedPlanesAndOrthographicOutline(){
        val proof=VisualMeshSolid.certify(cube)!!
        assertEquals(6,proof.faces.size);assertTrue(proof.faces.all{it.boundary.size==4})
        for(view in listOf(View.FRONT,View.TOP,View.SIDE)){
            val visible=VisualMeshSolid.visible(cube,proof,view,25.0,-25.0)
            assertEquals(1,visible.size);assertEquals(4,visible.single().size)
            assertEquals(visible,VisualMeshSolid.visible(cube,proof,view,150.0,60.0))
        }
        assertEquals(3,VisualMeshSolid.visible(cube,proof,View.ROTATE,25.0,-25.0).size)
        val original=VisualMeshSolid.visible(cube,proof,View.ROTATE,25.0,-25.0)
        assertNotEquals(original,VisualMeshSolid.visible(cube,proof,View.ROTATE,80.0,-10.0))
        assertEquals(original,VisualMeshSolid.visible(cube,proof,View.ROTATE,25.0,-25.0))
    }
    @Test fun rejectsOpenWrongWindingDuplicateUnusedAndUncertain(){
        assertNull(VisualMeshSolid.certify(cube.copy(triangles=cube.triangles.dropLast(1))))
        val first=cube.triangles.first();val reversed=Triangle(first.a,first.c,first.b)
        assertNull(VisualMeshSolid.certify(cube.copy(triangles=listOf(reversed)+cube.triangles.drop(1))))
        assertNull(VisualMeshSolid.certify(cube.copy(triangles=cube.triangles+first)))
        assertNull(VisualMeshSolid.certify(cube.copy(vertices=cube.vertices+V(0.0,0.0,0.0))))
        val concave=cube.vertices.toMutableList();concave[6]=V(0.0,0.0,0.0)
        assertNull(VisualMeshSolid.certify(cube.copy(vertices=concave)))
        val near=cube.vertices.toMutableList();near[6]=V(1.000000001,1.0,1.0)
        assertNull(VisualMeshSolid.certify(cube.copy(vertices=near)))
    }
    @Test fun globalInwardWindingStillUsesOutwardSupport(){
        val inverted=cube.copy(triangles=cube.triangles.map{Triangle(it.a,it.c,it.b)})
        val a=VisualMeshSolid.certify(cube)!!;val b=VisualMeshSolid.certify(inverted)!!
        assertTrue(a.faces.all{x->b.faces.any{y->kotlin.math.abs(x.normal.x-y.normal.x)<1e-9&&kotlin.math.abs(x.normal.y-y.normal.y)<1e-9&&kotlin.math.abs(x.normal.z-y.normal.z)<1e-9}})
        assertEquals(3,VisualMeshSolid.visible(inverted,b,View.ROTATE,25.0,-25.0).size)
    }
}