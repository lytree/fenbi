package com.lytree.qbank.engine

import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal
import java.util.UUID

/** M4 frozen configuration; position is the identity, even for repeated questionGid. */
data class PaceExamSection(val key: String, val name: String, val budgetSec: Int) {
    init { require(opaqueText(key) && opaqueText(name) && budgetSec > 0) }
}
data class PaceExamTemplate(
    val name: String,
    val warningSec: Int,
    val sections: List<PaceExamSection>,
    val profileGid: String? = null,
    val profileRev: Int? = null,
) {
    init {
        require(opaqueText(name) && warningSec >= 0 && sections.size in 1..PACE_MAX_ITEMS)
        require(sections.map { it.key }.toSet().size == sections.size)
        require((profileGid == null && profileRev == null) ||
            (profileGid != null && paceUuid(profileGid) && profileRev != null && profileRev > 0))
    }

    internal fun frozenCopy() = copy(sections = sections.toList())
}
data class PaceExamQuestion(val position: Int, val questionGid: String, val sectionKey: String) {
    init { require(position in 0 until PACE_MAX_ITEMS && opaqueText(questionGid) && opaqueText(sectionKey)) }
}
data class PaceExamConfig(
    val template: PaceExamTemplate,
    val questions: List<PaceExamQuestion>,
    val examBudgetSec: Int? = null,
) {
    init {
        require(questions.size in 1..PACE_MAX_ITEMS)
        require(questions.map { it.position }.toSet() == questions.indices.toSet())
        require(questions.map { it.sectionKey }.toSet() == template.sections.map { it.key }.toSet())
        if (examBudgetSec != null) {
            require(examBudgetSec > 0)
            require(template.sections.sumOf { it.budgetSec.toLong() } <= examBudgetSec)
        }
    }

    internal fun frozenCopy() = copy(template = template.frozenCopy(), questions = questions.sortedBy { it.position })
}

/** Null focus means no selected target. Pausing keeps the last focus but stops accumulation. */
sealed interface PaceExamFocus {
    data class Question(val position: Int) : PaceExamFocus
    data object Navigation : PaceExamFocus
}
data class PaceExamWarnings(val warningSeen: Boolean = false, val zeroSeen: Boolean = false) {
    init { require(!zeroSeen || warningSeen) }
}
enum class PaceExamAlarm { WARNING, ZERO }
data class PaceExamNotice(val sectionKey: String, val alarm: PaceExamAlarm)
sealed interface PaceCheckpointSave {
    data object NotDue : PaceCheckpointSave
    data class Saved(val checkpoint: PaceExamCheckpoint) : PaceCheckpointSave
    data class Failed(val checkpoint: PaceExamCheckpoint, val reason: String) : PaceCheckpointSave
}

/** Local draft only. Never sync the checkpoint or save a prior process's monotonic origin. */
data class PaceExamCheckpoint(
    val resultGid: String,
    val draftVersion: Long,
    val checkpointRevision: Long,
    val config: PaceExamConfig,
    val itemTimes: Map<Int, Long>,
    val navigationMs: Long,
    val focus: PaceExamFocus?,
    val wasActive: Boolean,
    val warnings: Map<String, PaceExamWarnings>,
    val finished: Boolean = false,
) {
    init {
        require(paceUuid(resultGid) && validMs(draftVersion) && validMs(checkpointRevision))
        require(itemTimes.keys == config.questions.map { it.position }.toSet())
        require(itemTimes.values.all { validMs(it) } && validMs(navigationMs))
        checkedTotal(itemTimes.values, navigationMs)
        require(warnings.keys == config.template.sections.map { it.key }.toSet())
        require(focus == null || focus == PaceExamFocus.Navigation ||
            focus is PaceExamFocus.Question && focus.position in itemTimes)
        require(!wasActive || focus != null)
        require(!finished || !wasActive)
    }

    val activeMs: Long get() = checkedTotal(itemTimes.values, navigationMs)
    /** Per-module totals exclude navigation. Never assign navigation to a question. */
    fun sectionTotals(): Map<String, Long> = config.template.sections.associate { section ->
        section.key to config.questions.filter { it.sectionKey == section.key }.sumOf { itemTimes.getValue(it.position) }
    }

    internal fun frozenCopy() = copy(config = config.frozenCopy(), itemTimes = itemTimes.toMap(), warnings = warnings.toMap())
}

/**
 * Pure M4 timer. Android production must inject SystemClock.elapsedRealtime.
 *
 * All events settle the previous visible focus using the same monotonic read. A same-target
 * transition is a no-op; background pause preserves focus and resume never charges paused time.
 * Restore ALWAYS starts inactive at a new origin; call resume only after the UI is visible.
 *
 * A checkpoint is due after 5 seconds since the last confirmed write or any change of focus,
 * pause/resume, warning bit or finish. Persist with the existing draft version in the same
 * transaction where possible. A failed writer is explicit and stays due; it must never
 * discard timings. The IO writer must return true only after durable success, not enqueue.
 * Calls should be serialized by the owning exam controller (methods also synchronize).
 */
class PaceExamTimer private constructor(
    initial: PaceExamCheckpoint,
    private val clock: () -> Long,
) {
    companion object {
        const val CHECKPOINT_INTERVAL_MS = 5_000L

        fun start(config: PaceExamConfig, clock: () -> Long,
                  resultGid: String = UUID.randomUUID().toString(), draftVersion: Long = 0): PaceExamTimer {
            val copy = config.frozenCopy()
            return PaceExamTimer(PaceExamCheckpoint(resultGid, draftVersion, 0, copy,
                copy.questions.associate { it.position to 0L }, 0, null, false,
                copy.template.sections.associate { it.key to PaceExamWarnings() }), clock)
        }

        fun restore(checkpoint: PaceExamCheckpoint, clock: () -> Long): PaceExamTimer =
            PaceExamTimer(checkpoint.frozenCopy(), clock)

        /** Exact comparison mirrors server; null means the historical duration is unknown. */
        fun isOverTarget(durationMs: Long?, budgetSec: Int, questionCount: Int): Boolean? {
            if (durationMs == null || !validMs(durationMs) || budgetSec <= 0 || questionCount !in 1..PACE_MAX_ITEMS)
                return null
            // Product fits Long: (2^53-1)*1000<2^63-1.
            return durationMs * questionCount.toLong() > budgetSec.toLong() * 1000
        }

        /** Once per threshold; crossing both at once reports zero, not two alarms. */
        fun warning(previousRemainingMs: Long, remainingMs: Long, budgetSec: Int, warningSec: Int,
                    seen: PaceExamWarnings): Pair<PaceExamWarnings, PaceExamAlarm?> {
            require(budgetSec > 0 && warningSec >= 0)
            if (seen.zeroSeen) return seen to null
            if (previousRemainingMs > 0 && remainingMs <= 0) return PaceExamWarnings(true, true) to PaceExamAlarm.ZERO
            val threshold = warningSec.toLong() * 1000
            if (!seen.warningSeen && warningSec > 0 && warningSec < budgetSec &&
                previousRemainingMs > threshold && remainingMs in 1..threshold)
                return PaceExamWarnings(true, false) to PaceExamAlarm.WARNING
            return seen to null
        }
    }

    private val config = initial.config.frozenCopy()
    private val resultGid = initial.resultGid
    private val times = initial.itemTimes.toMutableMap()
    private val flags = initial.warnings.toMutableMap()
    private val sections = config.template.sections.associateBy { it.key }
    private val questionSections = config.questions.associate { it.position to it.sectionKey }
    private val totals = initial.sectionTotals().toMutableMap()
    private var navigationMs = initial.navigationMs
    private var focus = initial.focus
    private var since: Long? = null
    private var finished = initial.finished
    private var revision = initial.checkpointRevision
    private var draftVersion = initial.draftVersion
    private var lastRead = readInitialClock()
    private var lastSuccessfulSave = lastRead
    private var dirty = initial.checkpointRevision == 0L
    private val notices = ArrayList<PaceExamNotice>()

    private fun readInitialClock(): Long = clock().also { require(it >= 0) }
    private fun readClock(): Long = clock().also {
        require(it >= lastRead) { "Monotonic origin changed; restore from last successful checkpoint" }
        lastRead = it
    }

    @Synchronized
    fun transition(target: PaceExamFocus) {
        require(!finished)
        if (target is PaceExamFocus.Question) require(target.position in times)
        if (since != null && focus == target) return
        val now = readClock()
        settle(now)
        focus = target
        since = now
        dirty = true
    }

    /** Change retained focus without starting a hidden/paused page's clock. */
    @Synchronized
    fun focusWhilePaused(target: PaceExamFocus) {
        require(!finished && since == null)
        if (target is PaceExamFocus.Question) require(target.position in times)
        if (focus != target) { focus = target; dirty = true }
    }

    @Synchronized
    fun pause() {
        if (since == null) return
        settle(readClock())
        since = null
        dirty = true
    }

    @Synchronized
    fun resume() {
        require(!finished)
        if (since != null || focus == null) return
        since = readClock()
        dirty = true
    }

    @Synchronized
    fun tick() { settle(readClock()) }

    private fun settle(now: Long) {
        val start = since ?: return
        val elapsed = now - start
        if (elapsed == 0L) return
        require(elapsed in 0..PACE_MAX_MS)
        // Compute the full new total first; overflow never leaves a partly updated counter.
        val newActive = checkedTotal(times.values, navigationMs) + elapsed
        require(validMs(newActive)) { "Pace duration exceeds shared safe integer" }
        when (val target = focus) {
            PaceExamFocus.Navigation -> navigationMs += elapsed
            is PaceExamFocus.Question -> {
                val section = sections.getValue(questionSections.getValue(target.position))
                val oldTotal = totals.getValue(section.key)
                val newTotal = oldTotal + elapsed
                times[target.position] = times.getValue(target.position) + elapsed
                totals[section.key] = newTotal
                val budgetMs = section.budgetSec.toLong() * 1000
                val (next, alarm) = warning(budgetMs - oldTotal, budgetMs - newTotal,
                    section.budgetSec, config.template.warningSec, flags.getValue(section.key))
                if (alarm != null) {
                    flags[section.key] = next
                    notices.add(PaceExamNotice(section.key, alarm))
                    dirty = true
                }
            }
            null -> error("Active timer has no focus")
        }
        since = now
    }

    /** Alarm markers are durable in checkpoint; notices are consumed only once in this process. */
    @Synchronized
    fun takeAlarms(): List<PaceExamNotice> = notices.toList().also { notices.clear() }

    @Synchronized
    fun snapshot(): PaceExamCheckpoint {
        settle(readClock())
        return snapshotAt(revision, draftVersion)
    }

    private fun snapshotAt(revision: Long, version: Long) = PaceExamCheckpoint(resultGid, version, revision,
        config.frozenCopy(), times.toMap(), navigationMs, focus, since != null, flags.toMap(), finished)

    @Synchronized
    fun needsCheckpoint(): Boolean {
        val now = readClock()
        return dirty || since != null && now - lastSuccessfulSave >= CHECKPOINT_INTERVAL_MS
    }

    /**
     * Sync writer for a serial controller. On failure keep the full live accumulator and
     * retry with a new revision. Only successful writes reset the five-second checkpoint window.
     */
    @Synchronized
    fun persistCheckpoint(version: Long, force: Boolean = false,
                          writer: (PaceExamCheckpoint) -> Boolean): PaceCheckpointSave {
        require(validMs(version) && version >= draftVersion) { "Stale draft version" }
        val now = readClock()
        settle(now)
        if (!force && !dirty && version == draftVersion &&
            (since == null || now - lastSuccessfulSave < CHECKPOINT_INTERVAL_MS)) return PaceCheckpointSave.NotDue
        require(revision < PACE_MAX_MS)
        revision += 1
        draftVersion = version
        val data = snapshotAt(revision, version)
        val failure = try {
            if (writer(data.frozenCopy())) null else "Checkpoint was not committed"
        } catch (ex: Exception) {
            // Do not expose a raw DB error or question content.
            ex.javaClass.simpleName
        }
        return if (failure == null) {
            dirty = false
            lastSuccessfulSave = now
            PaceCheckpointSave.Saved(data)
        } else {
            dirty = true
            PaceCheckpointSave.Failed(data, failure)
        }
    }

    @Synchronized
    fun finish(): PaceExamCheckpoint {
        if (!finished) {
            settle(readClock())
            since = null
            finished = true
            dirty = true
        }
        return snapshotAt(revision, draftVersion)
    }
}

/** Local checkpoint JSON is intentionally separate from the synchronized result payload. */
object PaceExamCheckpointCodec {
    fun encode(c: PaceExamCheckpoint): String = JSONObject().apply {
        put("schemaVersion", 1)
        put("resultGid", c.resultGid)
        put("draftVersion", c.draftVersion)
        put("checkpointRevision", c.checkpointRevision)
        put("profileSnapshot", templateJson(c.config.template))
        put("questionMap", questionMapJson(c.config.questions))
        put("examBudgetSec", c.config.examBudgetSec ?: JSONObject.NULL)
        put("activeMs", c.activeMs)
        put("navigationMs", c.navigationMs)
        put("itemTimes", itemTimesJson(c))
        put("focus", when (val focus = c.focus) {
            null -> JSONObject.NULL
            PaceExamFocus.Navigation -> "navigation"
            is PaceExamFocus.Question -> focus.position
        })
        put("wasActive", c.wasActive)
        put("finished", c.finished)
        put("warnings", JSONObject().apply {
            c.warnings.forEach { (key, flags) -> put(key, JSONObject().apply {
                put("warningSeen", flags.warningSeen)
                put("zeroSeen", flags.zeroSeen)
            }) }
        })
    }.toString()

    fun decode(json: String): PaceExamCheckpoint {
        require(json.toByteArray(Charsets.UTF_8).size <= 1024 * 1024)
        val raw = JSONObject(json)
        require(long(raw, "schemaVersion", 1, 1) == 1L)
        val profile = raw.getJSONObject("profileSnapshot")
        require(long(profile, "schemaVersion", 1, 1) == 1L)
        val sectionArray = profile.getJSONArray("sections")
        require(sectionArray.length() in 1..PACE_MAX_ITEMS)
        val template = PaceExamTemplate(text(profile, "name"), long(profile, "warningSec", 0, Int.MAX_VALUE.toLong()).toInt(),
            List(sectionArray.length()) { i ->
                val s = sectionArray.getJSONObject(i)
                PaceExamSection(text(s, "key"), text(s, "name"), long(s, "budgetSec", 1, Int.MAX_VALUE.toLong()).toInt())
            },
            if (profile.has("profileGid") && !profile.isNull("profileGid")) text(profile, "profileGid") else null,
            if (profile.has("profileRev") && !profile.isNull("profileRev"))
                long(profile, "profileRev", 1, Int.MAX_VALUE.toLong()).toInt() else null)
        val map = raw.getJSONArray("questionMap")
        require(map.length() in 1..PACE_MAX_ITEMS)
        val questions = List(map.length()) { i ->
            val q = map.getJSONObject(i)
            PaceExamQuestion(long(q, "position", 0, PACE_MAX_ITEMS.toLong() - 1).toInt(), text(q, "questionGid"), text(q, "sectionKey"))
        }
        val config = PaceExamConfig(template, questions.sortedBy { it.position },
            if (raw.isNull("examBudgetSec")) null else long(raw, "examBudgetSec", 1, Int.MAX_VALUE.toLong()).toInt())
        val items = raw.getJSONArray("itemTimes")
        require(items.length() == questions.size)
        val byPosition = questions.associateBy { it.position }
        val times = linkedMapOf<Int, Long>()
        repeat(items.length()) { i ->
            val q = items.getJSONObject(i)
            val pos = long(q, "position", 0, PACE_MAX_ITEMS.toLong() - 1).toInt()
            require(times[pos] == null && byPosition[pos]?.questionGid == text(q, "questionGid"))
            // Local checkpoints are generated from actual measured timing, not imported legacy unknowns.
            times[pos] = long(q, "durationMs", 0, PACE_MAX_MS)
        }
        val notices = raw.getJSONObject("warnings")
        val flags = notices.keys().asSequence().associateWith { key ->
            val notice = notices.getJSONObject(key)
            PaceExamWarnings(boolean(notice, "warningSeen"), boolean(notice, "zeroSeen"))
        }
        val focus = raw.get("focus").let {
            when (it) {
                JSONObject.NULL -> null
                "navigation" -> PaceExamFocus.Navigation
                is Number -> PaceExamFocus.Question(long(raw, "focus", 0, PACE_MAX_ITEMS.toLong() - 1).toInt())
                else -> error("Invalid focus")
            }
        }
        val checkpoint = PaceExamCheckpoint(text(raw, "resultGid"), long(raw, "draftVersion", 0, PACE_MAX_MS),
            long(raw, "checkpointRevision", 0, PACE_MAX_MS), config, times,
            long(raw, "navigationMs", 0, PACE_MAX_MS), focus, boolean(raw, "wasActive"), flags, boolean(raw, "finished"))
        require(checkpoint.activeMs == long(raw, "activeMs", 0, PACE_MAX_MS))
        return checkpoint
    }

    /** Only a finished checkpoint may form a result. Attach the actual acknowledged parent gid. */
    fun resultPayload(c: PaceExamCheckpoint, recordGid: String): JSONObject {
        require(c.finished && !c.wasActive && opaqueText(recordGid) && !recordGid.equals(c.resultGid, ignoreCase = true))
        return JSONObject().apply {
            put("schemaVersion", 1)
            put("recordGid", recordGid)
            put("profileSnapshot", templateJson(c.config.template))
            put("questionMap", questionMapJson(c.config.questions))
            put("itemTimes", itemTimesJson(c))
            put("activeMs", c.activeMs)
            put("navigationMs", c.navigationMs)
        }
    }

    private fun templateJson(t: PaceExamTemplate) = JSONObject().apply {
        put("schemaVersion", 1)
        put("name", t.name)
        put("warningSec", t.warningSec)
        t.profileGid?.let { put("profileGid", it) }
        t.profileRev?.let { put("profileRev", it) }
        put("sections", JSONArray(t.sections.map { s -> JSONObject().apply {
            put("key", s.key)
            put("name", s.name)
            put("budgetSec", s.budgetSec)
        } }))
    }
    private fun questionMapJson(qs: List<PaceExamQuestion>) = JSONArray(qs.sortedBy { it.position }.map { q -> JSONObject().apply {
        put("position", q.position)
        put("questionGid", q.questionGid)
        put("sectionKey", q.sectionKey)
    } })
    private fun itemTimesJson(c: PaceExamCheckpoint) = JSONArray(c.config.questions.sortedBy { it.position }.map { q -> JSONObject().apply {
        put("position", q.position)
        put("questionGid", q.questionGid)
        put("durationMs", c.itemTimes.getValue(q.position))
    } })
    private fun text(o: JSONObject, key: String): String = (o.get(key) as? String)?.also { require(opaqueText(it)) }
        ?: error("Invalid field: $key")
    private fun boolean(o: JSONObject, key: String): Boolean = o.get(key) as? Boolean ?: error("Invalid field: $key")
    private fun long(o: JSONObject, key: String, minimum: Long, maximum: Long): Long {
        val number = o.get(key) as? Number ?: error("Invalid integer: $key")
        return BigDecimal(number.toString()).longValueExact().also { require(it in minimum..maximum) }
    }
}

private const val PACE_MAX_ITEMS = 1000
private const val PACE_MAX_MS = 9_007_199_254_740_991L
private fun validMs(value: Long) = value in 0..PACE_MAX_MS
private fun opaqueText(text: String) = text.isNotBlank() && text.length <= 160
private fun paceUuid(gid: String) = gid.length == 36 &&
    runCatching { UUID.fromString(gid).toString().equals(gid, ignoreCase = true) &&
        gid != "00000000-0000-0000-0000-000000000000" }.getOrDefault(false)
private fun checkedTotal(values: Collection<Long>, initial: Long): Long {
    require(validMs(initial))
    return values.fold(initial) { sum, value ->
        require(validMs(value) && value <= PACE_MAX_MS - sum) { "Pace duration exceeds shared safe integer" }
        sum + value
    }
}
