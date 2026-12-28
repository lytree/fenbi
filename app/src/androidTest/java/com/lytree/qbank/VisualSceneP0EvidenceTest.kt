package com.lytree.qbank

import android.content.Intent
import android.graphics.BitmapFactory
import android.os.Build
import android.os.SystemClock
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.lytree.qbank.ui.MainActivity
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Standalone renderer feasibility only, not the production review flow.
 * Explicit opt-in restricted to independently named QA package. Never starts an exam.
 */
@RunWith(AndroidJUnit4::class)
class VisualSceneP0EvidenceTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val url = "https://visual-p0.invalid/index.html"
    private lateinit var web: WebView
    private var visualRequestId = 0L

    @Test
    fun localCubeNetIsInteractiveWithoutNetworkOrHostBridge() {
        assumeTrue(inst.targetContext.packageName.endsWith(".bankqa") &&
            InstrumentationRegistry.getArguments().getString("visualP0") == "true")
        assumeTrue("frame-commit evidence requires API 29+", Build.VERSION.SDK_INT >= 29)
        val intent = Intent(inst.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra("visual_p0", true)
        inst.startActivitySync(intent)
        val activity = UiTestSync.awaitActivity(MainActivity::class.java, "isolated Visual P0 host") {
            it.intent.getBooleanExtra("visual_p0", false)
        }
        val start = SystemClock.elapsedRealtime()
        try {
            UiTestSync.main {
                web = WebView(activity)
                web.settings.apply {
                    javaScriptEnabled = true // required by bundled offline renderer; never evaluate user scripts
                    allowFileAccess = false
                    allowContentAccess = false
                    allowFileAccessFromFileURLs = false
                    allowUniversalAccessFromFileURLs = false
                    blockNetworkLoads = true
                    domStorageEnabled = false
                    javaScriptCanOpenWindowsAutomatically = false
                    setSupportMultipleWindows(false)
                    mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
                }
                web.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                        request.url.toString() != url
                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                        val path = request.url.toString().removePrefix("https://visual-p0.invalid/")
                        val mime = when(path) {
                            "index.html" -> "text/html"
                            "scene.js", "fixture.js", "player.js" -> "application/javascript"
                            "player.css" -> "text/css"
                            else -> null
                        }
                        // Test APK assets only. The virtual host is not a real network host.
                        return if (mime != null) WebResourceResponse(mime, "UTF-8",
                            inst.context.assets.open("visual-review-p0/$path"))
                        else WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                            emptyMap(), ByteArrayInputStream(ByteArray(0)))
                    }
                }
                activity.setContentView(web)
                web.loadUrl(url)
            }
            awaitReady()
            val domReadyMs = SystemClock.elapsedRealtime() - start
            val dir = File(inst.targetContext.getExternalFilesDir(null), "visual-review-p0").apply { mkdirs() }
            val device = UiDevice.getInstance(inst)
            val openPixels = captureRenderedScene(device, File(dir,"unfolded.png"))
            val firstScreenshotVerifiedMs = SystemClock.elapsedRealtime() - start
            assertEquals("true", eval("typeof window.FenbiVisualScene==='object'"))
            assertEquals("true", eval("window.FenbiVisualScene.validateScene(window.FenbiCubeFixture).ok"))
            assertEquals("true", eval("window.FenbiVisualScene.canReviewVisual({context:'exam',answerEditable:false,attemptSubmitted:true})"))
            assertEquals("false", eval("window.FenbiVisualScene.canReviewVisual({context:'exam',answerEditable:false,answerConfirmed:true,attemptSubmitted:false})"))
            assertEquals("\"1\"",eval("document.getElementById('close').click();document.getElementById('stage').dataset.progress"))
            assertEquals("\"F3\"",eval("document.querySelector('#faces [data-face=F3]').click();document.getElementById('stage').dataset.selected"))
            val oldYaw = eval("Number(document.getElementById('stage').dataset.yaw)").toDouble()
            val rect = JSONArray(eval("(()=>{const r=document.getElementById('stage').getBoundingClientRect();return [r.left,r.top,r.width,r.height,devicePixelRatio]})()"))
            val pos = IntArray(2)
            UiTestSync.main { web.getLocationOnScreen(pos) }
            val dpr = rect.getDouble(4)
            val x = pos[0] + ((rect.getDouble(0)+rect.getDouble(2)/2)*dpr).toInt()
            val y = pos[1] + ((rect.getDouble(1)+rect.getDouble(3)/2)*dpr).toInt()
            assertTrue("drag actual touchscreen", device.swipe(x,y,x+70,y+25,12))
            UiTestSync.await("camera changed via touch") {
                eval("Number(document.getElementById('stage').dataset.yaw)").toDouble() != oldYaw
            }
            val foldPixels = captureRenderedScene(device, File(dir,"folded.png"))
            assertEquals("\"0|\"",eval("(()=>{document.getElementById('reset').click();const q=document.getElementById('stage').dataset;return q.progress+'|'+q.selected})()"))

            // Real Android System WebView rendering sample, not a production benchmark.
            eval("""window.__p0frames=null;(()=>{let frames=0,sec=0,count=0,samples=[],start=performance.now();const range=document.getElementById('fold');function frame(now){const next=Math.floor((now-start)/1000);if(next>sec){samples.push(count/(next-sec));count=0;sec=next}range.value=String(frames%101);range.dispatchEvent(new Event('input'));frames++;count++;if(now-start<30000){requestAnimationFrame(frame)}else{samples.sort((a,b)=>a-b);window.__p0frames={frames,elapsed:now-start,median:samples[Math.floor(samples.length/2)]}}}requestAnimationFrame(frame)})()""")
            UiTestSync.await("30 second local renderer sample", 43_000) { eval("window.__p0frames!==null")=="true" }
            val performance = JSONObject(eval("window.__p0frames"))
            val fps = performance.getInt("frames") * 1000.0 / performance.getDouble("elapsed")
            assertTrue("frames=$fps",fps>0)
            val reopenDomTimes = ArrayList<Long>()
            val reopenFrameTimes = ArrayList<Long>()
            repeat(20) {
                val t=SystemClock.elapsedRealtime()
                UiTestSync.main { web.loadUrl("about:blank") }
                UiTestSync.await("unloaded frame") { eval("document.getElementById('stage')===null")=="true" }
                UiTestSync.main { web.loadUrl(url) }
                awaitReady()
                reopenDomTimes.add(SystemClock.elapsedRealtime()-t)
                awaitVisualFrame()
                reopenFrameTimes.add(SystemClock.elapsedRealtime()-t)
            }
            val domP95 = reopenDomTimes.sorted()[18]
            val frameP95 = reopenFrameTimes.sorted()[18]
            println("VISUAL_P0 firstDOM=$domReadyMs ms firstScreenshotVerified=$firstScreenshotVerifiedMs ms reopenDOMP95=$domP95 ms reopenFrameCommitP95=$frameP95 ms fpsMean=$fps iterations=20")
            val evidence=JSONObject().put("firstDomReadyMs",domReadyMs).put("firstScreenshotVerifiedMs",firstScreenshotVerifiedMs)
                .put("reopenDomReadyP95Ms",domP95).put("reopenFrameCommitP95Ms",frameP95)
                .put("reopenDomReadyMs",JSONArray(reopenDomTimes)).put("reopenFrameCommitMs",JSONArray(reopenFrameTimes))
                .put("unfoldedStagePurpleSamplePixels",openPixels).put("foldedStagePurpleSamplePixels",foldPixels)
                .put("fpsMean",fps).put("fpsMedian",performance.getDouble("median")).put("frames",performance.getInt("frames")).put("elapsedMs",performance.getDouble("elapsed"))
                .put("webview",UiTestSync.main { if(android.os.Build.VERSION.SDK_INT>=26) WebView.getCurrentWebViewPackage()?.versionName ?: "unknown" else "unknown" })
            File(dir,"metrics.json").writeText(evidence.toString(2))
        } finally {
            UiTestSync.main { if(::web.isInitialized){web.stopLoading();web.destroy()};activity.finish() }
        }
    }
    private fun awaitReady() {
        UiTestSync.await("local six faces") {
            eval("document.querySelectorAll('#stage g[data-face]').length")=="6"
        }
    }
    /** DOM-ready alone does not guarantee pixels are present in the display compositor.
     * WebView's visual-state notification guarantees that its next draw reflects the DOM;
     * then wait for the containing hardware-accelerated frame to be submitted.
     */
    private fun awaitVisualFrame() {
        val committed = CountDownLatch(1)
        UiTestSync.main {
            assertTrue("host must use hardware-accelerated composition", web.isHardwareAccelerated)
            web.postVisualStateCallback(++visualRequestId, object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) {
                    web.viewTreeObserver.registerFrameCommitCallback { committed.countDown() }
                    web.postInvalidateOnAnimation()
                }
            })
        }
        assertTrue("WebView visual frame committed", committed.await(8, TimeUnit.SECONDS))
    }

    /** Capture actual device pixels only after a visual/frame fence. Reject white/blank
     * screenshots rather than claiming DOM-ready implies compositor-ready. Purple
     * samples are counted inside the stage, not the toolbar or Android status bar.
     * Retries wait another actual visual frame, never an arbitrary long sleep.
     */
    private fun captureRenderedScene(device: UiDevice, file: File): Int {
        val rect = JSONArray(eval("(()=>{const r=document.getElementById('stage').getBoundingClientRect();return [r.left,r.top,r.width,r.height,devicePixelRatio]})()"))
        val pos = IntArray(2)
        UiTestSync.main { web.getLocationOnScreen(pos) }
        val dpr = rect.getDouble(4)
        repeat(5) {
            awaitVisualFrame()
            assertTrue("device screenshot captured", device.takeScreenshot(file))
            val bitmap = BitmapFactory.decodeFile(file.absolutePath) ?: error("screenshot is not a PNG")
            val left = (pos[0] + rect.getDouble(0) * dpr).toInt().coerceIn(0,bitmap.width)
            val top = (pos[1] + rect.getDouble(1) * dpr).toInt().coerceIn(0,bitmap.height)
            val right = (pos[0] + (rect.getDouble(0) + rect.getDouble(2))*dpr).toInt().coerceIn(0,bitmap.width)
            val bottom = (pos[1] + (rect.getDouble(1) + rect.getDouble(3))*dpr).toInt().coerceIn(0,bitmap.height)
            assertTrue("visible stage bounds", right > left && bottom > top)
            var samples = 0
            var purple = 0
            try {
                // Renderer uses lavender face fills and dark violet outlines in both themes.
                for(y in top until bottom step 4) for(x in left until right step 4) {
                    val c = bitmap.getPixel(x,y)
                    val r=(c shr 16) and 255; val g=(c shr 8) and 255; val b=c and 255
                    if (r-g>=3 && b-g>=10) purple++
                    samples++
                }
            } finally { bitmap.recycle() }
            if (samples > 0 && purple >= maxOf(25, samples / 200)) return purple
        }
        // Do not leave failed screenshot where it could be mistaken for verified evidence.
        file.delete()
        throw AssertionError("No visible violet geometry in the device stage after five committed frames")
    }

    private fun eval(code:String):String {
        val latch=CountDownLatch(1)
        val result=AtomicReference<String>()
        UiTestSync.main { web.evaluateJavascript(code) { value-> result.set(value);latch.countDown() } }
        assertTrue("renderer callback: $code", latch.await(8,TimeUnit.SECONDS))
        return result.get() ?: "null"
    }
}
