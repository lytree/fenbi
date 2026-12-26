package com.lytree.qbank

import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.study.PlanCounts
import org.junit.Test
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class PlanEstimateSqlTest {
    @Test fun actualSqlPartitionsStringBoundCasesAndMedianThresholds(){
        val db=QBankDb(RuntimeEnvironment.getApplication())
        try {
            val sql=db.writableDatabase
            sql.execSQL("INSERT INTO records(id,name,status,submitted_at,preset,source_type) VALUES(91001,'normal','done',100,'paper_practice','')")
            sql.execSQL("INSERT INTO records(id,name,status,submitted_at,preset,source_type) VALUES(91002,'redo','done',100,'wrong_redo','')")
            sql.execSQL("INSERT INTO records(id,name,status,submitted_at,preset,source_type) VALUES(91003,'legacy','done',101,'','record_wrong')")
            fun row(r:Long,q:Int,seconds:Int,answer:String="A"){
                sql.execSQL("INSERT INTO record_answers(record_id,question_id,user_answer) VALUES(?,?,?)",arrayOf(r,q,answer))
                sql.execSQL("INSERT INTO record_question_times(record_id,question_id,seconds,updated_at) VALUES(?,?,?,?)",arrayOf(r,q,seconds,q))
            }
            repeat(4){row(91001L,it+1,60);row(91002L,it+1,120)}
            assertEquals(4,PlanCounts.recentQuestionSeconds(db,false).size)
            assertEquals(4,PlanCounts.recentQuestionSeconds(db,true).size)
            assertNull(PlanCounts.estimate(PlanCounts.recentQuestionSeconds(db,false),5))
            assertNull(PlanCounts.estimate(PlanCounts.recentQuestionSeconds(db,true),5))
            row(91001,5,60);row(91003,1,120)
            assertEquals(5,PlanCounts.estimate(PlanCounts.recentQuestionSeconds(db,false),5))
            assertEquals(10,PlanCounts.estimate(PlanCounts.recentQuestionSeconds(db,true),5))
            for(i in 6..30){row(91001,i,60);row(91002,i,120)}
            row(91001,31,0);row(91002,31,999,"")
            assertEquals(List(20){60},PlanCounts.recentQuestionSeconds(db,false))
            assertEquals(List(20){120},PlanCounts.recentQuestionSeconds(db,true))
            assertEquals(20,PlanCounts.estimate(PlanCounts.recentQuestionSeconds(db,false),20))
            assertEquals(40,PlanCounts.estimate(PlanCounts.recentQuestionSeconds(db,true),20))
        }finally{db.close()}
    }
}