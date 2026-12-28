package com.lytree.qbank
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.ai.*
import com.lytree.qbank.data.cloud.CloudSync
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
@RunWith(AndroidJUnit4::class)
class CenterReportModesInstrumentedTest {
 @Test fun actualWebStateScopesAndRevisionConflict(){
  val ins=InstrumentationRegistry.getInstrumentation();val ctx=ins.targetContext;val a=InstrumentationRegistry.getArguments()
  assumeTrue(ctx.packageName.endsWith(".bankqa")&&a.getString("centerModeQa")=="true")
  require(a.getString("base")=="http://127.0.0.1:38621")
  runBlocking {
   val s=CloudSync.login(ctx,a.getString("base")!!,a.getString("identifier")!!,a.getString("password")!!)
   val api=AiCenterReportModeStore(ctx)
   val original=api.load("qa-paper",setOf("申论"))
   assertEquals("qa-lib",original.library)
   try{
    var snapshot=api.save(original,"global","",AiReportMode.STANDARD)
    snapshot=api.save(snapshot,"subject","申论",AiReportMode.DEEP)
    snapshot=api.save(snapshot,"library","",AiReportMode.SIMPLE)
    val fresh=api.load("qa-paper",setOf("申论"))
    assertEquals(AiReportMode.SIMPLE,fresh.resolve(null,"申论"))
    assertEquals(AiReportMode.DEEP,fresh.resolve(AiReportMode.DEEP,"申论"))
    val conflict=runCatching{api.save(original,"library","",AiReportMode.DEEP)}.exceptionOrNull()
    assertTrue(conflict is AiHttpError && conflict.statusCode==409)
    snapshot=api.save(fresh,"library","",null)
    assertEquals(AiReportMode.DEEP,snapshot.resolve(null,"申论"))
    snapshot=api.save(snapshot,"subject","申论",null)
    assertEquals(AiReportMode.STANDARD,snapshot.resolve(null,"申论"))
    val missing=api.load("no-such-paper-qa",setOf("申论"))
    assertEquals("",missing.library)
    assertTrue(runCatching{api.save(missing,"library","",AiReportMode.SIMPLE)}.isFailure)
   }finally {
    var latest=api.load("qa-paper",setOf("申论"))
    latest=api.save(latest,"library","",original.rows[original.key("library")]?.mode)
    latest=api.save(latest,"subject","申论",original.rows[original.key("subject","申论")]?.mode)
    api.save(latest,"global","",original.rows[original.key("global")]?.mode)
    CloudSync.clear(ctx)
   }
  }
 }
}
