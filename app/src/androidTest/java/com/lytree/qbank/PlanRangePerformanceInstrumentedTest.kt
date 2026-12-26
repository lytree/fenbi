package com.lytree.qbank

import android.database.sqlite.SQLiteDatabase
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.db.*
import com.lytree.qbank.ui.study.PlanState
import org.json.JSONObject
import org.junit.Test
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.runner.RunWith
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class PlanRangePerformanceInstrumentedTest {
    @Test fun actualSqlTenThousandRowsPrefilterWithExactHistoricalDay(){
        val args=InstrumentationRegistry.getArguments()
        assumeTrue(InstrumentationRegistry.getInstrumentation().targetContext.packageName.endsWith(".m2stage")&&args.getString("studyPerfQa")=="true")
        SQLiteDatabase.create(null).use{sql->
            StudyStore.createSchema(sql);ContrastStore.createSchema(sql)
            val owner=StudyStore.Owner("local:perf",false)
            val day=LocalDate.parse("2026-12-26")
            val midnight=day.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
            val timeline=JSONObject().put("zoneId","Asia/Shanghai").put("clockZoneId","UTC")
                .put("zoneChanges",org.json.JSONArray().put(JSONObject().put("from","UTC").put("to","Asia/Shanghai").put("at",midnight)))
            sql.beginTransaction()
            try{
                repeat(10000){i->
                    val at=if(i<12)midnight-8*3600000L+i*3600000L else midnight-(10+i%365)*86400000L
                    val gid=UUID(7,i.toLong()+1).toString()
                    val raw=JSONObject().put("finishedAt",at).toString()
                    val state=if(i%2==0)"synced"else"pending"
                    sql.execSQL("INSERT INTO study_sessions VALUES(?,?,?,?,?,?,?)",arrayOf(owner.key,gid,raw,1,midnight,0,state))
                    sql.execSQL("INSERT INTO contrast_sessions(owner,entity,gid,payload,rev,updated_at,deleted,state) VALUES(?,?,?,?,?,?,?,?)",
                        arrayOf(owner.key,"contrast_session",gid,raw,1,midnight,0,state))
                }
                sql.setTransactionSuccessful()
            }finally{sql.endTransaction()}
            val calc=StudyStore(sql);val contrast=ContrastStore(sql)
            val lo=day.minusDays(2).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
            val hi=day.plusDays(3).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
            val start=System.nanoTime()
            val expected=calc.rows(owner).filter{it.state!="synced"&&PlanState.dateAt(timeline,it.payload.getLong("finishedAt"))==day}.map{it.gid}.toSet()
            val oldContrast=contrast.rows(owner).filter{it.state!="synced"&&PlanState.dateAt(timeline,it.payload.getLong("finishedAt"))==day}.map{it.gid}.toSet()
            val fullNs=System.nanoTime()-start
            val begin=System.nanoTime()
            val selected=calc.rowsInFinishedRange(owner,lo,hi,true)
            val selectedContrast=contrast.rowsInFinishedRange(owner,lo,hi,true)
            val actual=selected.filter{PlanState.dateAt(timeline,it.payload.getLong("finishedAt"))==day}.map{it.gid}.toSet()
            val actualContrast=selectedContrast.filter{PlanState.dateAt(timeline,it.payload.getLong("finishedAt"))==day}.map{it.gid}.toSet()
            val filteredNs=System.nanoTime()-begin
            assertEquals(expected,actual);assertEquals(oldContrast,actualContrast)
            assertTrue(selected.size<=12&&selectedContrast.size<=12)
            android.util.Log.i("StudyPlanPerf","Android SQLite two 10000-row histories: parsed candidates ${selected.size+selectedContrast.size}, full=${fullNs/1_000_000.0}ms filtered=${filteredNs/1_000_000.0}ms; exact historical day equal")
        }
    }
}