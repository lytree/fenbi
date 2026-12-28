package com.lytree.qbank.contracts

import com.lytree.qbank.engine.EssayTrainingPolicy as P
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

class EssayTrainingP0ContractTest {
    private val root = generateSequence(File(requireNotNull(System.getProperty("user.dir")))) { it.parentFile }
        .first { File(it, "tools/contracts/essay-training-vectors.json").isFile }
    private val vectors = JSONObject(File(root, "tools/contracts/essay-training-vectors.json").readText())
    private fun JSONObject.rows(key: String): List<JSONObject> =
        getJSONArray(key).let { a -> (0 until a.length()).map { a.getJSONObject(it) } }
    private fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }

    @Test fun unicodeAndCutoffVectors() {
        for (v in vectors.rows("wordCounts")) assertEquals(v.getInt("expected"),P.countWords(v.getString("text")))
        for (v in vectors.rows("receipt")) assertEquals(v.getBoolean("expected"),
            P.canReceive(v.getString("mode"),v.getBoolean("submitted"),v.getLong("now"),v.getLong("deadline")))
        for (v in vectors.rows("tools")) assertEquals(v.getBoolean("expected"),
            P.canUseStudyTools(v.getString("mode"),v.getBoolean("submitted")))
        for (v in vectors.rows("grade")) assertEquals(v.getBoolean("expected"),
            P.canGrade(v.getBoolean("submitted"),v.getString("text"),v.getInt("frozenPageCount")))
    }

    @Test fun defaultMaterialsUseQuestionKindWithoutRewritingLinks() {
        val p=vectors.getJSONObject("configuration")
        val all=p.rows("materials").map{it.getString("gid")}
        for(v in vectors.rows("materialDefaults")) {
            val q=p.rows("questions").first{it.getString("gid")==v.getString("qid")}
            val linked=q.getJSONArray("materialGids").strings()
            assertEquals(v.getJSONArray("expected").strings(),P.defaultGradeMaterials(q.getString("kind"),all,linked))
            assertEquals(linked,q.getJSONArray("materialGids").strings())
        }
    }
}
