package com.lytree.qbank.engine

/** M0 prototype for M4. Inject a monotonic clock; no change to existing examination timer or persisted scores. */
class StudyMonotonicTimer(private val clock: () -> Long) {
    private val durations = linkedMapOf<String,Long>()
    private var key: String? = null
    private var since: Long? = null
    fun switchTo(target: String?) {
        if (key == target) return
        settle()
        key = target
        since = if (target == null) null else clock()
    }
    fun snapshot(): Map<String,Long> {
        settle()
        return durations.toMap()
    }
    private fun settle() {
        val current = key ?: return
        val start = since ?: return
        val now = clock()
        if(now >= start) {
            durations[current] = (durations[current] ?: 0L) + now - start
            since = now
        }
    }
}
