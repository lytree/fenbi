package com.lytree.qbank.data.db

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.CloudSync
import org.json.JSONObject
import java.security.MessageDigest

/** Evidence from authenticated paper download only. Never derived from paper/content sync revisions. */
object PrivateQuestionEvidence {
    const val VERSION = 2
    data class Owner(val center: String, val account: String, val identifier: String) {
        companion object {
            fun of(session: CloudSync.Session): Owner? = session.accountId?.takeIf { it.isNotBlank() }
                ?.let { Owner(session.baseUrl, it, session.identifier) }
        }
    }
    data class Download(val owner: Owner, val paper: String, val question: String, val revision: Int, val snapshot: String)
    data class Frozen(val download: Download, val record: String, val position: Int, val canonical: String, val localHash: String)
    private val hashPattern = Regex("^[a-f0-9]{64}$")
    fun hash(raw: String): String = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }

    fun capture(owner: Owner, paper: String, raw: JSONObject): Download? {
        if(owner.center.isBlank()||owner.account.isBlank()||owner.identifier.isBlank()||paper.isBlank()||raw.opt("paperGid") !is String)return null
        val revision = raw.opt("rev") as? Number ?: return null
        val rev = revision.toInt()
        if (rev <= 0 || revision.toDouble() != rev.toDouble() || raw.optString("paperGid") != paper ||
            raw.opt("gid") !is String || raw.optString("gid").isBlank() || raw.opt("disabled") != false || raw.optString("type") !in setOf("subjective","single","multi","judge","truefalse") ||
            raw.opt("stem") !is String || raw.optJSONArray("options") == null ||
            (raw.opt("score") as? Number)?.toDouble()?.let { it.isFinite() && it > 0 } != true ||
            listOf("material","answer","analysis","knowledge","subject","keywords","optionLayout").any { raw.opt(it) !is String } ||
            !raw.has("responseJson") || !raw.has("gradingJson")) return null
        return Download(owner,paper,raw.getString("gid"),rev,raw.toString())
    }

    fun createSchema(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE IF NOT EXISTS private_question_download_evidence(
            paper_id INTEGER NOT NULL, question_id INTEGER NOT NULL, center TEXT NOT NULL, account TEXT NOT NULL,
            identifier TEXT NOT NULL, paper_gid TEXT NOT NULL, question_gid TEXT NOT NULL,
            source_rev INTEGER NOT NULL, snapshot TEXT NOT NULL, local_hash TEXT NOT NULL,
            PRIMARY KEY(paper_id,question_id))""")
        db.execSQL("""CREATE TABLE IF NOT EXISTS private_session_question_evidence(
            record_id INTEGER NOT NULL, question_id INTEGER NOT NULL, center TEXT NOT NULL, account TEXT NOT NULL,
            identifier TEXT NOT NULL, paper_gid TEXT NOT NULL, question_gid TEXT NOT NULL,
            source_rev INTEGER NOT NULL, snapshot TEXT NOT NULL, local_hash TEXT NOT NULL, record_gid TEXT NOT NULL,
            position INTEGER NOT NULL, canonical TEXT NOT NULL DEFAULT '', PRIMARY KEY(record_id,question_id))""")
    }

    fun clearDownload(db: SQLiteDatabase,paperId: Long) {
        db.delete("private_question_download_evidence","paper_id = ?",arrayOf(paperId.toString()))
    }
    private fun values(d: Download, questionId: Long, localHash: String) = ContentValues().apply {
        put("question_id",questionId);put("center",d.owner.center);put("account",d.owner.account)
        put("identifier",d.owner.identifier);put("paper_gid",d.paper);put("question_gid",d.question)
        put("source_rev",d.revision);put("snapshot",d.snapshot);put("local_hash",localHash)
    }
    fun install(db: SQLiteDatabase,paperId: Long,questionId: Long,d: Download,localHash: String) {
        require(capture(d.owner,d.paper,JSONObject(d.snapshot))==d && hashPattern.matches(localHash))
        db.insertOrThrow("private_question_download_evidence",null,values(d,questionId,localHash).apply{put("paper_id",paperId)})
    }

    /** All four identities and the exact local normalized representation must still match at session freeze. */
    fun freeze(db: SQLiteDatabase, owner: Owner, paperId: Long, qid: Long, paper: String, question: String,
               recordId: Long, record: String, position: Int, localHash: String) {
        val d=db.rawQuery("""SELECT center,account,identifier,paper_gid,question_gid,source_rev,snapshot,local_hash
            FROM private_question_download_evidence WHERE paper_id=? AND question_id=?""",arrayOf(paperId.toString(),qid.toString())).use{c->
            require(c.moveToFirst() && c.getString(7)==localHash){"权威题面证据缺失或题面已变化，请重新下载试卷"}
            Download(Owner(c.getString(0),c.getString(1),c.getString(2)),c.getString(3),c.getString(4),c.getInt(5),c.getString(6))
        }
        require(d.owner==owner&&d.paper==paper&&d.question==question&&capture(owner,paper,JSONObject(d.snapshot))==d){"下载题面来源不匹配，请重新下载试卷"}
        db.insertOrThrow("private_session_question_evidence",null,values(d,qid,localHash).apply {
            put("record_id",recordId);put("record_gid",record);put("position",position)
        })
    }

    fun frozen(db: SQLiteDatabase,rid: Long,qid: Long): Frozen? =
        db.rawQuery("""SELECT center,account,identifier,paper_gid,question_gid,source_rev,snapshot,record_gid,position,canonical,local_hash
            FROM private_session_question_evidence WHERE record_id=? AND question_id=?""",arrayOf(rid.toString(),qid.toString())).use { c ->
            if(!c.moveToFirst())null else Frozen(Download(Owner(c.getString(0),c.getString(1),c.getString(2)),c.getString(3),c.getString(4),c.getInt(5),c.getString(6)),c.getString(7),c.getInt(8),c.getString(9),c.getString(10))
        }

    fun matchesReceipt(f: Frozen, receipt: JSONObject?): Boolean = receipt != null &&
        receipt.optInt("privateSnapshotVersion")==VERSION && receipt.optInt("sourceQuestionRev")==f.download.revision &&
        receipt.optString("recordGid")==f.record && receipt.optString("questionGid")==f.download.question &&
        receipt.optString("sourcePaperGid")==f.download.paper && receipt.optString("sourceScopeKey")=="private-paper" &&
        receipt.optInt("position",-1)==f.position && hashPattern.matches(receipt.optString("contentFingerprint")) &&
        (f.canonical.isEmpty() || f.canonical==receipt.optString("contentFingerprint"))

    fun acknowledge(db: SQLiteDatabase,rid: Long,qid: Long,owner: Owner,receipt: JSONObject?): Boolean {
        val frozen=frozen(db,rid,qid)?:return false
        if(frozen.download.owner!=owner||!matchesReceipt(frozen,receipt))return false
        return db.update("private_session_question_evidence",ContentValues().apply{
            put("canonical",receipt!!.getString("contentFingerprint"))
        },"record_id=? AND question_id=?",arrayOf(rid.toString(),qid.toString()))==1
    }
}
