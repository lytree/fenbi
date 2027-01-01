package com.lytree.qbank.data.db

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.lytree.qbank.data.model.AnswerDecodeResult
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.data.model.PaperKind
import com.lytree.qbank.data.model.PaperProfile
import com.lytree.qbank.data.model.PaperRef
import com.lytree.qbank.data.model.PaperSetTree
import com.lytree.qbank.data.model.ProgressAnswerEnvelope
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.data.model.TaskKind
import com.lytree.qbank.data.model.ReviewStatus
import com.lytree.qbank.data.model.GradingSpec
import com.lytree.qbank.data.model.SessionHeader
import com.lytree.qbank.data.model.SessionItem
import com.lytree.qbank.data.model.SessionItemSpec
import com.lytree.qbank.data.model.Word
import com.lytree.qbank.data.model.WordTagCount
import com.lytree.qbank.data.model.mergeAnswerStates
import com.lytree.qbank.data.offline.CatalogSet
import com.lytree.qbank.data.offline.ContentVersion
import com.lytree.qbank.data.offline.DownloadTask
import com.lytree.qbank.data.offline.hasContentUpdate
import com.lytree.qbank.engine.Judge
import com.lytree.qbank.engine.Policy
import com.lytree.qbank.engine.ReviewScheduler
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID

/**
 * 全库检索条件。字段为空表示不限制；[missing] 支持 answer / analysis / knowledge。
 *
 * [setId] 与 [paperId] 同时存在时取交集；Web 端「本卷 / 本组 / 全库」只是切换这两个值。
 */
data class QuestionSearchQuery(
    val text: String = "",
    val type: String? = null,
    val profile: String? = null,
    val subject: String? = null,
    val difficulty: Int? = null,
    val missing: String? = null,
    val includeDisabled: Boolean = false,
    val setId: Long? = null,
    val paperId: Long? = null,
    val offset: Int = 0,
    val limit: Int = 50,
)

/**
 * 试卷列表筛选。字段为空表示不限制，多个条件按 AND 组合。
 *
 * [subject] 匹配卷内至少一道题的模块，用来按「学科/模块」筛选；它不替代课程卷型 [profile]。
 */
data class PaperFilter(
    val sourceKind: PaperKind? = null,
    val examYear: String = "",
    val examRegion: String = "",
    val profile: PaperProfile? = null,
    val subject: String = "",
    val includeDisabled: Boolean = false,
)

/** 学习概览：记录页顶部的一排汇总指标（只读，不参与同步）。 */
data class StudyOverview(
    val doneSessions: Int = 0,
    val answeredTotal: Int = 0,
    /** 0..1，没有作答时为 0 */
    val correctRate: Double = 0.0,
    val wrongCount: Int = 0,
    val favoriteCount: Int = 0,
    /** 连续学习天数：今天或昨天有记录才算连着 */
    val streakDays: Int = 0,
    /** 今天开始的会话里已作答的题数（草稿中的有效答案也计入） */
    val todayAnswered: Int = 0,
    /** 其中判为完全正确的题数 */
    val todayCorrect: Int = 0,
    /** 今日已交卷且已判分的作答数，作为今日正确率分母；不含草稿和待评题 */
    val todayGraded: Int = 0,
)

/** 一条会话草稿：结构化答案 + 标记/用时，按 `record_id + question_id` 隔离。 */
data class DraftAnswerRow(
    val questionId: Long,
    val answerJson: String,
    val userAnswer: String,
    val marked: Boolean,
    val spentSec: Int,
    val clientUpdatedAt: Long,
    val dirty: Boolean,
)

/**
 * 本地变更日志的一条（docs/20 P4）。
 *
 * [gid] 是服务端全局 id，[localId] 只在本机有效；上行时按实体从本地表取最新内容组装 payload。
 */
data class SyncChange(
    val id: Long,
    val entity: String,
    val localId: Long,
    val gid: String,
    val op: String,
    val rev: Int,
    val updatedAt: Long,
    /** 记录逐题变更时的题目本地 id；其它实体为 0。 */
    val refId: Long = 0,
)

/** 检索命中：题目本体 + 首个关联卷位置，Web 用它决定「打开哪一卷、跳到哪一题」。 */
data class QuestionSearchHit(
    val question: Question,
    val paperId: Long,
    val paperName: String,
    val paperProfile: String,
    val setId: Long,
    val setTitle: String,
    val position: Int,
)

/**
 * 本地试卷存储。用原生 SQLiteOpenHelper，不引入 Room，避免注解处理器带来的构建复杂度。
 */
class QBankDb(context: Context) : SQLiteOpenHelper(context, DB_NAME, null, DB_VERSION) {
    private val syncContext = context.applicationContext

    override fun onCreate(db: SQLiteDatabase) {
        createPaperTables(db)
        db.execSQL("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT DEFAULT '')")
        db.execSQL("CREATE TABLE inks(question_id INTEGER PRIMARY KEY, strokes TEXT DEFAULT '')")
        db.execSQL("CREATE TABLE notes(question_id INTEGER PRIMARY KEY, note TEXT DEFAULT '')")
        createV3Tables(db)
        createV4Tables(db)
        createV7Tables(db)
        createV8Columns(db)
        createV10Tables(db)
        createV11Tables(db)
        createV13Tables(db)
        createV14Columns(db)
        createV15Columns(db)
        createV16Columns(db)
        createV17Schema(db)
        createV18Columns(db)
        createV19Schema(db)
        createV20SyncColumns(db)
        createV21SessionSchema(db)
        createV22DraftColumns(db)
        createV23GradingColumns(db)
        createV24OfflineSchema(db)
        createV25SetOrder(db)
        createV26SetParent(db)
        createV27LocalArchive(db)
        createV28PaperOrder(db)
        createV29History(db)
        StudyStore.createSchema(db)
        PaceStore.createSchema(db)
        ContrastStore.createSchema(db)
        PrivateQuestionEvidence.createSchema(db)
    }

    /**
     * 题目 / 试卷 / 作答记录这几张核心表。
     *
     * 没有 `banks`：一份试卷就是一份卷，题目通过 `paper_questions` 挂到卷上。
     * 导入时一题一行写进 `questions`，同一份文件只落一份题；错题重练另建一份卷时
     * 复用原有题目行（多对多），收藏、笔记、笔迹因此能跨卷延续。
     */
    private fun createPaperTables(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS questions(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                type TEXT NOT NULL,
                stem TEXT NOT NULL,
                material TEXT DEFAULT '',
                options TEXT DEFAULT '',
                answer TEXT NOT NULL,
                analysis TEXT DEFAULT '',
                knowledge TEXT DEFAULT '',
                difficulty INTEGER DEFAULT 0,
                region TEXT DEFAULT '',
                subject TEXT DEFAULT '',
                source TEXT DEFAULT '',
                year TEXT DEFAULT '',
                score REAL DEFAULT 1.0,
                keywords TEXT DEFAULT '',
                option_layout TEXT NOT NULL DEFAULT ''
            )""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_q_knowledge ON questions(knowledge)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_q_type ON questions(type)")
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS papers(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                created_at INTEGER DEFAULT 0,
                duration_min INTEGER DEFAULT 0,
                mode TEXT DEFAULT ''
            )""".trimIndent()
        )
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS paper_questions(
                paper_id INTEGER NOT NULL,
                question_id INTEGER NOT NULL,
                position INTEGER NOT NULL,
                PRIMARY KEY(paper_id, question_id)
            )""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_pq_question ON paper_questions(question_id)")
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS records(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                paper_id INTEGER DEFAULT 0,
                name TEXT DEFAULT '',
                mode TEXT DEFAULT '',
                started_at INTEGER DEFAULT 0,
                submitted_at INTEGER DEFAULT 0,
                duration_sec INTEGER DEFAULT 0,
                total_count INTEGER DEFAULT 0,
                answered_count INTEGER DEFAULT 0,
                correct_count INTEGER DEFAULT 0,
                partial_count INTEGER DEFAULT 0,
                score REAL DEFAULT 0.0,
                full_score REAL DEFAULT 0.0,
                marked TEXT DEFAULT '',
                status TEXT DEFAULT 'done'
            )""".trimIndent()
        )
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS record_answers(
                record_id INTEGER NOT NULL,
                question_id INTEGER NOT NULL,
                user_answer TEXT DEFAULT '',
                earned REAL DEFAULT 0.0,
                correct INTEGER DEFAULT 0,
                PRIMARY KEY(record_id, question_id)
            )""".trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // 无损升级：只补新增的表，不动用户已有的试卷数据
        if (oldVersion < 2) {
            db.execSQL("CREATE TABLE IF NOT EXISTS inks(question_id INTEGER PRIMARY KEY, strokes TEXT DEFAULT '')")
            db.execSQL("CREATE TABLE IF NOT EXISTS notes(question_id INTEGER PRIMARY KEY, note TEXT DEFAULT '')")
        }
        if (oldVersion < 3) createV3Tables(db)
        if (oldVersion < 4) createV4Tables(db)
        // v5 清重复标签，v6 再去掉「第 N 组」前缀，同一套规范化，跑一次就都覆盖
        if (oldVersion < 6) normalizeWordTags(db)
        if (oldVersion < 7) createV7Tables(db)
        if (oldVersion < 8) createV8Columns(db)
        // v9：取消「题库」这一层（banks），题目改为直接挂在试卷上。
        // 结构无法原地兼容，题库相关表整体重建；词库、背诵进度与设置不受影响。
        if (oldVersion < 9) {
            QUESTION_TABLES.forEach { db.execSQL("DROP TABLE IF EXISTS $it") }
            createPaperTables(db)
            createV3Tables(db)
            createV7Tables(db)
            db.execSQL("CREATE TABLE IF NOT EXISTS inks(question_id INTEGER PRIMARY KEY, strokes TEXT DEFAULT '')")
            db.execSQL("CREATE TABLE IF NOT EXISTS notes(question_id INTEGER PRIMARY KEY, note TEXT DEFAULT '')")
        }
        // v10：一次导入 = 一个标题（组）。旧数据的卷子按「导入自 xxx」来源回填成组，不丢卷
        if (oldVersion < 10) createV10Tables(db)
        // v11：记录从「交卷才生成」改成「开始答题就生成」，并补上每题用时
        if (oldVersion < 11) createV11Tables(db)
        // v12：只改了未交卷进度串的编码（表结构不变），11 → 12 是空迁移，不重建、不清数据
        // v13：分模块答题——记录与未交卷进度按「答题范围」分桶（整卷 / 一个大类 / 一则材料）
        if (oldVersion < 13) createV13Tables(db)
        // v14：导入组可归档——首页默认不显示，网页编辑器收进「归档」区，题目与记录都保留
        if (oldVersion < 14) createV14Columns(db)
        // v15：选项排布按题存（空串 = 单列 1×4，'2x2' = 两列），只由网页编辑器写
        if (oldVersion < 15) createV15Columns(db)
        if (oldVersion < 16) createV16Columns(db)
        if (oldVersion < 17) createV17Schema(db)
        if (oldVersion < 18) createV18Columns(db)
        if (oldVersion < 19) createV19Schema(db)
        if (oldVersion < 20) createV20SyncColumns(db)
        if (oldVersion < 21) createV21SessionSchema(db)
        if (oldVersion < 22) createV22DraftColumns(db)
        if (oldVersion < 23) createV23GradingColumns(db)
        if (oldVersion < 24) createV24OfflineSchema(db)
        // v25：组的次序跟服务端一致——「刷新目录」把服务端的 sort_order 落到本机，首页按它排
        if (oldVersion < 25) createV25SetOrder(db)
        // v26：套卷允许多层级——parent_id 指向父套卷（0 = 顶层），首页按树展开
        if (oldVersion < 26) createV26SetParent(db)
        if (oldVersion < 27) createV27LocalArchive(db)
        if (oldVersion < 28) createV28PaperOrder(db)
        if (oldVersion < 29) createV29History(db)
        if (oldVersion < 30 && newVersion >= 30) StudyStore.createSchema(db)
        if (oldVersion < 31 && newVersion >= 31) StudyStore.createLegacySchema(db)
        if (oldVersion < 32 && newVersion >= 32) PaceStore.createSchema(db)
        if (oldVersion < 33 && newVersion >= 33) ContrastStore.createSchema(db)
        if (oldVersion < 34 && newVersion >= 34) PrivateQuestionEvidence.createSchema(db)
    }

    private fun createV29History(db: SQLiteDatabase) {
        for (table in listOf("paper_sets", "papers", "records", "words", "favorites", "lesson_scripts",
            "lesson_states", "lesson_inks", "record_inks", "draft_answers", "exam_progress")) {
            if (hasTable(db, table) && !hasColumn(db, table, "deleted_at")) {
                db.execSQL("ALTER TABLE $table ADD COLUMN deleted_at INTEGER NOT NULL DEFAULT 0")
            }
        }
        if (hasTable(db, "words")) db.execSQL("CREATE VIEW IF NOT EXISTS active_words AS SELECT * FROM words WHERE deleted_at = 0")
        if (!hasTable(db, "records")) return
        db.execSQL("CREATE VIEW IF NOT EXISTS active_records AS SELECT * FROM records WHERE deleted_at = 0")
        if (hasTable(db, "record_answers")) db.execSQL("""CREATE VIEW IF NOT EXISTS active_answers AS SELECT a.* FROM record_answers a
            JOIN active_records r ON r.id = a.record_id""")
        if (!hasTable(db, "questions") || !hasTable(db, "session_items")) return
        // 保留答题时的题面。旧记录只能从升级时仍在本机的题目补齐。
        db.execSQL("""CREATE TABLE IF NOT EXISTS session_questions AS
            SELECT si.record_id, q.* FROM session_items si JOIN questions q ON q.id = si.question_id""")
        db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS idx_session_questions ON session_questions(record_id, id)")
        db.execSQL("""CREATE TRIGGER IF NOT EXISTS freeze_session_question AFTER INSERT ON session_items
            BEGIN
                INSERT OR IGNORE INTO session_questions SELECT NEW.record_id, q.* FROM questions q WHERE id = NEW.question_id;
            END""")
    }

    private fun createV28PaperOrder(db: SQLiteDatabase) {
        if (hasTable(db, "papers") && !hasColumn(db, "papers", "sort_order")) {
            db.execSQL("ALTER TABLE papers ADD COLUMN sort_order INTEGER")
        }
    }

    private fun createV27LocalArchive(db: SQLiteDatabase) {
        if (!hasTable(db, "paper_sets") || hasColumn(db, "paper_sets", "local_archived")) return
        db.execSQL("ALTER TABLE paper_sets ADD COLUMN local_archived INTEGER NOT NULL DEFAULT 0")
        // 旧版在本机归档时写入 set 变更，服务端目录写入不留这条记录。
        if (hasTable(db, "change_log") && hasColumn(db, "paper_sets", "archived")) {
            db.execSQL(
                """UPDATE paper_sets SET local_archived = 1, archived = 0
                   WHERE archived = 1 AND id IN (
                       SELECT local_id FROM change_log WHERE entity = 'set' AND op = 'upsert'
                   )"""
            )
        }
    }

    /**
     * v24：按需离线包与目录版本。全部为增列/新表，不删除任何学习数据。
     *
     * papers 上两组字段分开：`installed_*` 是当前可用正文包，`remote_*` 是最近一次
     * 轻量目录信息。旧全量导入没有下载时间，但题目正文已经在本地，读取时按 local 兜底。
     */
    private fun createV24OfflineSchema(db: SQLiteDatabase) {
        if (hasTable(db, "papers")) {
            listOf(
                "rev" to "INTEGER NOT NULL DEFAULT 0",
                "updated_at" to "INTEGER NOT NULL DEFAULT 0",
                "content_hash" to "TEXT NOT NULL DEFAULT ''",
                "downloaded_at" to "INTEGER NOT NULL DEFAULT 0",
                "download_state" to "TEXT NOT NULL DEFAULT 'not_downloaded'",
                "download_size_bytes" to "INTEGER NOT NULL DEFAULT 0",
                "download_error" to "TEXT NOT NULL DEFAULT ''",
                "manifest_json" to "TEXT NOT NULL DEFAULT '{}'",
                "remote_content_rev" to "INTEGER NOT NULL DEFAULT 0",
                "remote_rev" to "INTEGER NOT NULL DEFAULT 0",
                "remote_updated_at" to "INTEGER NOT NULL DEFAULT 0",
                "remote_content_hash" to "TEXT NOT NULL DEFAULT ''",
            ).forEach { (column, ddl) ->
                if (!hasColumn(db, "papers", column)) {
                    db.execSQL("ALTER TABLE papers ADD COLUMN $column $ddl")
                }
            }
        }
        if (hasTable(db, "paper_sets") && !hasColumn(db, "paper_sets", "updated_at")) {
            db.execSQL("ALTER TABLE paper_sets ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0")
        }
        // 旧全量导入的正文还在本地，但从未走过下载流程：标成 local，避免升级后被误判成「未下载」。
        if (hasTable(db, "papers") && hasTable(db, "paper_questions")) {
            db.execSQL(
                """UPDATE papers SET download_state = 'local'
                   WHERE IFNULL(download_state, 'not_downloaded') = 'not_downloaded'
                     AND EXISTS (SELECT 1 FROM paper_questions pq WHERE pq.paper_id = papers.id)"""
            )
        }
        // 老库的 gid 可能只记在 sync_gids 映射里，先回填实体列，后续按 gid 安装包才能对上。
        if (hasTable(db, "sync_gids")) {
            listOf("paper_sets" to "set", "papers" to "paper", "questions" to "question").forEach { (table, entity) ->
                if (hasTable(db, table) && hasColumn(db, table, "gid")) {
                    db.execSQL(
                        """UPDATE $table SET gid = (
                               SELECT g.gid FROM sync_gids g
                               WHERE g.entity = '$entity' AND g.local_id = $table.id LIMIT 1)
                           WHERE IFNULL(gid, '') = ''
                             AND EXISTS (SELECT 1 FROM sync_gids g
                                         WHERE g.entity = '$entity' AND g.local_id = $table.id)"""
                    )
                }
            }
        }
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS download_tasks(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                scope_type TEXT NOT NULL,
                scope_gid TEXT NOT NULL,
                paper_gid TEXT NOT NULL DEFAULT '',
                state TEXT NOT NULL DEFAULT 'queued',
                progress REAL NOT NULL DEFAULT 0,
                downloaded_bytes INTEGER NOT NULL DEFAULT 0,
                total_bytes INTEGER NOT NULL DEFAULT 0,
                error_code TEXT NOT NULL DEFAULT '',
                error_message TEXT NOT NULL DEFAULT '',
                attempts INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0,
                UNIQUE(scope_type, scope_gid, paper_gid)
            )""".trimIndent()
        )
        db.execSQL(
            "CREATE INDEX IF NOT EXISTS idx_download_tasks_state ON download_tasks(state, updated_at)"
        )
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS offline_resources(
                paper_gid TEXT NOT NULL,
                url TEXT NOT NULL,
                kind TEXT NOT NULL DEFAULT 'file',
                sha256 TEXT NOT NULL DEFAULT '',
                size_bytes INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(paper_gid, url)
            )""".trimIndent()
        )
    }

    /**
     * v25：组（导入标题）的顺序跟服务端对齐。
     *
     * 以前首页组列表只有「导入时间倒序」一种排法，网页编辑器里拖过的次序到 App 就丢了。
     * 现在多一列 `sort_order`：刷新目录时把服务端的次序落到本机，首页按它排。
     * 只增列、默认 0——没联网的老库升上来还是原来的「按时间倒序」，不会被排成乱序。
     */
    private fun createV25SetOrder(db: SQLiteDatabase) {
        if (hasTable(db, "paper_sets") && !hasColumn(db, "paper_sets", "sort_order")) {
            db.execSQL("ALTER TABLE paper_sets ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0")
        }
        // 只引 sort_order 这一列：老库/最小化测试库里没有 archived，索引带它会直接建失败。
        if (hasTable(db, "paper_sets") && hasColumn(db, "paper_sets", "sort_order")) {
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_set_order ON paper_sets(sort_order)")
        }
    }

    /**
     * v26：**套卷允许多层级**。
     *
     * `paper_sets.parent_id` 指向父套卷（0 = 顶层），父套卷既能直接挂试卷，也能挂子套卷，
     * 深度不限。只增列、默认 0——老库升上来还是原来的一层平铺。
     */
    private fun createV26SetParent(db: SQLiteDatabase) {
        if (hasTable(db, "paper_sets") && !hasColumn(db, "paper_sets", "parent_id")) {
            db.execSQL("ALTER TABLE paper_sets ADD COLUMN parent_id INTEGER NOT NULL DEFAULT 0")
        }
        // 建树、删子树都要按 parent_id 找子节点
        if (hasTable(db, "paper_sets") && hasColumn(db, "paper_sets", "parent_id")) {
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_set_parent ON paper_sets(parent_id)")
        }
    }

    /**
     * v23：服务端评分修订元数据。全部只增列，answer_rev / position 复用 v21；
     * pending / partial 与原始作答分开保存，缺答案不能再被当成 0 分。
     */
    private fun createV23GradingColumns(db: SQLiteDatabase) {
        listOf(
            // 旧版逐题满分列从未进入基础建表；同步/批改写入前必须补齐。
            Triple("record_answers", "full", "REAL NOT NULL DEFAULT 0"),
            Triple("record_answers", "partial", "INTEGER NOT NULL DEFAULT 0"),
            Triple("record_answers", "pending", "INTEGER NOT NULL DEFAULT 0"),
            Triple("record_answers", "pending_review", "INTEGER NOT NULL DEFAULT 0"),
            Triple("record_answers", "grading_version", "TEXT NOT NULL DEFAULT ''"),
            Triple("record_answers", "grading_source", "TEXT NOT NULL DEFAULT ''"),
            Triple("record_answers", "graded_at", "INTEGER NOT NULL DEFAULT 0"),
            Triple("record_answers", "comment", "TEXT NOT NULL DEFAULT ''"),
            Triple("record_answers", "answer_rev", "INTEGER NOT NULL DEFAULT 1"),
            Triple("record_answers", "server_rev", "INTEGER NOT NULL DEFAULT 0"),
            Triple("record_answers", "position", "INTEGER NOT NULL DEFAULT 0"),
            // 旧记录没有冻结题干；该标记只用于报告提示，不伪造服务端快照。
            Triple("records", "has_question_snapshot", "INTEGER NOT NULL DEFAULT 0"),
            Triple("records", "grading_version", "TEXT NOT NULL DEFAULT ''"),
            Triple("records", "grading_source", "TEXT NOT NULL DEFAULT ''"),
            Triple("records", "graded_at", "INTEGER NOT NULL DEFAULT 0"),
            Triple("records", "server_rev", "INTEGER NOT NULL DEFAULT 0"),
        ).forEach { (table, column, ddl) ->
            if (hasTable(db, table) && !hasColumn(db, table, column)) {
                db.execSQL("ALTER TABLE $table ADD COLUMN $column $ddl")
            }
        }
        if (hasTable(db, "record_answers")) {
            db.execSQL(
                """CREATE INDEX IF NOT EXISTS idx_record_answers_review
                   ON record_answers(record_id, pending_review, pending)""".trimIndent()
            )
        }
    }

    /** v3：收藏表 + 答题进度表（对齐参考应用「收藏跨会话保留 / 中途退出可续做」） */
    private fun createV3Tables(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE IF NOT EXISTS favorites(question_id INTEGER PRIMARY KEY)")
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS exam_progress(
                paper_id INTEGER PRIMARY KEY,
                answers TEXT DEFAULT '',
                marked TEXT DEFAULT '',
                elapsed_sec INTEGER DEFAULT 0,
                updated_at INTEGER DEFAULT 0
            )""".trimIndent()
        )
    }

    /** v4：词库表（成语 + 实词同表，按拼音首字母索引） */
    private fun createV4Tables(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS words(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                text TEXT NOT NULL,
                pinyin TEXT DEFAULT '',
                initial TEXT DEFAULT '',
                category TEXT DEFAULT '',
                tag TEXT DEFAULT '',
                meaning TEXT DEFAULT '',
                example TEXT DEFAULT '',
                source TEXT DEFAULT '',
                created_at INTEGER DEFAULT 0
            )""".trimIndent()
        )
        // 词条唯一：重复导入走覆盖，不会越导越多
        db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS idx_word_text ON words(text)")
        // 列表查询顺序与索引一致：首字母 → 全拼 → 词条
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_word_sort ON words(initial, pinyin)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_word_category ON words(category)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_word_tag ON words(tag)")
    }

    /**
     * v7：遮盖层笔迹改为跟随**本次作答记录**保存，且题目与材料分开锚定。
     *
     * 旧 `inks` 表是「一题一份、跨所有练习共享」，交卷后换一轮练习还会看到上一轮的圈画；
     * 材料块的圈画也只能按题干定位，材料排版一变就偏移。新表按
     * `(record_id, kind, target_id)` 存：kind = question / material，
     * target_id 是题目 id 或材料组首题 id，同一记录同一目标只保留最新一份笔迹。
     */
    private fun createV7Tables(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS record_inks(
                record_id INTEGER NOT NULL,
                kind TEXT NOT NULL,
                target_id INTEGER NOT NULL,
                strokes TEXT DEFAULT '',
                updated_at INTEGER DEFAULT 0,
                PRIMARY KEY(record_id, kind, target_id)
            )""".trimIndent()
        )
    }

    /**
     * v8：标记（细线星）跟随**做题记录**留档。
     *
     * 以前标记只写 `exam_progress.marked`（未交卷进度），交卷时 `clearProgress` 一并删掉，
     * 回头翻记录看不出当时标了哪几题。`records.marked` 存逗号串（与进度表同一种编码），
     * 交卷时一并落库；旧记录补列后是空串，等价于「那次没标记」。
     */
    private fun createV8Columns(db: SQLiteDatabase) {
        if (!hasColumn(db, "records", "marked")) {
            db.execSQL("ALTER TABLE records ADD COLUMN marked TEXT DEFAULT ''")
        }
    }

    /**
     * v10：**一次导入 = 一个标题**。
     *
     * 以前导入只落「试卷」，多份文件导进来全平铺在一页里，谁也说不清哪几份是同一批。
     * 新增 `paper_sets`（导入组）后，试卷挂到组上：导 3 个文件就有 3 个标题，
     * 每个标题下面才是那份文件拆出来的卷子，列表按「标题 → 试卷 → 题目」三级展开。
     *
     * 旧数据没有组信息，按卷子 description 里的「导入自 xxx.xlsx」回填——
     * 同一份文件导出来的卷天然落进同一组，实在没来源的归到「历史试卷」。
     */
    private fun createV10Tables(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS paper_sets(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                source TEXT DEFAULT '',
                created_at INTEGER DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0
            )""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_set_created ON paper_sets(created_at)")
        if (!hasColumn(db, "papers", "set_id")) {
            db.execSQL("ALTER TABLE papers ADD COLUMN set_id INTEGER DEFAULT 0")
        }
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_paper_set ON papers(set_id)")
        backfillPaperSets(db)
    }

    /**
     * v11：**记录从「开始答题」就开始，而不是交卷才生成**；同时记下**每道题各花了多久**。
     *
     * 旧实现只在交卷时插一行 `records`，中途退出等于没练过——记录页看不到、也没法回头接着做。
     * 现在进卷即落一条 `status = 'ongoing'`（未完成）的记录：作答数、已用时随答题实时回写，
     * 交卷改成 `status = 'done'`（已完成）并补齐成绩；重新开始时上一轮改记 `abandoned`
     * （同样归到「未完成」，只是不再续做），这样任何一次进场都在记录里留痕。
     *
     * 每题用时单开一张 `record_question_times`：一题累计一行（切题时把上一题的秒数加进去），
     * 交卷后成绩报告里能逐题回看，看哪道题磨了很久。
     */
    private fun createV11Tables(db: SQLiteDatabase) {
        if (!hasColumn(db, "records", "status")) {
            db.execSQL("ALTER TABLE records ADD COLUMN status TEXT DEFAULT ''")
        }
        // 老记录都是「交卷才生成」的，一律回填成已完成，别让它们凭空变成未完成
        db.execSQL(
            """UPDATE records SET status = CASE WHEN submitted_at > 0 THEN '$STATUS_DONE' ELSE '$STATUS_ONGOING' END
               WHERE IFNULL(status, '') = ''""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_record_status ON records(status)")
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS record_question_times(
                record_id INTEGER NOT NULL,
                question_id INTEGER NOT NULL,
                seconds INTEGER DEFAULT 0,
                updated_at INTEGER DEFAULT 0,
                PRIMARY KEY(record_id, question_id)
            )""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_rqt_record ON record_question_times(record_id)")
    }

    /**
     * v13：**分模块答题**——同一份卷可以整卷做，也可以只做一个大类 / 一则材料。
     *
     * 两种「作答容器」都要按范围分开，否则「资料分析模块」会把整卷的未交卷进度和草稿记录抢走：
     * - `records.scope`：一条记录属于哪个范围（空串 = 整卷，老记录就是这个口径）；
     * - `exam_progress` 的主键从 `paper_id` 改成 `(paper_id, scope)`：每个范围各存一份进度。
     *
     * `exam_progress` 改主键只能重建表（SQLite 改不了主键），老数据按空串搬过去，
     * 也就是「整卷的进度还在原来的位置」，升级后照旧能续做。
     */
    private fun createV13Tables(db: SQLiteDatabase) {
        // 有些历史精简库/测试夹具会停在 v11 但缺后续版本之前的列；索引依赖它们，先幂等补齐。
        if (!hasColumn(db, "records", "paper_id")) {
            db.execSQL("ALTER TABLE records ADD COLUMN paper_id INTEGER DEFAULT 0")
        }
        if (!hasColumn(db, "records", "status")) {
            db.execSQL("ALTER TABLE records ADD COLUMN status TEXT DEFAULT ''")
        }
        if (!hasColumn(db, "records", "scope")) {
            db.execSQL("ALTER TABLE records ADD COLUMN scope TEXT DEFAULT ''")
        }
        // 「这份卷这个范围的进行中记录」是每进一次答题页都要查的，单独建个索引
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_record_scope ON records(paper_id, status, scope)")

        db.execSQL(
            """CREATE TABLE IF NOT EXISTS exam_progress_v13(
                paper_id INTEGER NOT NULL,
                scope TEXT NOT NULL DEFAULT '',
                answers TEXT DEFAULT '',
                marked TEXT DEFAULT '',
                elapsed_sec INTEGER DEFAULT 0,
                updated_at INTEGER DEFAULT 0,
                PRIMARY KEY(paper_id, scope)
            )""".trimIndent()
        )
        db.execSQL(
            """INSERT OR REPLACE INTO exam_progress_v13(paper_id, scope, answers, marked, elapsed_sec, updated_at)
               SELECT paper_id, '', answers, marked, elapsed_sec, updated_at FROM exam_progress""".trimIndent()
        )
        db.execSQL("DROP TABLE IF EXISTS exam_progress")
        db.execSQL("ALTER TABLE exam_progress_v13 RENAME TO exam_progress")
    }

    /**
     * v14：**导入组可归档**。
     *
     * 归档只是「先收起来」——题目、作答记录、错题本都原样留着，首页默认不显示，
     * 网页编辑器里收进「归档」区，随时能恢复。单卷不作归档：网页发布是按组整组重写卷子，
     * 卷级的归档位在下次发布时会被冲掉，只有组级归档稳定。
     */
    private fun createV14Columns(db: SQLiteDatabase) {
        if (!hasColumn(db, "paper_sets", "archived")) {
            db.execSQL("ALTER TABLE paper_sets ADD COLUMN archived INTEGER NOT NULL DEFAULT 0")
        }
    }

    /**
     * v15：**选项排布按题存**。
     *
     * 空串 = 单列 1×4（和以前一样），`'2x2'` = 两列两行。默认空串，老题升级后版式不变；
     * 值只由网页编辑器写，App 只负责按题目自己的值渲染。
     */
    private fun createV15Columns(db: SQLiteDatabase) {
        if (!hasColumn(db, "questions", "option_layout")) {
            db.execSQL("ALTER TABLE questions ADD COLUMN option_layout TEXT NOT NULL DEFAULT ''")
        }
    }

    /**
     * v16：**禁用位**。
     *
     * - `questions.disabled`：题不删，只停用。卷面、答题、统计、网页侧栏全都不再算它，
     *   但题目行和作答记录留在库里，随时能启用回来；
     * - `papers.disabled`：整卷隐藏（编辑侧删卷 = 停用），卷里的题与作答记录同样保留。
     *
     * 两列都是纯增列、默认 0，老库升级后行为与以前完全一致。
     */
    private fun createV16Columns(db: SQLiteDatabase) {
        if (!hasColumn(db, "questions", "disabled")) {
            db.execSQL("ALTER TABLE questions ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0")
        }
        if (!hasColumn(db, "papers", "disabled")) {
            db.execSQL("ALTER TABLE papers ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0")
        }
    }

    /**
     * v17：学科卷型、结构化作答/评分规格，以及单题人工讲解。
     * 全部为追加列或新表；旧答案、旧得分和旧解析保持原样。
     */
    private fun createV17Schema(db: SQLiteDatabase) {
        if (!hasColumn(db, "papers", "profile")) {
            db.execSQL("ALTER TABLE papers ADD COLUMN profile TEXT NOT NULL DEFAULT 'GENERAL'")
        }
        if (!hasColumn(db, "papers", "config_json")) {
            db.execSQL("ALTER TABLE papers ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}'")
        }
        if (!hasColumn(db, "questions", "response_json")) {
            db.execSQL("ALTER TABLE questions ADD COLUMN response_json TEXT")
        }
        if (!hasColumn(db, "questions", "grading_json")) {
            db.execSQL("ALTER TABLE questions ADD COLUMN grading_json TEXT")
        }
        if (!hasColumn(db, "record_answers", "answer_json")) {
            db.execSQL("ALTER TABLE record_answers ADD COLUMN answer_json TEXT")
        }
        if (!hasColumn(db, "record_answers", "review_status")) {
            db.execSQL("ALTER TABLE record_answers ADD COLUMN review_status TEXT")
        }
        if (!hasColumn(db, "record_answers", "self_earned")) {
            // 允许 NULL：尚未人工确认与确认得 0 分必须可区分。
            db.execSQL("ALTER TABLE record_answers ADD COLUMN self_earned REAL")
        }
        if (!hasColumn(db, "record_answers", "ai_suggestion_json")) {
            db.execSQL("ALTER TABLE record_answers ADD COLUMN ai_suggestion_json TEXT")
        }
        if (!hasColumn(db, "record_answers", "ai_updated_at")) {
            db.execSQL("ALTER TABLE record_answers ADD COLUMN ai_updated_at INTEGER NOT NULL DEFAULT 0")
        }
        if (!hasColumn(db, "record_answers", "updated_at")) {
            db.execSQL("ALTER TABLE record_answers ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0")
        }

        db.execSQL(
            """CREATE TABLE IF NOT EXISTS lesson_scripts(
                question_id INTEGER PRIMARY KEY,
                content_version TEXT NOT NULL DEFAULT '',
                script_json TEXT NOT NULL,
                schema_version INTEGER NOT NULL DEFAULT 1,
                updated_at INTEGER NOT NULL DEFAULT 0
            )"""
        )
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS lesson_states(
                session_key TEXT NOT NULL CHECK(
                    (
                        session_key GLOB 'record:[1-9]*'
                        AND substr(session_key, 8) NOT GLOB '*[^0-9]*'
                    ) OR (
                        session_key GLOB 'standalone:[1-9]*'
                        AND substr(session_key, 12) NOT GLOB '*[^0-9]*'
                        AND CAST(substr(session_key, 12) AS INTEGER) = question_id
                    )
                ),
                question_id INTEGER NOT NULL CHECK(question_id > 0),
                current_step_id TEXT NOT NULL DEFAULT '',
                viewed_step_ids_json TEXT NOT NULL DEFAULT '[]',
                bookmarks_json TEXT NOT NULL DEFAULT '[]',
                script_mode TEXT NOT NULL DEFAULT 'visible',
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(session_key, question_id)
            )"""
        )
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS lesson_inks(
                session_key TEXT NOT NULL CHECK(
                    (
                        session_key GLOB 'record:[1-9]*'
                        AND substr(session_key, 8) NOT GLOB '*[^0-9]*'
                    ) OR (
                        session_key GLOB 'standalone:[1-9]*'
                        AND substr(session_key, 12) NOT GLOB '*[^0-9]*'
                        AND CAST(substr(session_key, 12) AS INTEGER) = question_id
                    )
                ),
                question_id INTEGER NOT NULL CHECK(question_id > 0),
                step_id TEXT NOT NULL,
                anchor_type TEXT NOT NULL CHECK(anchor_type IN ('stem', 'material', 'stepCard')),
                content_version TEXT NOT NULL DEFAULT '',
                strokes_json TEXT NOT NULL DEFAULT '[]',
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(session_key, question_id, step_id, anchor_type)
            )"""
        )
        db.execSQL(
            "CREATE INDEX IF NOT EXISTS index_lesson_states_question ON lesson_states(question_id)"
        )
        db.execSQL(
            "CREATE INDEX IF NOT EXISTS index_lesson_inks_question ON lesson_inks(question_id)"
        )
    }

    /** v18：保存量表各维度人工分，返回修改时不必重填；总分仍以 self_earned 为准。 */
    private fun createV18Columns(db: SQLiteDatabase) {
        if (!hasColumn(db, "record_answers", "rubric_scores_json")) {
            db.execSQL("ALTER TABLE record_answers ADD COLUMN rubric_scores_json TEXT")
        }
    }

    /**
     * v19：三端同步的本地底座（docs/20 P4）。
     *
     * - `questions` / `papers` / `paper_sets` 各加 `gid`：本机行与服务端全局 id 的稳定对应；
     * - `sync_gids`：`(entity, local_id) → gid` 的映射表，也支持按 gid 反查本地行；
     * - `change_log`：本地写操作追加变更，同步引擎按 `pushed = 0` 批量上行；
     * - `sync_state`：游标、设备 id、上次同步时间这类键值状态。
     *
     * 纯增表 / 增列，默认值不影响老数据；老 App 只是拒绝恢复 v19 备份。
     */
    private fun createV19Schema(db: SQLiteDatabase) {
        if (!hasColumn(db, "questions", "gid")) {
            db.execSQL("ALTER TABLE questions ADD COLUMN gid TEXT NOT NULL DEFAULT ''")
        }
        if (!hasColumn(db, "papers", "gid")) {
            db.execSQL("ALTER TABLE papers ADD COLUMN gid TEXT NOT NULL DEFAULT ''")
        }
        if (!hasColumn(db, "paper_sets", "gid")) {
            db.execSQL("ALTER TABLE paper_sets ADD COLUMN gid TEXT NOT NULL DEFAULT ''")
        }
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS sync_gids(
                entity TEXT NOT NULL,
                local_id INTEGER NOT NULL,
                gid TEXT NOT NULL,
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(entity, local_id)
            )""".trimIndent()
        )
        db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_gids_gid ON sync_gids(entity, gid)")
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS change_log(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                entity TEXT NOT NULL,
                local_id INTEGER NOT NULL,
                gid TEXT NOT NULL DEFAULT '',
                op TEXT NOT NULL DEFAULT 'upsert',
                rev INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0,
                pushed INTEGER NOT NULL DEFAULT 0
            )""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_change_log_pending ON change_log(pushed, id)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_change_log_entity ON change_log(entity, local_id)")
        db.execSQL("CREATE TABLE IF NOT EXISTS sync_state(key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '')")
    }

    /**
     * v20：让记录 / 逐题结果也能进变更队列。
     *
     * - `records.gid`：一条作答记录自己的全局 id；
     * - `change_log.ref_id`：记录逐题变更时的题目本地 id（`local_id` 则是记录 id）；
     * - 老库只补列，不重建数据。
     */
    private fun createV20SyncColumns(db: SQLiteDatabase) {
        if (!hasColumn(db, "records", "gid")) {
            db.execSQL("ALTER TABLE records ADD COLUMN gid TEXT NOT NULL DEFAULT ''")
        }
        if (!hasColumn(db, "change_log", "ref_id")) {
            db.execSQL("ALTER TABLE change_log ADD COLUMN ref_id INTEGER NOT NULL DEFAULT 0")
        }
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_change_log_gid ON change_log(entity, gid)")
    }

    /**
     * v21：会话化存储。
     *
     * - `papers` 补卷种元数据，旧卷一律 `other`，不按名称猜真题；
     * - `records` 补会话头（模式、来源、设置快照、评分状态、指纹、最后位置等）；
     * - `record_answers` 补 `answer_rev` 与 0 起算的会话位置；
     * - 新增会话题集、草稿、复习事件、复习投影、复习偏好与删除墓碑。
     *
     * 迁移本身不重判历史成绩：旧记录按原卷顺序/已有答案建立最小题集快照，
     * 旧 `exam_progress` 原样保留，只补不改。
     */
    private fun createV21SessionSchema(db: SQLiteDatabase) {
        listOf(
            Triple("papers", "source_kind", "TEXT NOT NULL DEFAULT 'other'"),
            Triple("papers", "exam_year", "TEXT NOT NULL DEFAULT ''"),
            Triple("papers", "exam_region", "TEXT NOT NULL DEFAULT ''"),
            Triple("papers", "content_rev", "INTEGER NOT NULL DEFAULT 0"),
            Triple("records", "client_session_id", "TEXT NOT NULL DEFAULT ''"),
            Triple("records", "session_mode", "TEXT NOT NULL DEFAULT 'exam'"),
            Triple("records", "source_type", "TEXT NOT NULL DEFAULT 'paper'"),
            Triple("records", "source_key", "TEXT NOT NULL DEFAULT ''"),
            Triple("records", "preset", "TEXT NOT NULL DEFAULT ''"),
            Triple("records", "settings_json", "TEXT NOT NULL DEFAULT '{}'"),
            Triple("records", "grading_status", "TEXT NOT NULL DEFAULT 'not_required'"),
            Triple("records", "selection_json", "TEXT NOT NULL DEFAULT '{}'"),
            Triple("records", "paper_kind_snapshot", "TEXT NOT NULL DEFAULT ''"),
            Triple("records", "profile_snapshot", "TEXT NOT NULL DEFAULT ''"),
            Triple("records", "content_fingerprint", "TEXT NOT NULL DEFAULT ''"),
            Triple("records", "last_position", "INTEGER NOT NULL DEFAULT 0"),
            Triple("records", "last_saved_at", "INTEGER NOT NULL DEFAULT 0"),
            Triple("records", "sync_rev", "INTEGER NOT NULL DEFAULT 0"),
            Triple("record_answers", "answer_rev", "INTEGER NOT NULL DEFAULT 1"),
            Triple("record_answers", "position", "INTEGER NOT NULL DEFAULT 0"),
        ).forEach { (table, column, ddl) ->
            if (!hasColumn(db, table, column)) {
                db.execSQL("ALTER TABLE $table ADD COLUMN $column $ddl")
            }
        }

        db.execSQL(
            """CREATE TABLE IF NOT EXISTS session_items(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                record_id INTEGER NOT NULL,
                position INTEGER NOT NULL DEFAULT 0,
                question_id INTEGER NOT NULL DEFAULT 0,
                source_paper_id INTEGER NOT NULL DEFAULT 0,
                source_kind TEXT NOT NULL DEFAULT 'other',
                paper_kind_snapshot TEXT NOT NULL DEFAULT '',
                profile_snapshot TEXT NOT NULL DEFAULT '',
                material_group TEXT NOT NULL DEFAULT '',
                pinned_right INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL DEFAULT 0,
                record_gid TEXT NOT NULL DEFAULT '',
                question_gid TEXT NOT NULL DEFAULT '',
                UNIQUE(record_id, question_id)
            )""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_session_items_record ON session_items(record_id, position)")
        // 跨端回放只认已映射 gid；本地未映射题不参与该唯一键。
        db.execSQL(
            """CREATE UNIQUE INDEX IF NOT EXISTS idx_session_items_gid
               ON session_items(record_gid, question_gid)
               WHERE record_gid <> '' AND question_gid <> ''""".trimIndent()
        )

        createDraftAnswersTable(db)

        db.execSQL(
            """CREATE TABLE IF NOT EXISTS review_events(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dedupe_key TEXT NOT NULL UNIQUE,
                event_type TEXT NOT NULL,
                record_gid TEXT NOT NULL,
                question_gid TEXT NOT NULL,
                record_answer_rev INTEGER NOT NULL DEFAULT 0,
                outcome TEXT NOT NULL DEFAULT '',
                occurred_at INTEGER NOT NULL DEFAULT 0,
                account_seq INTEGER NOT NULL DEFAULT 0,
                payload_json TEXT NOT NULL DEFAULT '{}',
                pushed INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL DEFAULT 0
            )""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_review_events_question ON review_events(question_gid, occurred_at)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_review_events_pending ON review_events(pushed, id)")

        db.execSQL(
            """CREATE TABLE IF NOT EXISTS question_review_state(
                question_gid TEXT PRIMARY KEY,
                box INTEGER NOT NULL DEFAULT 0,
                due_at INTEGER NOT NULL DEFAULT 0,
                last_outcome TEXT NOT NULL DEFAULT '',
                last_reviewed_at INTEGER NOT NULL DEFAULT 0,
                result_rev INTEGER NOT NULL DEFAULT 0,
                mastered INTEGER NOT NULL DEFAULT 0,
                suspended INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0
            )""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_question_review_due ON question_review_state(due_at)")

        db.execSQL(
            """CREATE TABLE IF NOT EXISTS review_preferences(
                account_key TEXT NOT NULL DEFAULT 'local',
                key TEXT NOT NULL,
                value TEXT NOT NULL DEFAULT '',
                PRIMARY KEY(account_key, key)
            )""".trimIndent()
        )
        db.execSQL(
            """INSERT OR IGNORE INTO review_preferences(account_key, key, value) VALUES
               ('local', 'includePartialWrong', '1'),
               ('local', 'reviewIntervals', '1,2,4,7,15,30')""".trimIndent()
        )

        // 删除记录必须留下跨端可回放的墓碑，不能只做本地物理删除。
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS record_tombstones(
                record_gid TEXT PRIMARY KEY,
                client_session_id TEXT NOT NULL DEFAULT '',
                deleted_at INTEGER NOT NULL DEFAULT 0,
                pushed INTEGER NOT NULL DEFAULT 0
            )""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_record_tombstones_pending ON record_tombstones(pushed, deleted_at)")

        backfillV21Sessions(db)

        // 空串表示“尚未分配会话 id”，不参与唯一约束，避免旧写入路径被卡住。
        db.execSQL(
            """CREATE UNIQUE INDEX IF NOT EXISTS idx_records_client_session
               ON records(client_session_id) WHERE client_session_id <> ''""".trimIndent()
        )
        // 合成/裁剪过的老库可能没有 status 列：索引不是数据正确性的前提，缺列就跳过。
        if (hasColumn(db, "records", "status")) {
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_records_mode_status ON records(session_mode, status)")
        }
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_papers_source_kind ON papers(source_kind, exam_year)")
    }

    /** 旧记录一次性拿到稳定会话 id：已同步用 `legacy:<gid>`，本地生成 32 位随机 id。 */
    private fun backfillV21Sessions(db: SQLiteDatabase) {
        // 合成/裁剪过的老库可能缺旧列或旧表：不猜测、不阻断升级，仅跳过回填。
        val canReadRecords = hasTable(db, "records") &&
            hasColumn(db, "records", "gid") &&
            hasColumn(db, "records", "started_at") &&
            hasColumn(db, "records", "paper_id")
        if (!canReadRecords) return
        val hasPaperQuestions = hasTable(db, "paper_questions") &&
            hasTable(db, "questions") &&
            hasColumn(db, "questions", "id")
        val hasAnswers = hasTable(db, "record_answers")

        db.execSQL(
            """UPDATE records
               SET client_session_id = CASE
                   WHEN IFNULL(gid, '') <> '' THEN 'legacy:' || gid
                   ELSE 'legacy:' || lower(hex(randomblob(16)))
               END
               WHERE client_session_id = ''""".trimIndent()
        )
        db.execSQL(
            """UPDATE records
               SET last_saved_at = IFNULL(started_at, 0)
               WHERE last_saved_at = 0""".trimIndent()
        )

        // 有原卷的旧记录：按卷面顺序固化最小题集快照（0 起算）。
        if (hasPaperQuestions) {
            db.execSQL(
                """INSERT OR IGNORE INTO session_items(record_id, position, question_id, source_paper_id, source_kind, created_at)
                   SELECT r.id, pq.position, pq.question_id, r.paper_id, 'other', IFNULL(r.started_at, 0)
                   FROM records r
                   JOIN paper_questions pq ON pq.paper_id = r.paper_id
                   JOIN questions q ON q.id = pq.question_id
                   WHERE IFNULL(r.paper_id, 0) > 0""".trimIndent()
            )
        }

        // 已作答但不在原卷里的题（旧 scope 练习、题已被移出卷等）追加到题集末尾，
        // 保证记录不丢题；位置按已有答案的写入顺序连续排列。
        if (hasAnswers) {
            val recordIds = ArrayList<Long>()
            db.rawQuery("SELECT id FROM records", null).use { c ->
                while (c.moveToNext()) recordIds.add(c.getLong(0))
            }
            recordIds.forEach { recordId ->
                val answered = ArrayList<Long>()
                db.rawQuery(
                    "SELECT question_id FROM record_answers WHERE record_id = ? ORDER BY rowid",
                    arrayOf(recordId.toString()),
                ).use { c ->
                    while (c.moveToNext()) answered.add(c.getLong(0))
                }
                if (answered.isEmpty()) return@forEach

                var nextPosition = -1
                val planned = HashSet<Long>()
                db.rawQuery(
                    "SELECT position, question_id FROM session_items WHERE record_id = ?",
                    arrayOf(recordId.toString()),
                ).use { c ->
                    while (c.moveToNext()) {
                        nextPosition = maxOf(nextPosition, c.getInt(0))
                        planned.add(c.getLong(1))
                    }
                }
                val startedAt = db.rawQuery(
                    "SELECT IFNULL(started_at, 0) FROM records WHERE id = ?",
                    arrayOf(recordId.toString()),
                ).use { if (it.moveToFirst()) it.getLong(0) else 0L }

                answered.forEach { questionId ->
                    if (!planned.add(questionId)) return@forEach
                    nextPosition += 1
                    db.execSQL(
                        """INSERT OR IGNORE INTO session_items
                           (record_id, position, question_id, source_paper_id, source_kind, created_at)
                           VALUES(?, ?, ?, 0, 'other', ?)""".trimIndent(),
                        arrayOf(recordId, nextPosition, questionId, startedAt),
                    )
                }
            }

            db.execSQL(
                """UPDATE record_answers
                   SET position = IFNULL((
                       SELECT si.position FROM session_items si
                       WHERE si.record_id = record_answers.record_id
                         AND si.question_id = record_answers.question_id
                   ), 0)""".trimIndent()
            )
        }
    }

    /** 备份恢复 / 老库升级后幂等补同步表；同步引擎启动时也可以直接调用。 */
    fun ensureSyncSchema() {
        val db = writableDatabase
        createV19Schema(db)
        createV20SyncColumns(db)
        createV21SessionSchema(db)
        createV22DraftColumns(db)
        createV23GradingColumns(db)
    }

    /**
     * v21/v22 共用的草稿表。历史上出现过 v21 库只升了版本号却没有这张表的中间态，
     * 所以 v22 迁移先补建表再补列，保证老库、备份恢复和重复升级都幂等。
     */
    private fun createDraftAnswersTable(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE IF NOT EXISTS draft_answers(
                record_id INTEGER NOT NULL,
                question_id INTEGER NOT NULL,
                answer_json TEXT NOT NULL DEFAULT '{}',
                answer_rev INTEGER NOT NULL DEFAULT 1,
                base_rev INTEGER NOT NULL DEFAULT 0,
                dirty INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(record_id, question_id)
            )""".trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_draft_answers_dirty ON draft_answers(dirty, updated_at)")
    }

    /** v22：草稿答案补齐标记、用时、结构化摘要与设备/同步字段，用于按会话隔离恢复。 */
    private fun createV22DraftColumns(db: SQLiteDatabase) {
        if (!hasTable(db, "draft_answers")) createDraftAnswersTable(db)
        val columns = listOf(
            "user_answer" to "TEXT NOT NULL DEFAULT ''",
            "marked" to "INTEGER NOT NULL DEFAULT 0",
            "spent_sec" to "INTEGER NOT NULL DEFAULT 0",
            "client_updated_at" to "INTEGER NOT NULL DEFAULT 0",
            "device_id" to "TEXT NOT NULL DEFAULT ''",
            "sync_rev" to "INTEGER NOT NULL DEFAULT 0",
        )
        for ((name, ddl) in columns) {
            if (!hasColumn(db, "draft_answers", name)) {
                db.execSQL("ALTER TABLE draft_answers ADD COLUMN $name $ddl")
            }
        }
    }

    // ---------------- gid 映射与变更日志（docs/20 P4） ----------------

    /** 记录 `(entity, local_id) → gid`；同一本地行重复登记时覆盖。 */
    private fun rememberGid(db: SQLiteDatabase, entity: String, localId: Long, gid: String) {
        if (gid.isBlank() || localId <= 0) return
        db.insertWithOnConflict(
            "sync_gids", null,
            ContentValues().apply {
                put("entity", entity)
                put("local_id", localId)
                put("gid", gid)
                put("updated_at", System.currentTimeMillis())
            },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    /** 本地行对应的 gid；映射表没有再回落读实体自己的 `gid` 列。 */
    fun gidOf(entity: String, localId: Long): String? =
        gidInTx(readableDatabase, entity, localId).takeIf { it.isNotBlank() }

    private fun gidInTx(db: SQLiteDatabase, entity: String, localId: Long): String {
        db.rawQuery(
            "SELECT gid FROM sync_gids WHERE entity = ? AND local_id = ?",
            arrayOf(entity, localId.toString())
        ).use { c -> if (c.moveToFirst()) return c.getString(0) ?: "" }
        val table = syncTableOf(entity) ?: return ""
        return runCatching {
            db.rawQuery("SELECT gid FROM $table WHERE id = ?", arrayOf(localId.toString())).use { c ->
                if (c.moveToFirst()) c.getString(0) ?: "" else ""
            }
        }.getOrDefault("")
    }

    /** gid 反查本地行；用于拉取服务端变更后落到本机。 */
    fun localIdOf(entity: String, gid: String): Long? {
        if (gid.isBlank()) return null
        readableDatabase.rawQuery(
            "SELECT local_id FROM sync_gids WHERE entity = ? AND gid = ?",
            arrayOf(entity, gid)
        ).use { c -> if (c.moveToFirst()) return c.getLong(0) }
        val table = syncTableOf(entity) ?: return null
        return runCatching {
            readableDatabase.rawQuery("SELECT id FROM $table WHERE gid = ? LIMIT 1", arrayOf(gid))
                .use { c -> if (c.moveToFirst()) c.getLong(0) else null }
        }.getOrNull()
    }

    /** 本地行没有 gid 时生成一个并写回映射与实体列；已有则原样返回。 */
    fun ensureGid(entity: String, localId: Long): String {
        if (localId <= 0) return ""
        gidOf(entity, localId)?.let { return it }
        val db = writableDatabase
        db.beginTransaction()
        try {
            val gid = ensureGid(db, entity, localId, "")
            db.setTransactionSuccessful()
            return gid
        } finally {
            db.endTransaction()
        }
    }

    /** 事务内版本：优先用调用方给的 gid（服务端拉下来的），否则复用旧映射或生成新的。 */
    private fun ensureGid(db: SQLiteDatabase, entity: String, localId: Long, preferred: String): String {
        if (localId <= 0) return ""
        val existing = if (preferred.isNotBlank()) preferred else gidInTx(db, entity, localId)
        val gid = existing.ifBlank { UUID.randomUUID().toString() }
        rememberGid(db, entity, localId, gid)
        if (preferred.isNotBlank() || existing.isBlank()) {
            syncTableOf(entity)?.let { table ->
                db.update(table, ContentValues().apply { put("gid", gid) }, "id = ?", arrayOf(localId.toString()))
            }
        }
        return gid
    }

    private fun syncTableOf(entity: String): String? = when (entity) {
        "question" -> "questions"
        "paper" -> "papers"
        "set" -> "paper_sets"
        "record" -> "records"
        else -> null
    }

    /** 收藏 / 笔记 / 逐题结果都挂到题目 gid 上；记录用记录自己的 gid。 */
    private fun resolveGid(db: SQLiteDatabase, entity: String, localId: Long, refId: Long): String =
        when (entity) {
            "note", "favorite" -> ensureGid(db, "question", localId, "")
            "record_answer" -> ensureGid(db, "question", if (refId > 0) refId else localId, "")
            "record" -> ensureGid(db, "record", localId, "")
            else -> ensureGid(db, entity, localId, "")
        }

    /**
     * 追加一条本地变更。`gid` 为空时按本地映射补齐；返回自增 id。
     *
     * 同步引擎上行成功后用 [markChangesPushed] 把对应的行标记掉。
     */
    fun appendChange(
        entity: String,
        localId: Long,
        op: String = "upsert",
        rev: Int = 0,
        gid: String = "",
        refId: Long = 0,
    ): Long {
        val db = writableDatabase
        val resolved = gid.ifBlank { resolveGid(db, entity, localId, refId) }
        if (resolved.isBlank()) return 0
        val values = ContentValues().apply {
            put("entity", entity)
            put("local_id", localId)
            put("gid", resolved)
            put("op", op)
            put("rev", rev)
            put("ref_id", refId)
            put("updated_at", System.currentTimeMillis())
            put("pushed", 0)
        }
        val changeId = db.insert("change_log", null, values)
        if (changeId > 0) com.lytree.qbank.data.cloud.RecordSyncCoordinator.changed(syncContext, entity)
        return changeId
    }

    private fun appendChange(
        db: SQLiteDatabase,
        entity: String,
        localId: Long,
        gid: String,
        op: String,
        rev: Int,
        refId: Long = 0,
    ) {
        if (localId <= 0) return
        val resolved = gid.ifBlank { resolveGid(db, entity, localId, refId) }
        if (resolved.isBlank()) return
        db.insert("change_log", null, ContentValues().apply {
            put("entity", entity)
            put("local_id", localId)
            put("gid", resolved)
            put("op", op)
            put("rev", rev)
            put("ref_id", refId)
            put("updated_at", System.currentTimeMillis())
            put("pushed", 0)
        })
        com.lytree.qbank.data.cloud.RecordSyncCoordinator.changed(syncContext, entity)
    }

    /** 服务端上行成功后记下 rev，下一次改动用它当 baseRev。 */
    fun syncRevOf(entity: String, gid: String): Int =
        syncState("rev:$entity:$gid")?.toIntOrNull() ?: 0

    fun setSyncRev(entity: String, gid: String, rev: Int) {
        if (gid.isNotBlank()) setSyncState("rev:$entity:$gid", rev.toString())
    }

    /** Acknowledged exact local answer revision; server and local counters can differ. */
    private fun localAnswerAckKey(record:Long, question:Long) = "recordAnswerAck:$record:$question"

    fun acknowledgeRecordAnswer(record:Long, question:Long, localRev:Int) {
        if(localRev <= 0) return
        val key=localAnswerAckKey(record,question)
        if(localRev > (syncState(key)?.toIntOrNull() ?: 0)) setSyncState(key,localRev.toString())
    }

    fun hasUnsyncedAnswerRevision(record:Long, question:Long, localRev:Int, serverRev:Int) =
        localRev > maxOf(serverRev,syncState(localAnswerAckKey(record,question))?.toIntOrNull() ?: 0)

    /** 待上行变更，按 id 升序。 */
    fun pendingChanges(limit: Int = 200, entities: Collection<String>? = null): List<SyncChange> {
        val out = ArrayList<SyncChange>()
        val filter = entities?.takeIf { it.isNotEmpty() }
            ?.joinToString(",") { "'${it.replace("'", "''")}'" }
        val where = if (filter != null) "pushed = 0 AND entity IN ($filter)" else "pushed = 0"
        readableDatabase.rawQuery(
            "SELECT id, entity, local_id, gid, op, rev, updated_at, ref_id FROM change_log WHERE $where ORDER BY id LIMIT ?",
            arrayOf(limit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                out.add(
                    SyncChange(
                        id = c.getLong(0),
                        entity = c.getString(1) ?: "",
                        localId = c.getLong(2),
                        gid = c.getString(3) ?: "",
                        op = c.getString(4) ?: "upsert",
                        rev = c.getInt(5),
                        updatedAt = c.getLong(6),
                        refId = c.getLong(7),
                    )
                )
            }
        }
        return out
    }

    /**
     * Repair legacy outbox ordering and previously rejected child rows.
     * Only rows with an existing matching record and prior local change are eligible.
     */
    fun pendingRecordSyncCount(): Int = readableDatabase.rawQuery(
        "SELECT COUNT(*) FROM change_log WHERE pushed = 0 AND entity IN ('record','record_item','record_answer','draft_answer','review_event','review_preference','record_tombstone')",
        null
    ).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

    fun prepareRecordSyncQueue() {
        val db = writableDatabase
        db.beginTransaction()
        try {
            if (syncState("recordSyncRepairV2") != "1") {
                db.execSQL("""
                    UPDATE change_log SET pushed = 0
                    WHERE pushed = 1 AND entity IN ('record_item','record_answer')
                      AND EXISTS (SELECT 1 FROM active_records r
                        JOIN questions q ON q.id = change_log.ref_id
                        WHERE r.id = change_log.local_id AND r.gid <> ''
                          AND (change_log.gid = q.gid OR change_log.gid = r.gid || ':' || q.gid)
                          AND EXISTS (SELECT 1 FROM change_log h WHERE h.entity = 'record'
                            AND h.local_id = r.id AND h.gid = r.gid)
                          AND NOT EXISTS (SELECT 1 FROM sync_state v
                            WHERE v.key = 'rev:' || change_log.entity || ':' || r.gid || ':' || q.gid
                              AND CAST(v.value AS INTEGER) > 0))
                """.trimIndent())
                val legacy = db.rawQuery("""
                    SELECT r.id FROM active_records r
                    WHERE r.submitted_at > 0 AND IFNULL(r.server_rev,0) = 0
                      AND NOT EXISTS (SELECT 1 FROM change_log h WHERE h.entity = 'record'
                        AND h.local_id = r.id AND h.gid = r.gid)
                      AND NOT EXISTS (SELECT 1 FROM sync_state v WHERE v.key = 'rev:record:' || r.gid
                        AND CAST(v.value AS INTEGER) > 0)
                """.trimIndent(), null).use { c ->
                    buildList { while (c.moveToNext()) add(c.getLong(0)) }
                }
                legacy.forEach { id ->
                    val gid = ensureGid(db, "record", id, "")
                    appendChange(db, "record", id, gid, "upsert", 0)
                    listSessionItems(id).forEach { item ->
                        val qGid = ensureGid(db, "question", item.questionId, "")
                        appendChange(db, "record_item", id, "$gid:$qGid", "upsert", 0, item.questionId)
                    }
                    db.rawQuery("SELECT question_id FROM record_answers WHERE record_id = ?", arrayOf(id.toString()))
                        .use { c -> buildList { while (c.moveToNext()) add(c.getLong(0)) } }
                        .forEach { qid ->
                            val qGid = ensureGid(db, "question", qid, "")
                            appendChange(db, "record_answer", id, qGid, "upsert", 0, qid)
                        }
                }
                setSyncState("recordSyncRepairV2", "1")
            }
            val records = db.rawQuery("""
                SELECT DISTINCT r.id, r.gid FROM active_records r
                JOIN change_log c ON c.local_id = r.id AND c.pushed = 0
                WHERE c.entity IN ('record_item','record_answer','draft_answer') AND r.gid <> ''
                  AND NOT EXISTS (SELECT 1 FROM change_log h WHERE h.entity = 'record'
                    AND h.local_id = r.id AND h.gid = r.gid AND h.pushed = 0)
                  AND NOT EXISTS (SELECT 1 FROM sync_state v WHERE v.key = 'rev:record:' || r.gid
                    AND CAST(v.value AS INTEGER) > 0)
            """.trimIndent(), null).use { c ->
                buildList { while (c.moveToNext()) add(c.getLong(0) to c.getString(1)) }
            }
            records.forEach { (id, gid) -> appendChange(db, "record", id, gid, "upsert", 0) }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }
    /** 上行成功后标记这些变更已推送。 */
    fun markChangesPushed(ids: Collection<Long>) {
        if (ids.isEmpty()) return
        val db = writableDatabase
        ids.chunked(400).forEach { chunk ->
            db.execSQL("UPDATE change_log SET pushed = 1 WHERE id IN (${chunk.joinToString(",")})")
        }
    }

    fun syncState(key: String): String? =
        readableDatabase.rawQuery("SELECT value FROM sync_state WHERE key = ?", arrayOf(key))
            .use { c -> if (c.moveToFirst()) c.getString(0) else null }

    fun setSyncState(key: String, value: String) {
        writableDatabase.insertWithOnConflict(
            "sync_state", null,
            ContentValues().apply { put("key", key); put("value", value) },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    /** 旧卷子按来源文件回填成组：同一份「导入自 X」的卷归一组，没有来源的落到「历史试卷」 */
    private fun backfillPaperSets(db: SQLiteDatabase) {
        data class Row(val id: Long, val source: String, val createdAt: Long)

        val rows = ArrayList<Row>()
        db.rawQuery(
            "SELECT id, IFNULL(description,''), IFNULL(created_at,0) FROM papers WHERE IFNULL(set_id,0) = 0",
            null
        ).use { c ->
            while (c.moveToNext()) rows.add(Row(c.getLong(0), c.getString(1) ?: "", c.getLong(2)))
        }
        if (rows.isEmpty()) return

        val groups = LinkedHashMap<String, MutableList<Row>>()
        rows.forEach { r -> groups.getOrPut(setTitleOf(r.source)) { ArrayList() }.add(r) }

        groups.forEach { (title, list) ->
            val created = list.map { it.createdAt }.filter { it > 0 }.minOrNull()
                ?: System.currentTimeMillis()
            val setId = db.insert("paper_sets", null, ContentValues().apply {
                put("title", title)
                put("source", list.first().source)
                put("created_at", created)
            })
            list.forEach { r ->
                db.execSQL(
                    "UPDATE papers SET set_id = ? WHERE id = ?",
                    arrayOf<Any>(setId, r.id)
                )
            }
        }
    }

    /** 补列前先查一次，重复执行不会因为「列已存在」抛异常 */
    private fun hasTable(db: SQLiteDatabase, table: String): Boolean {
        db.rawQuery(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
            arrayOf(table),
        ).use { return it.moveToFirst() }
    }

    private fun hasColumn(db: SQLiteDatabase, table: String, column: String): Boolean {
        db.rawQuery("PRAGMA table_info($table)", null).use { c ->
            val nameIndex = c.getColumnIndexOrThrow("name")
            while (c.moveToNext()) if (c.getString(nameIndex) == column) return true
        }
        return false
    }

    /**
     * v5：清掉历史词条里重复拼接的细分标签（「A·对比辨析·A」）；
     * v6：去掉标签里的「第 N 组」前缀，只留真正的细分名。
     *
     * 两件事都是重写 tag 列，索性全表扫一遍统一走 [Word.normalizeTag]，
     * 其它字段与用户试卷数据一律不动。
     */
    private fun normalizeWordTags(db: SQLiteDatabase) {
        val fixes = ArrayList<Pair<Long, String>>()
        db.rawQuery("SELECT id, tag FROM words WHERE tag <> ''", null).use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                val old = c.getString(1) ?: ""
                val fixed = Word.normalizeTag(old)
                if (fixed != old) fixes.add(id to fixed)
            }
        }
        fixes.forEach { (id, tag) ->
            db.execSQL("UPDATE words SET tag = ? WHERE id = ?", arrayOf<Any>(tag, id))
        }
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_word_tag ON words(tag)")
    }

    // ---------------- Word（词库） ----------------

    /**
     * 批量写入词条。
     *
     * 以「词条文本」为唯一键做 upsert：同名词条更新释义/分类/拼音，不会产生重复行。
     * [replaceAll] 为 true 时先清空（「整库重导」），适合词表整体换版本的场景。
     */
    fun upsertWords(words: List<Word>, replaceAll: Boolean = false): Int {
        if (words.isEmpty() && !replaceAll) return 0
        val db = writableDatabase
        db.beginTransaction()
        try {
            if (replaceAll) db.softDelete("words", null, null)
            var n = 0
            for (w in words) {
                if (w.text.isBlank()) continue
                val cv = ContentValues().apply {
                    put("text", w.text)
                    put("pinyin", w.pinyin)
                    put("initial", w.initial.ifBlank { "#" })
                    put("category", w.category)
                    // 标签按 · 拆段去重，避免同一来源重复追加后拼出「A·对比辨析·A」
                    put("tag", Word.normalizeTag(w.tag))
                    put("meaning", w.meaning)
                    put("example", w.example)
                    put("source", w.source)
                    put("created_at", if (w.createdAt > 0) w.createdAt else System.currentTimeMillis())
                }
                n += if (db.insertWithOnConflict("words", null, cv, SQLiteDatabase.CONFLICT_REPLACE) != -1L) 1 else 0
            }
            db.setTransactionSuccessful()
            return n
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 只给「标签为空」的词条补标签，用于内置词库补分组标签的增量升级。
     *
     * 与 [upsertWords] 的区别：不新增词条、不覆盖已有标签。
     * 用户删过的词不会被塞回来，用户自己导入并标过标签的词也不会被改掉。
     * 返回实际更新的行数。
     */
    fun fillWordTags(tags: Map<String, String>): Int {
        if (tags.isEmpty()) return 0
        val db = writableDatabase
        db.beginTransaction()
        try {
            var n = 0
            for ((text, rawTag) in tags) {
                if (text.isBlank()) continue
                val tag = Word.normalizeTag(rawTag)
                if (tag.isBlank()) continue
                val cv = ContentValues().apply { put("tag", tag) }
                n += db.update("words", cv, "text = ? AND (tag IS NULL OR tag = '')", arrayOf(text))
            }
            db.setTransactionSuccessful()
            return n
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 按拼音首字母排序的词条列表。
     *
     * [category] 为空表示不限分类；[tags] 非空时只保留标签段命中其中之一的词条
     * （标签之间是「或」，与分类是「且」）。空字符串代表「未标注标签」。
     * 标签按段匹配：「对比辨析」既能命中只标了这个的词，也能命中「对比辨析·第十组」。
     * [query] 非空时在词条 / 拼音 / 释义 / 标签上做包含匹配（成语汇总并进本页后，
     * 搜索就在这一层做，列表页不必自己过滤）。
     */
    fun listWords(
        category: String? = null,
        tags: Set<String> = emptySet(),
        query: String = "",
        limit: Int = 20000
    ): List<Word> {
        val out = ArrayList<Word>()
        val clauses = ArrayList<String>()
        val args = ArrayList<String>()
        if (!category.isNullOrBlank()) {
            clauses.add("category = ?")
            args.add(category)
        }
        if (tags.isNotEmpty()) {
            val ors = ArrayList<String>()
            tags.forEach { raw ->
                val t = raw.trim()
                if (t.isEmpty()) {
                    // 未标注：tag 为空串（历史数据里也可能是只有 · 的脏值，一并算进来）
                    ors.add("(tag = '' OR tag IS NULL)")
                } else {
                    ors.add("tag = ?")
                    args.add(t)
                    ors.add("tag LIKE ?")
                    args.add("$t${Word.TAG_SEP}%")
                    ors.add("tag LIKE ?")
                    args.add("%${Word.TAG_SEP}$t")
                    ors.add("tag LIKE ?")
                    args.add("%${Word.TAG_SEP}$t${Word.TAG_SEP}%")
                }
            }
            clauses.add("(" + ors.joinToString(" OR ") + ")")
        }
        val keyword = query.trim()
        if (keyword.isNotEmpty()) {
            val like = "%" + keyword.replace("%", "").replace("_", "") + "%"
            clauses.add("(text LIKE ? OR pinyin LIKE ? OR meaning LIKE ? OR tag LIKE ?)")
            repeat(4) { args.add(like) }
        }
        val where = if (clauses.isEmpty()) "" else "WHERE " + clauses.joinToString(" AND ")
        readableDatabase.rawQuery(
            "SELECT * FROM active_words $where ORDER BY initial, pinyin, text LIMIT $limit",
            if (args.isEmpty()) null else args.toTypedArray()
        ).use { c -> while (c.moveToNext()) out.add(readWord(c)) }
        return out
    }

    /**
     * 标签清单（含条数），按条数从多到少；「未标注」永远排最后。
     *
     * 标签按 · 拆成段统计——词条同时挂在多个分组下时，每个分组各记一次，
     * 这样点「对比辨析」能把所有带它的词都筛出来，而不是只命中裸标签的那批。
     * [category] 非空时只统计该分类下的标签——筛选弹窗跟着当前分类走。
     */
    fun listWordTags(category: String? = null): List<WordTagCount> {
        val where = if (category.isNullOrBlank()) "" else "WHERE category = ?"
        val args = if (category.isNullOrBlank()) null else arrayOf(category)
        val counts = HashMap<String, Int>()
        readableDatabase.rawQuery("SELECT tag FROM active_words $where", args).use { c ->
            while (c.moveToNext()) {
                Word.splitTags(c.getString(0)).forEach { t ->
                    counts[t] = (counts[t] ?: 0) + 1
                }
            }
        }
        val out = counts.map { WordTagCount(it.key, it.value) }
        return out.sortedWith(
            compareByDescending<WordTagCount> { it.name.isNotEmpty() }
                .thenByDescending { it.count }
                .thenBy { it.name }
        )
    }

    /** 分类计数：key 为分类 code（idiom / word / other），空词库返回空表 */
    fun countWordsByCategory(): Map<String, Int> {
        val out = LinkedHashMap<String, Int>()
        readableDatabase.rawQuery("SELECT category, COUNT(*) FROM active_words GROUP BY category", null)
            .use { c -> while (c.moveToNext()) out[c.getString(0) ?: ""] = c.getInt(1) }
        return out
    }

    fun countWords(): Int {
        readableDatabase.rawQuery("SELECT COUNT(*) FROM active_words", null)
            .use { c -> return if (c.moveToFirst()) c.getInt(0) else 0 }
    }

    /** 单条取词（网页编辑器用）；不存在返回 null */
    fun getWord(id: Long): Word? {
        readableDatabase.rawQuery("SELECT * FROM active_words WHERE id = ?", arrayOf(id.toString())).use { c ->
            return if (c.moveToFirst()) readWord(c) else null
        }
    }

    /**
     * 单条保存（局域网编辑器的词条编辑用），区别于批量导入的 [upsertWords]：
     *
     * - 带 [id] 走 UPDATE（编辑既有词条），改词条正文也不换行、id 不变；
     * - 不带 id 走 INSERT（新词条），撞上「词条唯一」索引算失败而不是静默覆盖。
     *
     * 返回 null = 成功；否则是直接给网页看的错误说明。
     */
    fun saveWord(w: Word, id: Long = 0L): String? {
        if (w.text.isBlank()) return "词条不能为空"
        val db = writableDatabase
        db.rawQuery(
            "SELECT id FROM active_words WHERE text = ? AND id <> ?",
            arrayOf(w.text, id.toString()),
        ).use { c -> if (c.moveToFirst()) return "词库里已经有「${w.text}」了" }

        val cv = ContentValues().apply {
            put("text", w.text)
            put("pinyin", w.pinyin)
            put("initial", w.initial.ifBlank { "#" })
            put("category", w.category)
            put("tag", Word.normalizeTag(w.tag))
            put("meaning", w.meaning)
            put("example", w.example)
            put("source", w.source)
        }
        return if (id > 0L) {
            if (db.update("words", cv, "id = ?", arrayOf(id.toString())) == 0) {
                "词条不存在（可能已被删掉），刷新列表再试"
            } else null
        } else {
            cv.put("created_at", if (w.createdAt > 0) w.createdAt else System.currentTimeMillis())
            cv.put("deleted_at", 0L)
            if (db.update("words", cv, "text = ? AND deleted_at <> 0", arrayOf(w.text)) == 0 &&
                db.insert("words", null, cv) == -1L) "写入失败" else null
        }
    }

    private fun SQLiteDatabase.softDelete(table: String, where: String?, args: Array<String>?): Int =
        update(table, ContentValues().apply { put("deleted_at", System.currentTimeMillis()) },
            if (where == null) "deleted_at = 0" else "deleted_at = 0 AND ($where)", args)

    fun deleteWord(id: Long) {
        writableDatabase.softDelete("words", "id = ?", arrayOf(id.toString()))
    }

    /** 批量删除词条（列表页长按多选删除），返回真正删掉的条数 */
    fun deleteWords(ids: Collection<Long>): Int {
        if (ids.isEmpty()) return 0
        val db = writableDatabase
        db.beginTransaction()
        try {
            var n = 0
            // 不用 SQLite 的 999 个参数上限，500 一批足够快也不会炸
            ids.toList().chunked(500).forEach { chunk ->
                val marks = chunk.joinToString(",") { "?" }
                val args = chunk.map { it.toString() }.toTypedArray()
                n += db.softDelete("words", "id IN ($marks)", args)
            }
            db.setTransactionSuccessful()
            return n
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 库里已经存在的词条文本（导入预览判重用）。
     *
     * 只查文本不查 id：导入是按「词条文本」做 upsert 的，
     * 只要文本撞上就算重复，跟来源、分类无关。
     */
    fun existingWordTexts(texts: Collection<String>): Set<String> {
        val want = texts.filter { it.isNotBlank() }.distinct()
        if (want.isEmpty()) return emptySet()
        val out = HashSet<String>(want.size)
        want.chunked(500).forEach { chunk ->
            val marks = chunk.joinToString(",") { "?" }
            readableDatabase.rawQuery(
                "SELECT text FROM active_words WHERE text IN ($marks)",
                chunk.toTypedArray()
            ).use { c -> while (c.moveToNext()) out.add(c.getString(0) ?: "") }
        }
        return out
    }

    /**
     * 删除一个标签：把这段标签从**所有**词条上摘掉，词条本身保留。
     *
     * 标签是「A·B」这种分段存储，删掉的只是其中一段；剩下没有标签的词条
     * 落成空串（筛选里的「未标注标签」）。返回受影响的词条数。
     */
    fun deleteTag(tag: String): Int {
        val target = tag.trim()
        if (target.isEmpty()) {
            // 「未标注标签」不是一个真标签，不能按标签删，返回 0 让上层提示
            return 0
        }
        val db = writableDatabase
        val fixes = ArrayList<Pair<Long, String>>()
        db.rawQuery("SELECT id, tag FROM active_words WHERE tag <> ''", null).use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                val old = c.getString(1) ?: ""
                val segments = Word.splitTags(old).filter { it.isNotEmpty() }
                if (target !in segments) continue
                fixes.add(id to segments.filter { it != target }.joinToString(Word.TAG_SEP.toString()))
            }
        }
        if (fixes.isEmpty()) return 0
        db.beginTransaction()
        try {
            fixes.forEach { (id, tag) ->
                db.execSQL("UPDATE words SET tag = ? WHERE id = ?", arrayOf<Any>(tag, id))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return fixes.size
    }

    fun clearWords() {
        writableDatabase.softDelete("words", null, null)
    }

    private fun readWord(c: Cursor) = Word(
        id = c.getLong(c.getColumnIndexOrThrow("id")),
        text = c.getString(c.getColumnIndexOrThrow("text")) ?: "",
        pinyin = c.getString(c.getColumnIndexOrThrow("pinyin")) ?: "",
        initial = c.getString(c.getColumnIndexOrThrow("initial")) ?: "#",
        category = c.getString(c.getColumnIndexOrThrow("category")) ?: "",
        tag = c.getString(c.getColumnIndexOrThrow("tag")) ?: "",
        meaning = c.getString(c.getColumnIndexOrThrow("meaning")) ?: "",
        example = c.getString(c.getColumnIndexOrThrow("example")) ?: "",
        source = c.getString(c.getColumnIndexOrThrow("source")) ?: "",
        createdAt = c.getLong(c.getColumnIndexOrThrow("created_at"))
    )

    // ---------------- Question ----------------

    private fun questionValues(q: Question): ContentValues = ContentValues().apply {
        put("type", q.type.code)
        put("stem", q.stem)
        put("material", q.material)
        put("options", q.optionsJson())
        put("answer", q.answer)
        put("analysis", q.analysis)
        put("knowledge", q.knowledge)
        put("difficulty", q.difficulty)
        put("region", q.region)
        put("subject", q.subject)
        put("source", q.source)
        put("year", q.year)
        put("score", q.score)
        put("keywords", q.keywords)
        put("option_layout", q.optionLayout)
        put("response_json", q.responseJson.ifBlank { null })
        put("grading_json", q.gradingJson.ifBlank { null })
        put("disabled", if (q.disabled) 1 else 0)
        // 空串不覆盖：本地导入的题先落库再补 gid，编辑已有题时不把服务端 gid 抹掉
        if (q.gid.isNotBlank()) put("gid", q.gid)
    }

    /** 某份试卷的题目，按卷面顺序。默认不含已禁用的题（答题 / 预览口径） */
    fun listQuestions(paperId: Long, limit: Int = 5000, includeDisabled: Boolean = false): List<Question> {
        val out = ArrayList<Question>()
        readableDatabase.rawQuery(
            """SELECT q.* FROM paper_questions pq
               JOIN questions q ON q.id = pq.question_id
               WHERE pq.paper_id = ?${if (includeDisabled) "" else " AND IFNULL(q.disabled, 0) = 0"}
               ORDER BY pq.position LIMIT ?""",
            arrayOf(paperId.toString(), limit.toString())
        ).use { c -> while (c.moveToNext()) out.add(readQuestion(c)) }
        return out
    }

    /** 某份试卷的题数。默认只数启用的题 */
    fun countQuestions(paperId: Long, includeDisabled: Boolean = false): Int {
        readableDatabase.rawQuery(
            if (includeDisabled) {
                "SELECT COUNT(*) FROM paper_questions WHERE paper_id = ?"
            } else {
                """SELECT COUNT(*) FROM paper_questions pq
                   JOIN questions q ON q.id = pq.question_id
                   WHERE pq.paper_id = ? AND IFNULL(q.disabled, 0) = 0"""
            },
            arrayOf(paperId.toString())
        ).use { c -> return if (c.moveToFirst()) c.getInt(0) else 0 }
    }

    /**
     * 只改题干 / 材料 / 解析 / 选项（图片迁移用）。
     *
     * 不整行覆盖：答案、难度、来源这些字段不参与迁移，也不该因为一次图片路径整理被重写。
     * 一批题目放在一个事务里，避免中途失败只迁了一半。
     */
    fun updateQuestionTexts(questions: List<Question>): Int {
        if (questions.isEmpty()) return 0
        val db = writableDatabase
        var n = 0
        db.beginTransaction()
        try {
            questions.forEach { q ->
                val cv = ContentValues().apply {
                    put("stem", q.stem)
                    put("material", q.material)
                    put("analysis", q.analysis)
                    put("options", q.optionsJson())
                }
                n += db.update("questions", cv, "id = ?", arrayOf(q.id.toString()))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return n
    }

    fun getQuestion(id: Long): Question? {
        readableDatabase.rawQuery("SELECT * FROM questions WHERE id = ?", arrayOf(id.toString()))
            .use { c -> return if (c.moveToFirst()) readQuestion(c) else null }
    }

    /** 按给定 id 顺序取题；动态题集开考时用它固化 session_items。 */
    fun getQuestionsInOrder(ids: List<Long>): List<Question> {
        if (ids.isEmpty()) return emptyList()
        val marks = ids.joinToString(",") { "?" }
        val byId = HashMap<Long, Question>()
        readableDatabase.rawQuery(
            "SELECT * FROM questions WHERE id IN ($marks)", ids.map { it.toString() }.toTypedArray(),
        ).use { c ->
            while (c.moveToNext()) {
                val q = readQuestion(c)
                byId[q.id] = q
            }
        }
        return ids.mapNotNull { byId[it] }
    }

    /** 某题最近一条有效结果所属的记录，供复习中心“暂停/不再复习”定位事件。 */
    fun latestReviewSource(questionId: Long): Long? = readableDatabase.rawQuery(
        """SELECT r.id FROM review_events e
           JOIN active_records r ON r.gid = e.record_gid
           WHERE e.question_gid = (SELECT IFNULL(gid, '') FROM questions WHERE id = ?)
             AND e.event_type = 'result'
           ORDER BY e.account_seq DESC, e.id DESC LIMIT 1""",
        arrayOf(questionId.toString()),
    ).use { if (it.moveToFirst()) it.getLong(0) else null }

    private fun readQuestion(c: Cursor) = Question(
        id = c.getLong(c.getColumnIndexOrThrow("id")),
        type = QuestionType.parse(c.getString(c.getColumnIndexOrThrow("type"))) ?: QuestionType.SINGLE,
        stem = c.getString(c.getColumnIndexOrThrow("stem")) ?: "",
        material = c.getString(c.getColumnIndexOrThrow("material")) ?: "",
        options = Question.optionsFromJson(c.getString(c.getColumnIndexOrThrow("options")) ?: ""),
        answer = c.getString(c.getColumnIndexOrThrow("answer")) ?: "",
        analysis = c.getString(c.getColumnIndexOrThrow("analysis")) ?: "",
        knowledge = c.getString(c.getColumnIndexOrThrow("knowledge")) ?: "",
        difficulty = c.getInt(c.getColumnIndexOrThrow("difficulty")),
        region = c.getString(c.getColumnIndexOrThrow("region")) ?: "",
        subject = c.getString(c.getColumnIndexOrThrow("subject")) ?: "",
        source = c.getString(c.getColumnIndexOrThrow("source")) ?: "",
        year = c.getString(c.getColumnIndexOrThrow("year")) ?: "",
        score = c.getDouble(c.getColumnIndexOrThrow("score")),
        keywords = c.getString(c.getColumnIndexOrThrow("keywords")) ?: "",
        optionLayout = c.getString(c.getColumnIndexOrThrow("option_layout")) ?: "",
        responseJson = c.getString(c.getColumnIndexOrThrow("response_json")) ?: "",
        gradingJson = c.getString(c.getColumnIndexOrThrow("grading_json")) ?: "",
        disabled = c.getInt(c.getColumnIndexOrThrow("disabled")) != 0,
        gid = c.getColumnIndex("gid").takeIf { it >= 0 }?.let { c.getString(it) } ?: ""
    )

    // ---------------- 全库检索 / 查重 ----------------

    private fun escapeLike(raw: String): String =
        raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")

    /** 组装检索 WHERE；调用方保证 JOIN 别名为 q / pq / p。 */
    private fun searchWhere(query: QuestionSearchQuery): Pair<String, MutableList<String>> {
        val clauses = ArrayList<String>()
        val args = ArrayList<String>()
        val keyword = query.text.trim()
        if (keyword.isNotEmpty()) {
            val like = "%${escapeLike(keyword)}%"
            val columns = listOf(
                "q.stem", "q.material", "q.analysis", "q.options", "q.knowledge", "q.source",
            )
            clauses += "(" + columns.joinToString(" OR ") { "$it LIKE ? ESCAPE '\\'" } + ")"
            repeat(columns.size) { args += like }
        }
        query.type?.takeIf { it.isNotBlank() }?.let {
            clauses += "q.type = ?"
            args += (QuestionType.parse(it)?.code ?: it.trim())
        }
        query.profile?.takeIf { it.isNotBlank() }?.let {
            clauses += "IFNULL(p.profile, 'GENERAL') = ?"
            args += it.trim()
        }
        query.subject?.takeIf { it.isNotBlank() }?.let {
            clauses += "q.subject = ?"
            args += it.trim()
        }
        query.difficulty?.let {
            clauses += "q.difficulty = ?"
            args += it.toString()
        }
        when (query.missing?.trim()?.lowercase()) {
            "answer", "noanswer", "no_answer" -> clauses += "q.type != 'subjective' AND IFNULL(TRIM(q.answer), '') = ''"
            "analysis", "noanalysis", "no_analysis" -> clauses += "IFNULL(TRIM(q.analysis), '') = ''"
            "knowledge", "noknowledge", "no_knowledge" -> clauses += "IFNULL(TRIM(q.knowledge), '') = ''"
        }
        if (!query.includeDisabled) {
            clauses += "IFNULL(q.disabled, 0) = 0"
            clauses += "IFNULL(p.disabled, 0) = 0"
        }
        query.setId?.let {
            clauses += "p.set_id = ?"
            args += it.toString()
        }
        query.paperId?.let {
            clauses += "p.id = ?"
            args += it.toString()
        }
        return (if (clauses.isEmpty()) "1 = 1" else clauses.joinToString(" AND ")) to args
    }

    /**
     * 全库检索：SQL 侧过滤 + 分页；同一道题在题库里多卷复用时只返回最近的一条卷位置。
     *
     * 返回的 [QuestionSearchHit.position] 是该卷内的卷面序号，Web 打开后可直接定位。
     */
    fun searchQuestions(query: QuestionSearchQuery): List<QuestionSearchHit> {
        val (where, args) = searchWhere(query)
        val limit = query.limit.coerceIn(1, 200)
        val offset = query.offset.coerceAtLeast(0)
        val sql = """
            WITH hits AS (
                SELECT q.id AS qid, MIN(pq.paper_id) AS pid
                FROM questions q
                JOIN paper_questions pq ON pq.question_id = q.id
                JOIN papers p ON p.id = pq.paper_id
                WHERE $where
                GROUP BY q.id
                ORDER BY q.id DESC
                LIMIT ? OFFSET ?
            )
            SELECT q.*, h.pid AS paper_id, p.name AS paper_name,
                   IFNULL(p.profile, 'GENERAL') AS paper_profile,
                   IFNULL(p.set_id, 0) AS set_id,
                   IFNULL(s.title, '') AS set_title,
                   IFNULL(pq2.position, 0) AS position
            FROM hits h
            JOIN questions q ON q.id = h.qid
            JOIN papers p ON p.id = h.pid
            LEFT JOIN paper_sets s ON s.id = p.set_id
            LEFT JOIN paper_questions pq2 ON pq2.paper_id = h.pid AND pq2.question_id = h.qid
            ORDER BY q.id DESC
        """.trimIndent()
        val allArgs = (args + limit.toString() + offset.toString()).toTypedArray()
        val out = ArrayList<QuestionSearchHit>()
        readableDatabase.rawQuery(sql, allArgs).use { c ->
            while (c.moveToNext()) {
                out += QuestionSearchHit(
                    question = readQuestion(c),
                    paperId = c.getLong(c.getColumnIndexOrThrow("paper_id")),
                    paperName = c.getString(c.getColumnIndexOrThrow("paper_name")) ?: "",
                    paperProfile = c.getString(c.getColumnIndexOrThrow("paper_profile")) ?: "GENERAL",
                    setId = c.getLong(c.getColumnIndexOrThrow("set_id")),
                    setTitle = c.getString(c.getColumnIndexOrThrow("set_title")) ?: "",
                    position = c.getInt(c.getColumnIndexOrThrow("position")),
                )
            }
        }
        return out
    }

    /** 与 [searchQuestions] 相同过滤条件的总数。 */
    fun countSearchQuestions(query: QuestionSearchQuery): Int {
        val (where, args) = searchWhere(query)
        val sql = """
            SELECT COUNT(DISTINCT q.id)
            FROM questions q
            JOIN paper_questions pq ON pq.question_id = q.id
            JOIN papers p ON p.id = pq.paper_id
            WHERE $where
        """.trimIndent()
        readableDatabase.rawQuery(sql, args.toTypedArray()).use { c ->
            return if (c.moveToFirst()) c.getInt(0) else 0
        }
    }

    /**
     * 查重候选：只取题干 / 材料做相似度，不把整行题目都拉进内存。
     *
     * 调用方（[com.lytree.qbank.ui.laneditor.LanEditorStore]）再按阈值分组；
     * 上限 1200 条，避免一次查重把大题库全部展开。
     */
    fun dedupeCandidates(
        paperId: Long? = null,
        setId: Long? = null,
        includeDisabled: Boolean = false,
        limit: Int = 800,
    ): List<QuestionSearchHit> = searchQuestions(
        QuestionSearchQuery(
            paperId = paperId,
            setId = setId,
            includeDisabled = includeDisabled,
            limit = 200,
        )
    ).let { hits ->
        // searchQuestions 单页上限 200，候选需要更多：这里按 id 倒序分批补齐到 limit。
        val cap = limit.coerceIn(1, 1200)
        if (hits.size >= cap) return@let hits
        val out = ArrayList(hits)
        var offset = hits.size
        while (out.size < cap) {
            val page = searchQuestions(
                QuestionSearchQuery(
                    paperId = paperId,
                    setId = setId,
                    includeDisabled = includeDisabled,
                    offset = offset,
                    limit = 200,
                )
            )
            if (page.isEmpty()) break
            out += page
            offset += page.size
        }
        out
    }

    // ---------------- Paper ----------------

    /**
     * 导入即建卷：一份试卷落进一个**新建的组**（标题 = 卷名）。
     *
     * 单元测试与「单卷直建」的调用方走这里；正式导入页走 [importSets]，
     * 因为一次导入可能是一组里挂好几份卷。
     */
    fun importPaper(
        name: String,
        description: String,
        durationMin: Int,
        questions: List<Question>
    ): ImportResult {
        val sets = importSets(
            listOf(SetImport(name, description, listOf(PaperImport(name, description, durationMin, questions)))),
            replace = false
        )
        return sets.firstOrNull()?.papers?.firstOrNull() ?: ImportResult(0, 0, name)
    }

    /**
     * 按「导入组」一次写入：一组 = 一次导入 = 列表里的一个标题。
     *
     * 全程一个事务：中途失败不会留下「前几组建好了、后面没了」的残局。
     * [replace] 为真时先清掉**同标题**的旧组（连同组里的卷、题目、作答记录），
     * 于是同一个文件重导一次不会越堆越多，也不会把别的组误删。
     */
    /**
     * 批量导入一组（或多组）。
     *
     * @param replace 同标题的旧组先拆掉再重建
     * @param reuseQuestionIds 覆盖时按题目 id 复用旧行，而不是删掉重建。
     *   收藏 / 笔记 / 错题本都挂在 `questions.id` 上，题目行重建一次它们就整批消失；
     *   网页编辑器每点一次「发布」都走这条路，所以必须复用。
     */
    fun importSets(
        sets: List<SetImport>,
        replace: Boolean = true,
        reuseQuestionIds: Boolean = false,
        /** 服务端拉下来的内容不回写 change_log，避免下一次同步又把它推回去。 */
        logChanges: Boolean = true,
    ): List<SetImportResult> {
        val usable = sets
            .map { s -> s.copy(papers = s.papers.filter { it.questions.isNotEmpty() }) }
            .filter { it.papers.isNotEmpty() }
        if (usable.isEmpty()) return emptyList()

        val db = writableDatabase
        db.beginTransaction()
        try {
            // 旧组里可以复用的题目 id：先记下来，重建完再把这次没用上的收尾
            val reusable = HashMap<String, Set<Long>>()
            if (replace) {
                val titles = usable.map { it.title }.toSet()
                listPaperSets(withPapers = false, includeArchived = true)
                    .filter { it.id > 0 && it.title in titles }
                    .forEach { old ->
                        if (reuseQuestionIds) {
                            val ids = questionIdsOfSet(old.id)
                            reusable[old.title] = ids
                            db.execSQL("UPDATE papers SET disabled = 1, deleted_at = ? WHERE set_id = ?",
                                arrayOf<Any>(System.currentTimeMillis(), old.id))
                            db.execSQL("UPDATE paper_sets SET deleted_at = ? WHERE id = ?",
                                arrayOf<Any>(System.currentTimeMillis(), old.id))
                        } else {
                            deletePaperSet(old.id)
                        }
                    }
            }
            val out = ArrayList<SetImportResult>(usable.size)
            usable.forEach { s ->
                val oldIds = reusable[s.title].orEmpty()
                val usedIds = HashSet<Long>()
                val setId = db.insert("paper_sets", null, setValues(s.title, s.source, s.gid))
                val setGid = ensureGid(db, "set", setId, s.gid)
                if (logChanges) appendChange(db, "set", setId, setGid, "upsert", 0)
                val papers = s.papers.map { p ->
                    insertPaper(db, setId, p, oldIds, usedIds, logChanges)
                }
                out.add(SetImportResult(setId, s.title, papers))
            }
            db.setTransactionSuccessful()
            return out
        } finally {
            db.endTransaction()
        }
    }

    /** 组里所有卷出现过的题目 id（覆盖发布时用来复用旧题目行） */
    fun questionIdsOfSet(setId: Long): Set<Long> {
        val out = HashSet<Long>()
        readableDatabase.rawQuery(
            """SELECT DISTINCT pq.question_id FROM paper_questions pq
               JOIN papers p ON p.id = pq.paper_id WHERE p.set_id = ?""",
            arrayOf(setId.toString())
        ).use { c -> while (c.moveToNext()) out.add(c.getLong(0)) }
        return out
    }

    /**
     * 建卷 + 挂题（不开事务，由调用方决定事务边界）。
     *
     * @param reusable 允许原地复用的旧题目 id（覆盖发布时传旧组里的题）
     * @param usedIds 本次已经复用过的 id，同一道题出现在多个位置时只复用一次
     */
    private fun insertPaper(
        db: SQLiteDatabase,
        setId: Long,
        paper: PaperImport,
        reusable: Set<Long> = emptySet(),
        usedIds: MutableSet<Long> = HashSet(),
        logChanges: Boolean = true,
    ): ImportResult {
        val questions = paper.questions
        val paperId = db.insert(
            "papers", null,
            paperValues(
                paper.name, paper.description, paper.durationMin, MODE_IMPORT, setId,
                paper.profile, paper.configJson, paper.gid,
                paper.sourceKind ?: PaperKind.OTHER, paper.examYear.orEmpty(), paper.examRegion.orEmpty()
            )
        )
        val paperGid = ensureGid(db, "paper", paperId, paper.gid)
        if (logChanges) appendChange(db, "paper", paperId, paperGid, "upsert", 0)
        val ids = ArrayList<Long>(questions.size)
        for (q in questions) {
            var reused = -1L
            if (q.id > 0 && q.id in reusable && q.id !in usedIds) {
                // 原地更新：题目 id 不变，收藏 / 笔记 / 错题标记才能留下来
                if (db.update("questions", questionValues(q), "id = ?", arrayOf(q.id.toString())) > 0) {
                    usedIds.add(q.id)
                    reused = q.id
                }
            }
            val qid = if (reused > 0) reused else db.insert("questions", null, questionValues(q))
            if (qid != -1L) {
                ids.add(qid)
                val qGid = ensureGid(db, "question", qid, q.gid)
                if (logChanges) appendChange(db, "question", qid, qGid, "upsert", 0)
            }
        }
        ids.forEachIndexed { i, qid ->
            db.insert("paper_questions", null, ContentValues().apply {
                put("paper_id", paperId)
                put("question_id", qid)
                put("position", i)
            })
        }
        return ImportResult(paperId, ids.size, paper.name)
    }

    // ---------------- 原地合并发布 ----------------

    /**
     * 覆盖发布：**原地合并**，不拆组、不删题、不动作答记录。
     *
     * 老做法是「拆掉整个组再重建」——旧卷连同 `records` / `exam_progress` 一起被清，
     * 再把交过卷的记录按题目 id、卷名、内容指纹搬回来（[RecordMigration]）。但搬迁总有搬不回来的：
     * 题干改过之后指纹对不上、没交卷的草稿直接丢、记录 id 也全变了。
     *
     * 这里换个方向：组、卷、题目行都不重建，只按 id 做 upsert——
     *
     * - 卷按 `id` 认（编辑器没带 id 才退回卷名）；卷名改了也只是更新名字，记录不用搬家；
     * - 题按 `id` 认，没带 id 的按「题型 + 题干 + 答案」找旧题（改过题干就找不到，但那就当成新题）；
     * - **这次没出现的旧题不删，只标 `disabled = 1`**，挂载关系也留在卷上，随时能启用回来；
     * - 这次没出现的旧卷同样只标 `papers.disabled = 1`；
     * - `records` / `record_answers` / `record_inks` / `record_question_times` / `exam_progress`
     *   一行都不碰——paper id 和 question id 都没变，历史作答原样指着它们。
     *
     * 回滚（`restoreVersion`）也走这条路：把快照里的题重新启用、把当前多出来的题停用，
     * 记录仍然留着。
     */
    fun mergeSet(s: SetImport): SetImportResult {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val existing = listPaperSets(withPapers = false, includeArchived = true)
                .firstOrNull { it.title == s.title }
            val setId = existing?.id ?: db.insert("paper_sets", null, setValues(s.title, s.source, s.gid))
            val setGid = ensureGid(db, "set", setId, s.gid)
            appendChange(db, "set", setId, setGid, "upsert", 0)

            // 旧卷（含已停用的）：id → 卷名
            val oldPapers = LinkedHashMap<Long, String>()
            db.rawQuery("SELECT id, name FROM papers WHERE deleted_at = 0 AND set_id = ? ORDER BY id", arrayOf(setId.toString()))
                .use { c -> while (c.moveToNext()) oldPapers[c.getLong(0)] = c.getString(1) ?: "" }
            // 卷名 → id：重名不猜（只认唯一的那个）
            val oldPaperByName = oldPapers.entries.groupBy({ it.value }, { it.key })
                .filterValues { it.size == 1 }
                .mapValues { it.value.single() }

            // 旧题（含已禁用的）：id → 内容键，用于「删了又加回来」时找回原行
            val oldQuestions = LinkedHashMap<Long, RecordMigration.QuestionKey>()
            db.rawQuery(
                """SELECT DISTINCT q.id, q.type, q.stem, q.answer FROM questions q
                   JOIN paper_questions pq ON pq.question_id = q.id
                   JOIN papers p ON p.id = pq.paper_id
                   WHERE p.set_id = ? ORDER BY q.id""",
                arrayOf(setId.toString())
            ).use { c ->
                while (c.moveToNext()) {
                    oldQuestions[c.getLong(0)] = RecordMigration.QuestionKey(
                        type = c.getString(1) ?: "", stem = c.getString(2) ?: "", answer = c.getString(3) ?: "",
                    )
                }
            }
            val fpToOld = HashMap<String, Long>()
            oldQuestions.forEach { (id, key) -> fpToOld.putIfAbsent(key.fingerprint, id) }

            // 旧的挂载顺序：卷 → 题目 id（按 position）。本次没回传的题要按原位置留在卷上
            val oldLinks = HashMap<Long, MutableList<Long>>()
            db.rawQuery(
                """SELECT pq.paper_id, pq.question_id FROM paper_questions pq
                   JOIN papers p ON p.id = pq.paper_id
                   WHERE p.set_id = ? ORDER BY pq.paper_id, pq.position""",
                arrayOf(setId.toString())
            ).use { c ->
                while (c.moveToNext()) {
                    oldLinks.getOrPut(c.getLong(0)) { ArrayList() }.add(c.getLong(1))
                }
            }

            val used = HashSet<Long>()
            val keptPapers = HashSet<Long>()

            val results = s.papers.map { p ->
                val oldPaperId = (p.id.takeIf { it > 0 && it in oldPapers }) ?: oldPaperByName[p.name]
                val paperId = if (oldPaperId != null) {
                    // 原地更新：created_at 不动，否则列表排序会跟着每次发布乱跳
                    db.update(
                        "papers",
                        ContentValues().apply {
                            put("name", p.name)
                            put("description", p.description)
                            put("duration_min", p.durationMin)
                            put("set_id", setId)
                            put("profile", p.profile.code)
                            put("config_json", normalizePaperConfig(p.configJson))
                            // 元数据只在本次显式提供时覆盖，旧模板重发不会把已有卷种清成 other。
                            p.sourceKind?.let { put("source_kind", it.code) }
                            p.examYear?.let { put("exam_year", it.trim()) }
                            p.examRegion?.let { put("exam_region", it.trim()) }
                            put("disabled", 0)
                        },
                        "id = ?", arrayOf(oldPaperId.toString())
                    )
                    oldPaperId
                } else {
                    db.insert(
                        "papers", null,
                        paperValues(
                            p.name, p.description, p.durationMin, MODE_IMPORT, setId,
                            p.profile, p.configJson, p.gid,
                            p.sourceKind ?: PaperKind.OTHER, p.examYear.orEmpty(), p.examRegion.orEmpty()
                        )
                    )
                }
                val paperGid = ensureGid(db, "paper", paperId, p.gid)
                appendChange(db, "paper", paperId, paperGid, "upsert", 0)
                keptPapers.add(paperId)

                val before = oldLinks[paperId].orEmpty()
                db.delete("paper_questions", "paper_id = ?", arrayOf(paperId.toString()))

                val ids = ArrayList<Long>(p.questions.size)
                val inThisPaper = HashSet<Long>()
                p.questions.forEach { q ->
                    val qid = resolveQuestionId(db, q, oldQuestions, fpToOld, used)
                    if (!inThisPaper.add(qid)) return@forEach
                    db.update("questions", questionValues(q), "id = ?", arrayOf(qid.toString()))
                    val qGid = ensureGid(db, "question", qid, q.gid)
                    appendChange(db, "question", qid, qGid, "upsert", 0)
                    db.insert("paper_questions", null, ContentValues().apply {
                        put("paper_id", paperId)
                        put("question_id", qid)
                        put("position", ids.size)
                    })
                    ids.add(qid)
                }

                // 本次没回传的旧题：留在卷上（原位置 + 1000，排在启用题后面），统一标禁用
                before.forEachIndexed { i, qid ->
                    if (qid in used || qid in ids) return@forEachIndexed
                    db.insertWithOnConflict(
                        "paper_questions", null,
                        ContentValues().apply {
                            put("paper_id", paperId)
                            put("question_id", qid)
                            put("position", i + 1000)
                        },
                        SQLiteDatabase.CONFLICT_IGNORE
                    )
                }

                ImportResult(paperId, p.questions.count { !it.disabled }, p.name)
            }

            // 没出现在这次发布里的旧卷：停用，不删（卷上的记录还指着它）。
            // 这些卷里的题同样保持原状——整卷只是被收起来了，不是逐题禁用；
            // 而**保留卷**上没回传的题才是真的从卷面拿掉了，按禁用处理。
            val hiddenPaperQuestions = oldLinks.filterKeys { it !in keptPapers }.values.flatten().toSet()
            oldPapers.keys.forEach { pid ->
                if (pid !in keptPapers) {
                    db.update("papers", ContentValues().apply { put("disabled", 1) }, "id = ?", arrayOf(pid.toString()))
                    val gid = gidInTx(db, "paper", pid)
                    if (gid.isNotBlank()) appendChange(db, "paper", pid, gid, "disable", 0)
                }
            }
            // 没出现在这次发布里的旧题：停用，不删
            oldQuestions.keys.forEach { qid ->
                if (qid !in used && qid !in hiddenPaperQuestions) {
                    db.update("questions", ContentValues().apply { put("disabled", 1) }, "id = ?", arrayOf(qid.toString()))
                    val gid = gidInTx(db, "question", qid)
                    if (gid.isNotBlank()) appendChange(db, "question", qid, gid, "disable", 0)
                }
            }

            db.setTransactionSuccessful()
            return SetImportResult(setId, s.title, results)
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 本次发布里的一道题落到哪个题目 id 上：
     * 1. 带了 id 且确实属于这一组 → 原地复用（内容改了也还是它；同一题出现在多卷时共用这一行）；
     * 2. 没带 id（或 id 不属于本组）→ 按内容指纹找旧题（删了又加回来的那道会被找回原行）；
     * 3. 都没有 → 新建一行。
     *
     * [used] 记录「本次发布认领了哪些旧题」，用来判断剩下的旧题是不是被拿掉了。
     */
    private fun resolveQuestionId(
        db: SQLiteDatabase,
        q: Question,
        oldQuestions: Map<Long, RecordMigration.QuestionKey>,
        fpToOld: Map<String, Long>,
        used: MutableSet<Long>,
    ): Long {
        if (q.id > 0 && q.id in oldQuestions) {
            used.add(q.id)
            return q.id
        }
        val key = RecordMigration.QuestionKey(q.type.code, q.stem, q.answer)
        val hit = fpToOld[key.fingerprint]
        if (hit != null && hit !in used) {
            used.add(hit)
            return hit
        }
        val newId = db.insert("questions", null, questionValues(q))
        used.add(newId)
        return newId
    }

    /**
     * 批量启用 / 禁用题目。禁用不删行：收藏、笔记、历史作答都还挂着。
     * 返回实际改动的题数。
     */
    fun setQuestionsDisabled(ids: Collection<Long>, disabled: Boolean): Int {
        if (ids.isEmpty()) return 0
        val db = writableDatabase
        var n = 0
        db.beginTransaction()
        try {
            val cv = ContentValues().apply { put("disabled", if (disabled) 1 else 0) }
            ids.chunked(400).forEach { chunk ->
                n += db.update("questions", cv, "id IN (${chunk.joinToString(",")})", null)
            }
            val op = if (disabled) "disable" else "enable"
            ids.forEach { id ->
                val gid = gidInTx(db, "question", id)
                if (gid.isNotBlank()) appendChange(db, "question", id, gid, op, 0)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return n
    }

    /** 批量启用 / 禁用整卷。停用的卷不出现在列表与整组作答里，记录保留 */
    fun setPapersDisabled(ids: Collection<Long>, disabled: Boolean): Int {
        if (ids.isEmpty()) return 0
        val db = writableDatabase
        var n = 0
        db.beginTransaction()
        try {
            val cv = ContentValues().apply { put("disabled", if (disabled) 1 else 0) }
            ids.chunked(400).forEach { chunk ->
                n += db.update("papers", cv, "id IN (${chunk.joinToString(",")})", null)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return n
    }

    /** 组里已禁用的题：网页编辑器「已禁用」区用，含所在卷名 */
    fun disabledQuestionsOfSet(setId: Long): List<Pair<Long, String>> {
        val out = ArrayList<Pair<Long, String>>()
        readableDatabase.rawQuery(
            """SELECT DISTINCT q.id, p.name FROM questions q
               JOIN paper_questions pq ON pq.question_id = q.id
               JOIN papers p ON p.id = pq.paper_id
               WHERE p.set_id = ? AND IFNULL(q.disabled, 0) = 1
               ORDER BY p.id, pq.position""",
            arrayOf(setId.toString())
        ).use { c -> while (c.moveToNext()) out.add(c.getLong(0) to (c.getString(1) ?: "")) }
        return out
    }

    /**
     * 用给定的题目（按传入顺序）生成一份新试卷——「错题重练」用：从练习记录里挑出答错的题再练一遍。
     *
     * 复用原有题目行，不复制题干：同一道题可以同时属于原卷和重练卷，
     * 收藏 / 笔记 / 笔迹按题目 id 挂，练第二轮时照样在。
     */
    fun createPaperFromQuestions(
        paperName: String,
        questionIds: List<Long>,
        durationMin: Int = 0,
        description: String = ""
    ): Long {
        if (questionIds.isEmpty()) return 0L
        val db = writableDatabase
        db.beginTransaction()
        try {
            // 重练卷不是导入来的，统一挂在「错题重练」这一组下面，别把导入标题混脏
            val setId = findOrCreateSet(RETRY_SET_TITLE, "错题重练")
            val pid = db.insert(
                "papers", null,
                paperValues(paperName, description, durationMin, MODE_RETRY, setId)
            )
            questionIds.forEachIndexed { i, qid ->
                db.insert("paper_questions", null, ContentValues().apply {
                    put("paper_id", pid)
                    put("question_id", qid)
                    put("position", i)
                })
            }
            db.setTransactionSuccessful()
            return pid
        } finally {
            db.endTransaction()
        }
    }

    private fun paperValues(
        name: String,
        description: String,
        durationMin: Int,
        mode: String,
        setId: Long = 0,
        profile: PaperProfile = PaperProfile.GENERAL,
        configJson: String = "{}",
        gid: String = "",
        sourceKind: PaperKind = PaperKind.OTHER,
        examYear: String = "",
        examRegion: String = "",
    ): ContentValues = ContentValues().apply {
        put("name", name)
        put("description", description)
        put("created_at", System.currentTimeMillis())
        put("duration_min", durationMin)
        put("mode", mode)
        put("set_id", setId)
        put("profile", profile.code)
        put("config_json", normalizePaperConfig(configJson))
        put("source_kind", sourceKind.code)
        put("exam_year", examYear.trim())
        put("exam_region", examRegion.trim())
        if (gid.isNotBlank()) put("gid", gid)
    }

    /** 只改卷型/配置，不影响科目模块、题目顺序、作答和历史成绩。 */
    fun updatePaperProfile(paperId: Long, profile: PaperProfile, configJson: String? = null): Int {
        val values = ContentValues().apply {
            put("profile", profile.code)
            if (configJson != null) put("config_json", normalizePaperConfig(configJson))
        }
        return writableDatabase.update("papers", values, "id = ?", arrayOf(paperId.toString()))
    }

    /**
     * 只改卷级元数据：来源卷种、年份、地区、卷型与配置。
     *
     * 不碰 `paper_questions`、题目 `subject`、作答范围键、记录 id 或历史成绩；
     * 传 null 的字段保持原值，避免一次只改年份把卷种清掉。
     */
    fun updatePaperMetadata(
        paperId: Long,
        sourceKind: PaperKind? = null,
        examYear: String? = null,
        examRegion: String? = null,
        profile: PaperProfile? = null,
        configJson: String? = null,
        contentRev: Int? = null,
    ): Int {
        val values = ContentValues()
        sourceKind?.let { values.put("source_kind", it.code) }
        examYear?.let { values.put("exam_year", it.trim()) }
        examRegion?.let { values.put("exam_region", it.trim()) }
        profile?.let { values.put("profile", it.code) }
        configJson?.let { values.put("config_json", normalizePaperConfig(it)) }
        contentRev?.let { values.put("content_rev", it.coerceAtLeast(0)) }
        if (values.size() == 0) return 0
        return writableDatabase.update("papers", values, "id = ?", arrayOf(paperId.toString()))
    }

    // ---------------- 按需离线：目录 / 包安装 / 删除 / 下载队列 ----------------

    /**
     * 写入在线目录：只同步组/卷的元数据与远端版本，不碰题目、记录、草稿和已有下载包。
     *
     * 组的次序（`sort_order`）也在这里落地：它是网页编辑器拖出来、存在服务端的列表偏好，
     * 同步变更流不带它（改顺序不算内容版本），所以只有刷新目录时才跟得上。
     * 本地已有但服务端目录里消失的卷不删除——旧数据仍可离线使用；是否更新由用户确认。
     * 返回本次新增或更新的卷数。
     */
    fun applyCatalog(catalog: List<CatalogSet>): Int {
        if (catalog.isEmpty()) return 0
        val db = writableDatabase
        var paperCount = 0
        db.beginTransaction()
        try {
            catalog.forEach { set ->
                if (set.gid.isBlank()) return@forEach
                val existingSet = rowIdByGid(db, "paper_sets", "set", set.gid)
                val setValues = ContentValues().apply {
                    put("title", set.title.ifBlank { "未命名组" })
                    put("source", set.source)
                    put("updated_at", set.updatedAt)
                    put("archived", if (set.archived) 1 else 0)
                    // 组的次序由网页编辑器拖出来、存在服务端；目录是它在端上的唯一来源，
                    // 所以每次刷新都整列覆盖，首页列表才能和服务端一致。
                    put("sort_order", set.sortOrder)
                    put("gid", set.gid)
                }
                val setId = if (existingSet != null) {
                    db.update("paper_sets", setValues, "id = ?", arrayOf(existingSet.toString()))
                    existingSet
                } else {
                    setValues.put("created_at", System.currentTimeMillis())
                    db.insert("paper_sets", null, setValues)
                }
                ensureGid(db, "set", setId, set.gid)
                // 目录是整组快照。只隐藏已撤回的云端占位行，保留本地正文、记录和行 ID。
                db.execSQL(
                    """UPDATE papers SET download_state = ?
                       WHERE set_id = ? AND download_state = ? AND downloaded_at = 0
                         AND (remote_rev > 0 OR remote_updated_at > 0 OR remote_content_rev > 0)
                         AND NOT EXISTS (SELECT 1 FROM paper_questions WHERE paper_id = papers.id)""",
                    arrayOf(Paper.DOWNLOAD_UNAVAILABLE, setId, Paper.DOWNLOAD_NOT_DOWNLOADED),
                )
                set.papers.forEachIndexed { index, paper ->
                    if (paper.gid.isBlank()) return@forEachIndexed
                    paperCount++
                    val existingPaper = rowIdByGid(db, "papers", "paper", paper.gid)
                    val values = ContentValues().apply {
                        put("sort_order", index)
                        put("name", paper.name.ifBlank { "未命名卷" })
                        put("description", paper.description)
                        put("duration_min", paper.durationMin)
                        put("set_id", setId)
                        put("profile", paper.profile.code)
                        put("config_json", normalizePaperConfig(paper.configJson))
                        put("source_kind", paper.sourceKind.code)
                        put("exam_year", paper.examYear.trim())
                        put("exam_region", paper.examRegion.trim())
                        put("remote_content_rev", paper.contentRev)
                        put("remote_rev", paper.rev)
                        put("remote_updated_at", paper.updatedAt)
                        put("remote_content_hash", paper.contentHash)
                        put("gid", paper.gid)
                    }
                    if (existingPaper != null) {
                        db.update("papers", values, "id = ?", arrayOf(existingPaper.toString()))
                        db.execSQL(
                            "UPDATE papers SET download_state = ? WHERE id = ? AND download_state = ?",
                            arrayOf(Paper.DOWNLOAD_NOT_DOWNLOADED, existingPaper, Paper.DOWNLOAD_UNAVAILABLE),
                        )
                    } else {
                        values.put("created_at", System.currentTimeMillis())
                        values.put("mode", MODE_IMPORT)
                        values.put("downloaded_at", 0)
                        values.put("download_state", Paper.DOWNLOAD_NOT_DOWNLOADED)
                        values.put("download_error", "")
                        values.put("manifest_json", "{}")
                        val id = db.insert("papers", null, values)
                        ensureGid(db, "paper", id, paper.gid)
                    }
                }
            }
            // 第二趟才落父子关系：父套卷可能排在子套卷后面，先全部建行再按 gid 找父行。
            catalog.forEach { set ->
                val childId = rowIdByGid(db, "paper_sets", "set", set.gid) ?: return@forEach
                val parentId = set.parentGid
                    .takeIf { it.isNotBlank() && it != set.gid }
                    ?.let { rowIdByGid(db, "paper_sets", "set", it) }
                    ?: 0L
                db.update(
                    "paper_sets",
                    ContentValues().apply { put("parent_id", parentId) },
                    "id = ?",
                    arrayOf(childId.toString()),
                )
            }
            db.setTransactionSuccessful()
            return paperCount
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 安装一份已校验的离线包：按 paper gid 原地 upsert，按题目 gid/内容指纹复用旧题行。
     *
     * 更新失败时事务回滚，旧包继续可用；成功时不删除 records / 草稿 / 收藏 / 笔记 / 复习事件，
     * 也不调用会清空整组数据的 `importSets(replace = true)`。
     * 本次没出现的旧题只标记 disabled，不删除题目行。
     */
    fun installPaperPackage(
        paper: PaperImport,
        setTitle: String = "",
        manifestJson: String = "{}",
        mediaUrls: List<String> = emptyList(),
        privateEvidence: List<PrivateQuestionEvidence.Download> = emptyList(),
    ): Long {
        require(paper.gid.isNotBlank()) { "离线包缺少 paper gid" }
        val db = writableDatabase
        val now = System.currentTimeMillis()
        db.beginTransaction()
        try {
            val setId = resolveSetId(db, paper.setGid, setTitle.ifBlank { paper.name })
            val existingPaper = rowIdByGid(db, "papers", "paper", paper.gid)
            val values = ContentValues().apply {
                put("deleted_at", 0L)
                put("disabled", 0)
                put("name", paper.name.ifBlank { "未命名卷" })
                put("description", paper.description)
                put("duration_min", paper.durationMin)
                put("set_id", setId)
                put("profile", paper.profile.code)
                put("config_json", normalizePaperConfig(paper.configJson))
                put("source_kind", (paper.sourceKind ?: PaperKind.OTHER).code)
                put("exam_year", paper.examYear.orEmpty().trim())
                put("exam_region", paper.examRegion.orEmpty().trim())
                put("content_rev", paper.contentRev.coerceAtLeast(0))
                put("rev", paper.rev.coerceAtLeast(0))
                put("updated_at", paper.updatedAt)
                put("content_hash", paper.contentHash)
                put("downloaded_at", now)
                put("download_state", Paper.DOWNLOAD_DOWNLOADED)
                put("download_size_bytes", paper.downloadSizeBytes.coerceAtLeast(0))
                put("download_error", "")
                put("manifest_json", manifestJson.ifBlank { "{}" })
                put("gid", paper.gid)
            }
            val paperId = if (existingPaper != null) {
                db.update("papers", values, "id = ?", arrayOf(existingPaper.toString()))
                existingPaper
            } else {
                values.put("created_at", now)
                values.put("mode", MODE_IMPORT)
                db.insert("papers", null, values)
            }
            ensureGid(db, "paper", paperId, paper.gid)
            require(privateEvidence.all { it.paper==paper.gid } &&
                privateEvidence.map { it.question }.distinct().size==privateEvidence.size &&
                privateEvidence.map { it.owner }.distinct().size<=1)
            val sourceByGid=privateEvidence.associateBy { it.question }
            PrivateQuestionEvidence.clearDownload(db,paperId)

            val oldQuestions = ArrayList<OldQuestionRow>()
            db.rawQuery(
                """SELECT q.id, IFNULL(q.gid, ''), q.type, q.stem, q.answer, pq.position
                   FROM paper_questions pq JOIN questions q ON q.id = pq.question_id
                   WHERE pq.paper_id = ? ORDER BY pq.position, q.id""",
                arrayOf(paperId.toString())
            ).use { c ->
                while (c.moveToNext()) {
                    oldQuestions.add(
                        OldQuestionRow(
                            id = c.getLong(0),
                            gid = c.getString(1).orEmpty(),
                            key = RecordMigration.QuestionKey(
                                type = c.getString(2).orEmpty(),
                                stem = c.getString(3).orEmpty(),
                                answer = c.getString(4).orEmpty(),
                            ),
                            position = c.getInt(5),
                        )
                    )
                }
            }
            db.delete("paper_questions", "paper_id = ?", arrayOf(paperId.toString()))

            val used = HashSet<Long>()
            paper.questions.distinctBy { it.gid.ifBlank { "${it.type.code}\u0000${it.stem}\u0000${it.answer}" } }
                .forEachIndexed { position, question ->
                    var questionId = -1L
                    if (question.gid.isNotBlank()) {
                        questionId = oldQuestions.firstOrNull { it.gid == question.gid }?.id ?: -1L
                    }
                    if (questionId <= 0) {
                        val fp = RecordMigration.QuestionKey(
                            type = question.type.code,
                            stem = question.stem,
                            answer = question.answer,
                        ).fingerprint
                        questionId = oldQuestions.firstOrNull {
                            it.id !in used && it.key.fingerprint == fp
                        }?.id ?: -1L
                    }
                    val qid = if (questionId > 0) {
                        db.update("questions", questionValues(question), "id = ?", arrayOf(questionId.toString()))
                        questionId
                    } else {
                        db.insert("questions", null, questionValues(question))
                    }
                    if (qid <= 0) return@forEachIndexed
                    used.add(qid)
                    val installedGid=ensureGid(db, "question", qid, question.gid)
                    sourceByGid[question.gid]?.let { source ->
                        require(installedGid==source.question &&
                            questionSnapshot(com.lytree.qbank.data.cloud.CloudSync.toQuestion(JSONObject(source.snapshot))).toString()==questionSnapshot(question).toString())
                        PrivateQuestionEvidence.install(db,paperId,qid,source,PrivateQuestionEvidence.hash(questionSnapshot(question).toString()))
                    }
                    db.insertWithOnConflict(
                        "paper_questions", null,
                        ContentValues().apply {
                            put("paper_id", paperId)
                            put("question_id", qid)
                            put("position", position)
                        },
                        SQLiteDatabase.CONFLICT_IGNORE,
                    )
                }

            // 新包里没有的旧题：留在卷上但停用，历史记录仍能按题目 id 找到它们。
            // 若这道题还被别的卷引用，不能全局停用，否则会把别的卷也一起藏掉。
            oldQuestions.filter { it.id !in used }.forEach { old ->
                db.execSQL(
                    """UPDATE questions SET disabled = 1
                       WHERE id = ? AND NOT EXISTS (
                           SELECT 1 FROM paper_questions pq
                           WHERE pq.question_id = ? AND pq.paper_id <> ?)""",
                    arrayOf(old.id, old.id, paperId),
                )
                db.insertWithOnConflict(
                    "paper_questions", null,
                    ContentValues().apply {
                        put("paper_id", paperId)
                        put("question_id", old.id)
                        put("position", old.position + 1000)
                    },
                    SQLiteDatabase.CONFLICT_IGNORE,
                )
            }

            db.delete("offline_resources", "paper_gid = ?", arrayOf(paper.gid))
            mediaUrls.map { it.trim() }.filter { it.isNotEmpty() }.distinct().forEach { url ->
                db.insertWithOnConflict(
                    "offline_resources", null,
                    ContentValues().apply {
                        put("paper_gid", paper.gid)
                        put("url", url)
                        put("kind", "image")
                    },
                    SQLiteDatabase.CONFLICT_REPLACE,
                )
            }
            db.setTransactionSuccessful()
            return paperId
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 默认删除离线包：只清正文挂载与下载元数据，保留 records / 草稿 / 收藏 / 笔记 / 复习事件。
     * 显式删除学习记录仍走原来的 [deletePaper]（需要二次确认）。
     */
    fun deletePaperDownload(paperGid: String): Boolean {
        if (paperGid.isBlank()) return false
        val db = writableDatabase
        db.beginTransaction()
        try {
            val paperId = rowIdByGid(db, "papers", "paper", paperGid) ?: return false
            PrivateQuestionEvidence.clearDownload(db,paperId)
            // 保留挂载关系与题目行（记录/收藏/笔记都挂在题目 id 上），只把正文停用；
            // 这样重新下载时仍能按 gid 复用旧题行，学习数据不会换一批 id 后失联。
            db.execSQL(
                """UPDATE questions SET disabled = 1
                   WHERE id IN (SELECT question_id FROM paper_questions WHERE paper_id = ?)
                     AND NOT EXISTS (SELECT 1 FROM paper_questions pq
                                     WHERE pq.question_id = questions.id AND pq.paper_id <> ?)""",
                arrayOf(paperId, paperId),
            )
            db.update(
                "papers",
                ContentValues().apply {
                    put("download_state", Paper.DOWNLOAD_NOT_DOWNLOADED)
                    put("downloaded_at", 0)
                    put("download_size_bytes", 0)
                    put("download_error", "")
                    put("content_hash", "")
                    put("content_rev", 0)
                    put("rev", 0)
                    put("updated_at", 0)
                    put("manifest_json", "{}")
                },
                "id = ?", arrayOf(paperId.toString()),
            )
            db.delete("offline_resources", "paper_gid = ?", arrayOf(paperGid))
            db.delete("download_tasks", "paper_gid = ?", arrayOf(paperGid))
            db.setTransactionSuccessful()
            return true
        } finally {
            db.endTransaction()
        }
    }

    /** 某份卷的媒体 URL（删除前先取，删完再用 [offlineResourceReferenceCount] 判断是否仍被别的卷引用）。 */
    fun offlineResourceUrls(paperGid: String): List<String> =
        readableDatabase.rawQuery(
            "SELECT DISTINCT url FROM offline_resources WHERE paper_gid = ?",
            arrayOf(paperGid),
        ).use { c ->
            val out = ArrayList<String>()
            while (c.moveToNext()) out.add(c.getString(0).orEmpty())
            out
        }

    fun offlineResourceReferenceCount(url: String): Int =
        readableDatabase.rawQuery(
            "SELECT COUNT(*) FROM offline_resources WHERE url = ?",
            arrayOf(url),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }

    fun paperIdByGid(gid: String): Long? =
        if (gid.isBlank()) null else rowIdByGid(readableDatabase, "papers", "paper", gid)

    fun paperGidOfId(paperId: Long): String? =
        if (paperId <= 0) null else gidInTx(readableDatabase, "paper", paperId).takeIf { it.isNotBlank() }

    fun catalogSetTitleForPaperGid(paperGid: String): String =
        readableDatabase.rawQuery(
            """SELECT IFNULL(s.title, '') FROM papers p
               JOIN paper_sets s ON s.id = p.set_id
               WHERE p.gid = ? LIMIT 1""",
            arrayOf(paperGid),
        ).use { if (it.moveToFirst()) it.getString(0).orEmpty() else "" }

    fun paperGidsForSetGid(setGid: String): List<String> {
        if (setGid.isBlank()) return emptyList()
        return readableDatabase.rawQuery(
            """SELECT p.gid FROM papers p JOIN paper_sets s ON s.id = p.set_id
               WHERE s.gid = ? AND IFNULL(p.gid, '') <> ''
                 AND IFNULL(p.download_state, '') <> '${Paper.DOWNLOAD_UNAVAILABLE}'
               ORDER BY p.created_at, p.id""",
            arrayOf(setGid),
        ).use { c ->
            val out = ArrayList<String>()
            while (c.moveToNext()) out.add(c.getString(0))
            out
        }
    }

    fun listDownloadedPaperGids(): List<String> =
        readableDatabase.rawQuery(
            """SELECT gid FROM papers
               WHERE IFNULL(gid, '') <> ''
                 AND (IFNULL(downloaded_at, 0) > 0
                      OR IFNULL(download_state, '') IN ('local', 'downloaded', 'update_available'))
               ORDER BY id""",
            null,
        ).use { c ->
            val out = ArrayList<String>()
            while (c.moveToNext()) out.add(c.getString(0))
            out
        }

    fun updatePaperRemoteVersions(
        paperGid: String,
        contentRev: Int,
        rev: Int,
        updatedAt: Long,
        contentHash: String,
    ): Int = writableDatabase.update(
        "papers",
        ContentValues().apply {
            put("remote_content_rev", contentRev)
            put("remote_rev", rev)
            put("remote_updated_at", updatedAt)
            put("remote_content_hash", contentHash)
        },
        "gid = ?", arrayOf(paperGid),
    )

    /** 只读版本列，不加载题目；更新检查不能因为「看看有没有新版」把整库正文读一遍。 */
    fun paperVersionByGid(gid: String): ContentVersion? =
        readableDatabase.rawQuery(
            """SELECT IFNULL(content_rev, 0), IFNULL(rev, 0), IFNULL(updated_at, 0),
                      IFNULL(content_hash, '')
               FROM papers WHERE gid = ? LIMIT 1""",
            arrayOf(gid),
        ).use { c ->
            if (!c.moveToFirst()) return null
            ContentVersion(
                contentRev = c.getInt(0),
                rev = c.getInt(1),
                updatedAt = c.getLong(2),
                contentHash = c.getString(3).orEmpty(),
            )
        }

    fun findDownloadTask(paperGid: String): DownloadTask? =
        readableDatabase.rawQuery(
            "SELECT * FROM download_tasks WHERE paper_gid = ? LIMIT 1",
            arrayOf(paperGid),
        ).use { c -> if (c.moveToFirst()) readDownloadTask(c) else null }

    fun listDownloadTasks(): List<DownloadTask> =
        readableDatabase.rawQuery(
            "SELECT * FROM download_tasks ORDER BY created_at, id", null,
        ).use { c ->
            val out = ArrayList<DownloadTask>()
            while (c.moveToNext()) out.add(readDownloadTask(c))
            out
        }

    fun enqueueDownloadTask(paperGid: String, now: Long = System.currentTimeMillis()): DownloadTask? {
        if (paperGid.isBlank()) return null
        val existing = findDownloadTask(paperGid)
        if (existing != null) {
            if (existing.state in DownloadTask.TERMINAL_STATES) {
                writableDatabase.update(
                    "download_tasks",
                    ContentValues().apply {
                        put("state", DownloadTask.STATE_QUEUED)
                        put("progress", 0f)
                        put("downloaded_bytes", 0)
                        put("error_code", "")
                        put("error_message", "")
                        put("updated_at", now)
                    },
                    "id = ?", arrayOf(existing.id.toString()),
                )
                return existing.copy(
                    state = DownloadTask.STATE_QUEUED, progress = 0f,
                    downloadedBytes = 0, errorCode = "", errorMessage = "", updatedAt = now,
                )
            }
            return existing
        }
        val values = ContentValues().apply {
            put("scope_type", DownloadTask.SCOPE_PAPER)
            put("scope_gid", paperGid)
            put("paper_gid", paperGid)
            put("state", DownloadTask.STATE_QUEUED)
            put("created_at", now)
            put("updated_at", now)
        }
        val id = writableDatabase.insertOrThrow("download_tasks", null, values)
        return DownloadTask(
            id = id,
            scopeType = DownloadTask.SCOPE_PAPER,
            scopeGid = paperGid,
            paperGid = paperGid,
            state = DownloadTask.STATE_QUEUED,
            createdAt = now,
            updatedAt = now,
        )
    }

    fun updateDownloadTask(task: DownloadTask) {
        writableDatabase.update(
            "download_tasks",
            ContentValues().apply {
                put("state", task.state)
                put("progress", task.progress)
                put("downloaded_bytes", task.downloadedBytes)
                put("total_bytes", task.totalBytes)
                put("error_code", task.errorCode)
                put("error_message", task.errorMessage)
                put("attempts", task.attempts)
                put("updated_at", System.currentTimeMillis())
            },
            "id = ?", arrayOf(task.id.toString()),
        )
    }

    fun nextQueuedDownloadTask(): DownloadTask? =
        readableDatabase.rawQuery(
            "SELECT * FROM download_tasks WHERE state = ? ORDER BY created_at, id LIMIT 1",
            arrayOf(DownloadTask.STATE_QUEUED),
        ).use { c -> if (c.moveToFirst()) readDownloadTask(c) else null }

    fun requeueInterruptedDownloadTasks(now: Long = System.currentTimeMillis()): Int =
        writableDatabase.update(
            "download_tasks",
            ContentValues().apply {
                put("state", DownloadTask.STATE_QUEUED)
                put("error_code", "")
                put("error_message", "")
                put("updated_at", now)
            },
            "state IN (?, ?, ?)",
            arrayOf(
                DownloadTask.STATE_DOWNLOADING,
                DownloadTask.STATE_VERIFYING,
                DownloadTask.STATE_INSTALLING,
            ),
        )

    fun deleteDownloadTask(id: Long) {
        if (id > 0) writableDatabase.delete("download_tasks", "id = ?", arrayOf(id.toString()))
    }

    private fun readDownloadTask(c: Cursor): DownloadTask = DownloadTask(
        id = c.getLong(c.getColumnIndexOrThrow("id")),
        scopeType = c.getString(c.getColumnIndexOrThrow("scope_type")).orEmpty(),
        scopeGid = c.getString(c.getColumnIndexOrThrow("scope_gid")).orEmpty(),
        paperGid = c.getString(c.getColumnIndexOrThrow("paper_gid")).orEmpty(),
        state = c.getString(c.getColumnIndexOrThrow("state")).orEmpty(),
        progress = c.getFloat(c.getColumnIndexOrThrow("progress")),
        downloadedBytes = c.getLong(c.getColumnIndexOrThrow("downloaded_bytes")),
        totalBytes = c.getLong(c.getColumnIndexOrThrow("total_bytes")),
        errorCode = c.getString(c.getColumnIndexOrThrow("error_code")).orEmpty(),
        errorMessage = c.getString(c.getColumnIndexOrThrow("error_message")).orEmpty(),
        attempts = c.getInt(c.getColumnIndexOrThrow("attempts")),
        createdAt = c.getLong(c.getColumnIndexOrThrow("created_at")),
        updatedAt = c.getLong(c.getColumnIndexOrThrow("updated_at")),
    )

    private data class OldQuestionRow(
        val id: Long,
        val gid: String,
        val key: RecordMigration.QuestionKey,
        val position: Int,
    )

    private fun rowIdByGid(db: SQLiteDatabase, table: String, entity: String, gid: String): Long? {
        if (gid.isBlank() || !hasTable(db, table) || !hasColumn(db, table, "gid")) return null
        db.rawQuery("SELECT id FROM $table WHERE gid = ? LIMIT 1", arrayOf(gid)).use { c ->
            if (c.moveToFirst()) return c.getLong(0)
        }
        if (!hasTable(db, "sync_gids")) return null
        db.rawQuery(
            "SELECT local_id FROM sync_gids WHERE entity = ? AND gid = ? LIMIT 1",
            arrayOf(entity, gid),
        ).use { c -> if (c.moveToFirst()) return c.getLong(0) }
        return null
    }

    private fun resolveSetId(db: SQLiteDatabase, setGid: String, title: String): Long {
        if (setGid.isNotBlank()) {
            rowIdByGid(db, "paper_sets", "set", setGid)?.let {
                db.execSQL("UPDATE paper_sets SET deleted_at = 0 WHERE id = ?", arrayOf<Any>(it))
                return it
            }
        }
        db.rawQuery("SELECT id FROM paper_sets WHERE deleted_at = 0 AND title = ? LIMIT 1", arrayOf(title)).use { c ->
            if (c.moveToFirst()) return c.getLong(0)
        }
        val values = setValues(title.ifBlank { "在线题库" }, "在线题库", setGid).apply {
            put("updated_at", System.currentTimeMillis())
        }
        val id = db.insert("paper_sets", null, values)
        if (setGid.isNotBlank()) ensureGid(db, "set", id, setGid)
        return id
    }

    /** 卷配置只接受 JSON 对象；具体键由卷型设置页按版本解释，此处不做未知键拒绝。 */
    private fun normalizePaperConfig(raw: String): String {
        if (raw.isBlank()) return "{}"
        val trimmed = raw.trim()
        return try {
            val json = org.json.JSONObject(trimmed)
            json.toString()
        } catch (e: Exception) {
            throw IllegalArgumentException("试卷 configJson 必须是合法 JSON 对象", e)
        }
    }
    private fun setValues(title: String, source: String, gid: String = ""): ContentValues = ContentValues().apply {
        put("title", title)
        put("source", source)
        put("created_at", System.currentTimeMillis())
        if (gid.isNotBlank()) put("gid", gid)
    }

    // ---------------- PaperSet（导入组 / 标题） ----------------

    /** 组 id；没有就新建一个（错题重练这类的固定组用） */
    private fun findOrCreateSet(title: String, source: String): Long {
        val db = writableDatabase
        // 本机导入只会生成顶层组：别把同名子套卷当成导入目标
        db.rawQuery(
            "SELECT id FROM paper_sets WHERE deleted_at = 0 AND title = ? AND IFNULL(parent_id, 0) = 0 LIMIT 1",
            arrayOf(title),
        ).use { c ->
            if (c.moveToFirst()) return c.getLong(0)
        }
        return db.insert("paper_sets", null, setValues(title, source))
    }

    /** 按标题查重；传 [parentId] 时只在同一层级里查（子套卷可以在不同父套卷下同名） */
    fun findPaperSetByTitle(title: String, parentId: Long? = null): PaperSet? =
        listPaperSets(withPapers = false, includeArchived = true)
            .firstOrNull { it.title == title && (parentId == null || it.parentId == parentId) }

    /**
     * 列表用：组 + 组内试卷（不含题目正文）。
     *
     * 刷新目录后按服务端的组序和组内工作表次序展示。
     * 未刷过目录的本地卷保留建卷顺序。
     * `set_id = 0` 的漏网卷子兜底归到「未分组」，不让它从列表里消失。
     *
     * @param includeArchived 归档的组要不要一起读。默认不读（首页、网页侧栏都只显示在用的），
     *   归档区与「按标题查重」这类内部查询要传 true，否则归档组会被当成不存在。
     */
    fun listPaperSets(
        withPapers: Boolean = true,
        includeArchived: Boolean = false,
        includeDisabledPapers: Boolean = false,
    ): List<PaperSet> {
        val sets = ArrayList<PaperSet>()
        readableDatabase.rawQuery(
            """SELECT s.id, s.title, s.source, s.created_at,
                      (SELECT COUNT(*) FROM papers p
                         WHERE p.set_id = s.id AND IFNULL(p.disabled, 0) = 0),
                      (SELECT COUNT(*) FROM paper_questions pq JOIN papers p ON p.id = pq.paper_id
                         JOIN questions q ON q.id = pq.question_id
                         WHERE p.set_id = s.id AND IFNULL(p.disabled, 0) = 0
                           AND IFNULL(q.disabled, 0) = 0),
                      (SELECT COUNT(*) FROM paper_questions pq JOIN papers p ON p.id = pq.paper_id
                         JOIN questions q ON q.id = pq.question_id
                         WHERE p.set_id = s.id AND IFNULL(p.disabled, 0) = 0
                           AND IFNULL(q.disabled, 0) = 0
                           AND q.type != 'subjective' AND TRIM(IFNULL(q.answer, '')) = ''),
                      IFNULL(s.archived, 0) OR s.local_archived,
                      (SELECT COUNT(*) FROM paper_questions pq JOIN papers p ON p.id = pq.paper_id
                         JOIN questions q ON q.id = pq.question_id
                         WHERE p.set_id = s.id AND IFNULL(p.disabled, 0) = 0
                           AND IFNULL(q.disabled, 0) = 1),
                      IFNULL(s.parent_id, 0), IFNULL(s.archived, 0)
               FROM paper_sets s
               WHERE s.deleted_at = 0
               ORDER BY IFNULL(s.sort_order, 0) ASC,
                        IFNULL(s.gid, '') ASC,
                        s.created_at DESC, s.id DESC""",
            null
        ).use { c ->
            while (c.moveToNext()) {
                sets.add(
                    PaperSet(
                        id = c.getLong(0),
                        title = c.getString(1) ?: "",
                        source = c.getString(2) ?: "",
                        createdAt = c.getLong(3),
                        paperCount = c.getInt(4),
                        questionCount = c.getInt(5),
                        missingAnswers = c.getInt(6),
                        archived = c.getInt(7) != 0,
                        disabledQuestions = c.getInt(8),
                        parentId = c.getLong(9),
                        serverArchived = c.getInt(10) != 0,
                    )
                )
            }
        }
        // 先建树再过滤，避免归档的子孙组变成顶层、归档卷被当成未分组。
        val visible = if (includeArchived || sets.none { it.archived }) sets else {
            val ids = HashSet<Long>()
            fun collect(set: PaperSet) {
                ids.add(set.id)
                set.children.forEach(::collect)
            }
            PaperSetTree.roots(sets).forEach(::collect)
            sets.filter { it.id in ids }
        }
        if (!withPapers) return visible

        val papers = queryPapers(PaperFilter(includeDisabled = includeDisabledPapers), grouped = true)
        val known = sets.map { it.id }.toHashSet()
        val orphans = papers.filter { it.setId !in known }
        val grouped = papers.groupBy { it.setId }
        val out = visible.map { s ->
            s.copy(papers = grouped[s.id].orEmpty())
        }.toMutableList()
        if (orphans.isNotEmpty()) {
            out.add(
                PaperSet(
                    id = 0L,
                    title = UNGROUPED_SET_TITLE,
                    source = "",
                    createdAt = orphans.maxOfOrNull { it.createdAt } ?: 0L,
                    paperCount = orphans.size,
                    questionCount = orphans.sumOf { it.questionCount },
                    missingAnswers = orphans.sumOf { it.missingAnswers },
                    papers = orphans.sortedBy { it.id }
                )
            )
        }
        return out
    }

    /** 改导入组的标题（只是换个名字，卷与记录都不动） */
    fun renamePaperSet(id: Long, title: String) {
        val name = title.trim()
        if (id <= 0 || name.isEmpty()) return
        writableDatabase.update(
            "paper_sets",
            ContentValues().apply { put("title", name) },
            "id = ?",
            arrayOf(id.toString())
        )
    }

    /** 归档 / 恢复一整组：题目、作答记录、错题都不动，只是默认列表里收起来 */
    fun setPaperSetArchived(id: Long, archived: Boolean) {
        if (id <= 0) return
        writableDatabase.update(
            "paper_sets",
            ContentValues().apply { put("local_archived", if (archived) 1 else 0) },
            "id = ?",
            arrayOf(id.toString())
        )
    }

    /** 整组隐藏，保留卷题关系和整组作答的负数 paper_id。 */
    fun deletePaperSet(id: Long) {
        if (id <= 0) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            setSubtreeIds(db, id).forEach { sid ->
                val gid = gidInTx(db, "set", sid)
                if (gid.isNotBlank()) appendChange(db, "set", sid, gid, "disable", 0)
                val paperIds = ArrayList<Long>()
                db.rawQuery("SELECT id FROM papers WHERE set_id = ? AND deleted_at = 0", arrayOf(sid.toString()))
                    .use { c -> while (c.moveToNext()) paperIds.add(c.getLong(0)) }
                paperIds.forEach { deletePaper(it, keepSetCleanup = true) }
                db.execSQL("UPDATE paper_sets SET deleted_at = ? WHERE id = ?", arrayOf<Any>(System.currentTimeMillis(), sid))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    /** 组自己 + 所有子孙组的 id（按 parent_id 一层层往下找，保证先删子再删父）。 */
    private fun setSubtreeIds(db: SQLiteDatabase, rootId: Long): List<Long> {
        val out = ArrayList<Long>()
        val seen = HashSet<Long>()
        val pending = ArrayDeque<Long>()
        pending.add(rootId)
        while (pending.isNotEmpty()) {
            val id = pending.removeFirst()
            if (!seen.add(id)) continue
            out.add(id)
            db.rawQuery("SELECT id FROM paper_sets WHERE parent_id = ?", arrayOf(id.toString())).use { c ->
                while (c.moveToNext()) pending.add(c.getLong(0))
            }
        }
        // 子在前、父在后：先删叶子组，父组最后删
        return out.asReversed()
    }

    fun listPapers(includeDisabled: Boolean = false): List<Paper> =
        queryPapers(PaperFilter(includeDisabled = includeDisabled))

    /**
     * 按来源卷种 / 年份 / 地区 / 卷型 / 题模块组合筛选。
     *
     * 条件之间是 AND；空条件表示不限制。默认排除停用卷，显式 [PaperFilter.includeDisabled] 才包含。
     */
    fun queryPapers(filter: PaperFilter = PaperFilter()): List<Paper> = queryPapers(filter, grouped = false)

    private fun queryPapers(filter: PaperFilter, grouped: Boolean): List<Paper> {
        val order = if (grouped) "p.sort_order IS NULL, p.sort_order, p.id" else "p.created_at DESC, p.id"
        val clauses = ArrayList<String>()
        val args = ArrayList<String>()
        clauses.add("IFNULL(p.download_state, '') <> '${Paper.DOWNLOAD_UNAVAILABLE}'")
        clauses.add("p.deleted_at = 0")
        if (!filter.includeDisabled) clauses.add("IFNULL(p.disabled, 0) = 0")
        filter.sourceKind?.let {
            clauses.add("LOWER(IFNULL(p.source_kind, 'other')) = ?")
            args.add(it.code)
        }
        filter.examYear.trim().takeIf { it.isNotEmpty() }?.let {
            clauses.add("IFNULL(p.exam_year, '') = ?")
            args.add(it)
        }
        filter.examRegion.trim().takeIf { it.isNotEmpty() }?.let {
            clauses.add("IFNULL(p.exam_region, '') = ?")
            args.add(it)
        }
        filter.profile?.let {
            clauses.add("UPPER(IFNULL(p.profile, 'GENERAL')) = ?")
            args.add(it.code)
        }
        filter.subject.trim().takeIf { it.isNotEmpty() }?.let {
            clauses.add(
                """EXISTS (SELECT 1 FROM paper_questions pqf
                           JOIN questions qf ON qf.id = pqf.question_id
                           WHERE pqf.paper_id = p.id AND IFNULL(qf.disabled, 0) = 0
                             AND qf.subject = ?)"""
            )
            args.add(it)
        }
        val where = if (clauses.isEmpty()) "" else " WHERE ${clauses.joinToString(" AND ")}"
        val out = ArrayList<Paper>()
        readableDatabase.rawQuery(
            """SELECT p.id, p.name, p.description, p.created_at, p.duration_min, p.mode,
                      IFNULL(p.profile, 'GENERAL'), IFNULL(p.config_json, '{}'),
                      (SELECT COUNT(*) FROM paper_questions pq
                         JOIN questions q ON q.id = pq.question_id
                         WHERE pq.paper_id = p.id AND IFNULL(q.disabled, 0) = 0),
                      (SELECT COUNT(*) FROM paper_questions pq2
                         JOIN questions q2 ON q2.id = pq2.question_id
                         WHERE pq2.paper_id = p.id AND IFNULL(q2.disabled, 0) = 0
                           AND TRIM(IFNULL(q2.answer, '')) = ''),
                      IFNULL(p.set_id, 0), IFNULL(p.disabled, 0),
                      IFNULL(p.source_kind, 'other'), IFNULL(p.exam_year, ''),
                      IFNULL(p.exam_region, ''), IFNULL(p.content_rev, 0),
                      IFNULL(p.gid, ''), IFNULL(p.rev, 0), IFNULL(p.updated_at, 0),
                      IFNULL(p.content_hash, ''), IFNULL(p.downloaded_at, 0),
                      IFNULL(p.download_state, 'not_downloaded'), IFNULL(p.download_size_bytes, 0),
                      IFNULL(p.download_error, ''), IFNULL(p.remote_content_rev, 0),
                      IFNULL(p.remote_rev, 0), IFNULL(p.remote_updated_at, 0),
                      IFNULL(p.remote_content_hash, ''),
                      (SELECT COUNT(*) FROM paper_questions pq3
                         JOIN questions q3 ON q3.id = pq3.question_id
                         WHERE pq3.paper_id = p.id AND IFNULL(q3.disabled, 0) = 0
                           AND q3.type = 'subjective')
               FROM papers p$where
               ORDER BY $order""", args.toTypedArray()
        ).use { c ->
            while (c.moveToNext()) {
                out.add(
                    readPaperBase(c).copy(
                        profile = PaperProfile.parse(c.getString(6)),
                        configJson = c.getString(7) ?: "{}",
                        questionCount = c.getInt(8),
                        missingAnswers = c.getInt(9),
                        setId = c.getLong(10),
                        disabled = c.getInt(11) != 0,
                        sourceKind = PaperKind.parse(c.getString(12)),
                        examYear = c.getString(13).orEmpty(),
                        examRegion = c.getString(14).orEmpty(),
                        contentRev = c.getInt(15),
                        gid = c.getString(16).orEmpty(),
                        rev = c.getInt(17),
                        updatedAt = c.getLong(18),
                        contentHash = c.getString(19).orEmpty(),
                        downloadedAt = c.getLong(20),
                        downloadState = c.getString(21).orEmpty().ifBlank { Paper.DOWNLOAD_NOT_DOWNLOADED },
                        downloadSizeBytes = c.getLong(22),
                        downloadError = c.getString(23).orEmpty(),
                        remoteContentRev = c.getInt(24),
                        remoteRev = c.getInt(25),
                        remoteUpdatedAt = c.getLong(26),
                        remoteContentHash = c.getString(27).orEmpty(),
                        subjectiveCount = c.getInt(28),
                    ).withUpdateFlag()
                )
            }
        }
        return out
    }

    /** 按 id 直查单卷：不再为一份卷读全表 + 跑关联子查询，计数只按这份卷统计 */
    fun getPaper(id: Long, includeDisabled: Boolean = false): Paper? {
        val base = readableDatabase.rawQuery(
            """SELECT id, name, description, created_at, duration_min, mode, IFNULL(set_id, 0),
                      IFNULL(disabled, 0), IFNULL(profile, 'GENERAL'), IFNULL(config_json, '{}'),
                      IFNULL(source_kind, 'other'), IFNULL(exam_year, ''),
                      IFNULL(exam_region, ''), IFNULL(content_rev, 0),
                      IFNULL(gid, ''), IFNULL(rev, 0), IFNULL(updated_at, 0),
                      IFNULL(content_hash, ''), IFNULL(downloaded_at, 0),
                      IFNULL(download_state, 'not_downloaded'), IFNULL(download_size_bytes, 0),
                      IFNULL(download_error, ''), IFNULL(remote_content_rev, 0),
                      IFNULL(remote_rev, 0), IFNULL(remote_updated_at, 0),
                      IFNULL(remote_content_hash, '')
               FROM papers WHERE id = ? LIMIT 1""",
            arrayOf(id.toString())
        ).use { c ->
            if (!c.moveToFirst()) return null
            readPaperBase(c).copy(
                questionCount = countPaperQuestions(id),
                missingAnswers = countPaperMissingAnswers(id),
                setId = c.getLong(6),
                disabled = c.getInt(7) != 0,
                profile = PaperProfile.parse(c.getString(8)),
                configJson = c.getString(9) ?: "{}",
                sourceKind = PaperKind.parse(c.getString(10)),
                examYear = c.getString(11).orEmpty(),
                examRegion = c.getString(12).orEmpty(),
                contentRev = c.getInt(13),
                gid = c.getString(14).orEmpty(),
                rev = c.getInt(15),
                updatedAt = c.getLong(16),
                contentHash = c.getString(17).orEmpty(),
                downloadedAt = c.getLong(18),
                downloadState = c.getString(19).orEmpty().ifBlank { Paper.DOWNLOAD_NOT_DOWNLOADED },
                downloadSizeBytes = c.getLong(20),
                downloadError = c.getString(21).orEmpty(),
                remoteContentRev = c.getInt(22),
                remoteRev = c.getInt(23),
                remoteUpdatedAt = c.getLong(24),
                remoteContentHash = c.getString(25).orEmpty()
            ).withUpdateFlag()
        }
        val qs = ArrayList<Question>()
        readableDatabase.rawQuery(
            """SELECT q.* FROM paper_questions pq
               JOIN questions q ON q.id = pq.question_id
               WHERE pq.paper_id = ?${if (includeDisabled) "" else " AND IFNULL(q.disabled, 0) = 0"}
               ORDER BY pq.position""",
            arrayOf(id.toString())
        ).use { c -> while (c.moveToNext()) qs.add(readQuestion(c)) }
        return base.copy(questions = qs)
    }

    /**
     * 读「一张卷」——正数是真实试卷，负数是导入组（「整组作答」）。见 [PaperRef]。
     *
     * 答题页 / 分屏页 / 报告 / 补答案 / 记录续做都走这一个入口，就不用在每处各自判断。
     */
    fun getPaperOrGroup(id: Long, includeDisabled: Boolean = false): Paper? =
        if (PaperRef.isGroup(id)) getGroupPaper(PaperRef.setIdOf(id), includeDisabled) else getPaper(id, includeDisabled)

    /**
     * 一个导入组合成一张卷：题目按组内各卷的建卷顺序首尾相接，用时按各卷时长累加。
     *
     * 组里各份卷本来就是同一套卷拆开的工作表，整组合起来才是「整卷」，
     * 所以最顶层级也能直接按试卷形式作答，不用先进某一份卷。
     *
     * 同一道题可能同时挂在组内多份卷上（错题重练复用原卷题目行），**按题目 id 去重**：
     * 作答、题号、每题用时都按题目 id 存，重复出现会把题号搅乱。
     */
    fun getGroupPaper(setId: Long, includeDisabled: Boolean = false): Paper? {
        if (setId <= 0L) return null
        val head = readableDatabase.rawQuery(
            "SELECT title, created_at FROM paper_sets WHERE id = ? LIMIT 1",
            arrayOf(setId.toString())
        ).use { c ->
            if (!c.moveToFirst()) return null
            c.getString(0).orEmpty() to c.getLong(1)
        }

        var paperCount = 0
        var duration = 0
        val profiles = HashSet<PaperProfile>()
        val configs = HashSet<String>()
        readableDatabase.rawQuery(
            """SELECT duration_min, IFNULL(profile, 'GENERAL'), IFNULL(config_json, '{}')
               FROM papers WHERE set_id = ? AND IFNULL(disabled, 0) = 0 ORDER BY id""",
            arrayOf(setId.toString())
        ).use { c ->
            while (c.moveToNext()) {
                paperCount++
                val d = c.getInt(0)
                if (d > 0) duration += d
                profiles.add(PaperProfile.parse(c.getString(1)))
                configs.add(c.getString(2) ?: "{}")
            }
        }
        if (paperCount == 0) return null

        val qs = ArrayList<Question>()
        val seen = HashSet<Long>()
        readableDatabase.rawQuery(
            """SELECT q.* FROM paper_questions pq
               JOIN papers p ON p.id = pq.paper_id
               JOIN questions q ON q.id = pq.question_id
               WHERE p.set_id = ? AND IFNULL(p.disabled, 0) = 0
                 ${if (includeDisabled) "" else "AND IFNULL(q.disabled, 0) = 0"}
               ORDER BY p.id, pq.position""",
            arrayOf(setId.toString())
        ).use { c ->
            while (c.moveToNext()) {
                val q = readQuestion(c)
                if (seen.add(q.id)) qs.add(q)
            }
        }

        return Paper(
            id = PaperRef.groupPaperId(setId),
            name = head.first.ifBlank { "整组练习" },
            description = "整组作答 · ${paperCount} 份卷",
            createdAt = head.second,
            durationMin = duration,
            mode = "",
            setId = setId,
            questionCount = qs.size,
            missingAnswers = qs.count { q -> q.answer.isBlank() },
            profile = profiles.singleOrNull() ?: PaperProfile.GENERAL,
            configJson = configs.singleOrNull() ?: "{}",
            questions = qs
        )
    }

    /** papers 基础列（0 id / 1 name / 2 description / 3 created_at / 4 duration_min / 5 mode）的行映射 */
    private fun readPaperBase(c: Cursor): Paper = Paper(
        id = c.getLong(0), name = c.getString(1) ?: "",
        description = c.getString(2) ?: "",
        createdAt = c.getLong(3), durationMin = c.getInt(4), mode = c.getString(5) ?: ""
    )

    /** 在线目录版本比本地安装包新时挂上「待更新」，旧本地包仍可继续使用。 */
    private fun Paper.withUpdateFlag(): Paper {
        if (!isLocallyUsable) return copy(updateAvailable = false)
        val remote = ContentVersion(remoteContentRev, remoteRev, remoteUpdatedAt, remoteContentHash)
        val local = ContentVersion(contentRev, rev, updatedAt, contentHash)
        return copy(updateAvailable = hasContentUpdate(remote, local))
    }

    private fun countPaperQuestions(paperId: Long): Int =
        readableDatabase.rawQuery(
            """SELECT COUNT(*) FROM paper_questions pq
               JOIN questions q ON q.id = pq.question_id
               WHERE pq.paper_id = ? AND IFNULL(q.disabled, 0) = 0""",
            arrayOf(paperId.toString())
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }

    private fun countPaperMissingAnswers(paperId: Long): Int =
        readableDatabase.rawQuery(
            """SELECT COUNT(*) FROM paper_questions pq
               JOIN questions q ON q.id = pq.question_id
               WHERE pq.paper_id = ? AND IFNULL(q.disabled, 0) = 0
                 AND q.type != 'subjective' AND TRIM(IFNULL(q.answer, '')) = ''""",
            arrayOf(paperId.toString())
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }

    /** 同名试卷（导入重名时用来提示覆盖） */
    fun findPaperByName(name: String): Paper? =
        listPapers().firstOrNull { it.name == name }

    /** 仅从目录移除，历史记录仍可按原 id 读取卷、题和批注。 */
    fun deletePaper(id: Long) = deletePaper(id, keepSetCleanup = false)

    /**
     * @param keepSetCleanup 为真时不动组（整组删除流程在最后统一删组行），
     *   为假时删完这份卷如果组里一卷不剩就把空组一起清掉，列表上不留空标题
     */
    private fun deletePaper(id: Long, keepSetCleanup: Boolean) {
        val db = writableDatabase
        val setId = db.rawQuery("SELECT IFNULL(set_id,0) FROM papers WHERE id = ?", arrayOf(id.toString()))
            .use { c -> if (c.moveToFirst()) c.getLong(0) else 0L }
        val args = arrayOf<Any>(id, id)
        val orphanQuestions = """
            SELECT question_id FROM paper_questions
            WHERE paper_id = ? AND question_id NOT IN
                  (SELECT pq.question_id FROM paper_questions pq JOIN papers p ON p.id = pq.paper_id
                   WHERE pq.paper_id <> ? AND p.deleted_at = 0)
        """.trimIndent()
        db.beginTransaction()
        try {
            val paperGid = gidInTx(db, "paper", id)
            if (paperGid.isNotBlank()) appendChange(db, "paper", id, paperGid, "disable", 0)
            db.rawQuery(orphanQuestions, arrayOf(id.toString(), id.toString())).use { c ->
                while (c.moveToNext()) {
                    val qid = c.getLong(0)
                    val gid = gidInTx(db, "question", qid)
                    if (gid.isNotBlank()) appendChange(db, "question", qid, gid, "disable", 0)
                }
            }
            val now = System.currentTimeMillis()
            db.execSQL("UPDATE questions SET disabled = 1 WHERE id IN ($orphanQuestions)", args)
            db.execSQL("UPDATE papers SET disabled = 1, deleted_at = ? WHERE id = ?", arrayOf<Any>(now, id))
            if (!keepSetCleanup && setId > 0) {
                db.execSQL("""UPDATE paper_sets SET deleted_at = ? WHERE id = ?
                    AND NOT EXISTS (SELECT 1 FROM papers WHERE set_id = ? AND deleted_at = 0)
                    AND NOT EXISTS (SELECT 1 FROM paper_sets WHERE parent_id = ? AND deleted_at = 0)""",
                    arrayOf<Any>(now, setId, setId, setId))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 批量补充标准答案和/或解析。
     *
     * 用于「试卷先导入、答案后补」：
     * - 答案非空时写入答案；解析非空时写入解析——两个开关相互独立，
     *   避免「题号 + 答案」表冲掉已有解析，也支持「题号 + 解析」的解析文件只更新解析；
     * - 两个都为空的条目跳过。
     */
    fun updateAnswers(updates: List<AnswerUpdate>): Int {
        if (updates.isEmpty()) return 0
        val db = writableDatabase
        db.beginTransaction()
        try {
            var n = 0
            for (u in updates) {
                val cv = ContentValues()
                if (u.answer.isNotBlank()) cv.put("answer", u.answer)
                if (u.analysis.isNotBlank()) cv.put("analysis", u.analysis)
                if (cv.size() == 0) continue
                n += db.update("questions", cv, "id = ?", arrayOf(u.questionId.toString()))
            }
            db.setTransactionSuccessful()
            return n
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 手动补录答案（逐题填写，不经过答案文件）。
     *
     * 与 [updateAnswers] 的差别：**允许写入空串**——用户在补录页把某题答案清空时，
     * 这道题要退回「待补答案」，而不是留着上一次的答案继续判分。
     */
    fun setAnswersManually(updates: List<AnswerUpdate>): Int {
        if (updates.isEmpty()) return 0
        val db = writableDatabase
        db.beginTransaction()
        try {
            var n = 0
            for (u in updates) {
                val cv = ContentValues().apply { put("answer", u.answer) }
                if (u.analysis.isNotBlank()) cv.put("analysis", u.analysis)
                n += db.update("questions", cv, "id = ?", arrayOf(u.questionId.toString()))
            }
            db.setTransactionSuccessful()
            return n
        } finally {
            db.endTransaction()
        }
    }

    /** 某份试卷里还缺标准答案的题数 */
    fun countMissingAnswers(paperId: Long): Int {
        readableDatabase.rawQuery(
            """SELECT COUNT(*) FROM paper_questions pq
               JOIN questions q ON q.id = pq.question_id
               WHERE pq.paper_id = ? AND q.type != 'subjective' AND TRIM(IFNULL(q.answer, '')) = ''""",
            arrayOf(paperId.toString())
        ).use { c -> return if (c.moveToFirst()) c.getInt(0) else 0 }
    }

    /**
     * 用当前的标准答案重判一条练习记录。
     *
     * 补完答案后调用：保留用户原来的作答，只重算得分与对错，
     * 所以「先做完、后补答案」的卷子能直接出对比结果，不需要重做一遍。
     */
    fun rejudgeRecord(recordId: Long): ExamRecord? {
        val record = getRecord(recordId, useSnapshot = false) ?: return null
        val policy = getPolicy()
        val results = record.results.map { old ->
            if (old.question.type == QuestionType.SUBJECTIVE) {
                // 补客观题答案不重判历史主观题；整体分仅按明确人工确认更新。
                old
            } else {
                Judge.judge(old.question, old.userAnswer, policy, old.answerState)
            }
        }
        val summary = Judge.summarize(results)

        val db = writableDatabase
        db.beginTransaction()
        try {
            results.forEachIndexed { index, r ->
                val old = record.results.getOrNull(index)
                db.update(
                    "record_answers",
                    ContentValues().apply {
                        put("earned", r.effectiveEarned)
                        put("correct", if (r.correct) 1 else 0)
                        put("review_status", r.reviewStatus)
                        if (r.selfEarned == null) putNull("self_earned") else put("self_earned", r.selfEarned)
                    },
                    "record_id = ? AND question_id = ?",
                    arrayOf(recordId.toString(), r.question.id.toString())
                )
                // 评分确认/改判/撤回都递增作答修订，复习事件用它去重与排序。
                db.execSQL(
                    "UPDATE record_answers SET answer_rev = IFNULL(answer_rev, 1) + 1 " +
                        "WHERE record_id = ? AND question_id = ?",
                    arrayOf(recordId, r.question.id)
                )
                val outcome = com.lytree.qbank.engine.ReviewScheduler.outcomeOf(
                    r.correct, r.partial, r.pending, r.pendingReview, r.userAnswer,
                )
                val oldOutcome = old?.let {
                    com.lytree.qbank.engine.ReviewScheduler.outcomeOf(
                        it.correct, it.partial, it.pending, it.pendingReview, it.userAnswer,
                    )
                }
                // 重判结果没变就不产生新修订，避免每次打开报告都堆积事件。
                if (outcome != null && outcome != oldOutcome) {
                    insertReviewEvent(
                        db, recordId, r.question.id, "result", outcome,
                        actionId = "", action = "result", occurredAt = System.currentTimeMillis(),
                        payload = org.json.JSONObject(),
                    )
                }
            }
            db.update(
                "records",
                ContentValues().apply {
                    put("answered_count", summary.answered)
                    put("correct_count", summary.correct)
                    put("partial_count", summary.partial)
                    put("score", summary.score)
                    put("full_score", summary.fullScore)
                },
                "id = ?",
                arrayOf(recordId.toString())
            )
            // 重判会改分：记录与逐题结果都要重新上行（服务端按 rev 接受评分修订）
            val recordGid = ensureGid(db, "record", recordId, "")
            appendChange(db, "record", recordId, recordGid, "upsert", 0)
            results.forEach { r ->
                val qGid = ensureGid(db, "question", r.question.id, r.question.gid)
                appendChange(db, "record_answer", recordId, qGid, "upsert", 0, refId = r.question.id)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return getRecord(recordId)
    }

    /** 保存 AI 建议原文；绝不修改 earned/self_earned/review_status。 */
    fun saveAiSuggestion(recordId: Long, questionId: Long, suggestionJson: String, updatedAt: Long, expectedRev: Int? = null): Boolean {
        require(suggestionJson.isNotBlank()) { "AI 建议不能为空" }
        if (expectedRev != null) {
            val record = getRecord(recordId) ?: return false
            val target = record.results.firstOrNull { it.question.id == questionId } ?: return false
            if (!record.isDone || !com.lytree.qbank.engine.GradingWorkspace.needsReview(target)) return false
        }
        val values = ContentValues().apply {
            put("ai_suggestion_json", suggestionJson)
            put("ai_updated_at", updatedAt)
            put("updated_at", System.currentTimeMillis())
            if (expectedRev != null) put("answer_rev", expectedRev + 1)
        }
        val updated = writableDatabase.update(
            "record_answers", values,
            if (expectedRev == null) "record_id = ? AND question_id = ?" else
                "record_id = ? AND question_id = ? AND IFNULL(answer_rev,1) = CAST(? AS INTEGER) AND (pending_review = 1 OR pending = 1) AND IFNULL(review_status,'') != 'confirmed'",
            if (expectedRev == null) arrayOf(recordId.toString(), questionId.toString()) else
                arrayOf(recordId.toString(), questionId.toString(), expectedRev.toString())
        ) == 1
        if (updated) appendChange("record_answer", recordId, "upsert", refId = questionId)
        return updated
    }

    /**
     * 人工确认一道主观题得分。null 表示撤回确认并回到待评；0.0 是合法分数。
     * 分数必须有限且位于 0..题目满分。记录汇总与逐题状态在同一事务内更新。
     */
    fun confirmSubjectiveScore(
        recordId: Long,
        questionId: Long,
        score: Double?,
        rubricScores: Map<String, Double>? = null,
        expectedRev: Int? = null
    ): ExamRecord? {
        val record = getRecord(recordId, useSnapshot = true) ?: return null
        if (!record.isDone) return null
        val target = record.results.firstOrNull { it.question.id == questionId }
            ?: throw IllegalArgumentException("记录中没有题目 $questionId")
        if (expectedRev != null && target.answerRev != expectedRev) return null
        require(target.question.type == QuestionType.SUBJECTIVE) { "只有主观题可以人工评分" }
        require(target.userAnswer.isNotBlank()) { "未作答主观题不需要评分确认" }
        require(target.full.isFinite() && target.full > 0) { "主观题满分无效" }
        if (score != null) {
            require(score.isFinite() && score >= 0.0 && score <= target.full + 1e-9) {
                "得分必须在 0 到 ${target.full} 之间"
            }
        }

        val grading = GradingSpec.fromJson(target.question.gradingJson)
        // 量表模式以各维度合计为最终分；外层 score 可省略，避免两个分数来源冲突。
        var finalScore = if (rubricScores != null) null else score
        if (rubricScores != null) {
            val dimensions = grading?.rubric.orEmpty()
            require(dimensions.isNotEmpty()) { "该题没有评分量表" }
            require(rubricScores.keys == dimensions.map { it.id }.toSet()) { "量表维度未全部完成" }
            var total = 0.0
            dimensions.forEach { dimension ->
                val value = rubricScores[dimension.id]
                require(value != null && value.isFinite() && value >= 0.0 && value <= dimension.maxScore + 1e-9) {
                    "评分维度 ${dimension.id} 的分数无效"
                }
                total += value
            }
            val maxTotal = dimensions.sumOf { it.maxScore }
            require(kotlin.math.abs(maxTotal - target.full) <= 1e-6) {
                "量表各维度满分之和必须等于本题满分 ${target.full}"
            }
            require(total in 0.0..target.full + 1e-6) { "量表合计必须在 0 到 ${target.full} 之间" }
            finalScore = total
        }

        val now = System.currentTimeMillis()
        val db = writableDatabase
        db.beginTransaction()
        try {
            val values = ContentValues().apply {
                if (finalScore == null) {
                    put("review_status", ReviewStatus.PENDING_REVIEW.code)
                    putNull("self_earned")
                    put("partial", 0)
                    put("earned", 0.0)
                    put("correct", 0)
                } else {
                    put("review_status", ReviewStatus.CONFIRMED.code)
                    put("self_earned", finalScore)
                    if (rubricScores != null) {
                        put("rubric_scores_json", org.json.JSONObject(rubricScores).toString())
                    }
                    // Preserve historical rubric breakdown; whole-score confirmation does not sum it.
                    put("earned", finalScore)
                    put("correct", if (finalScore >= target.full - 1e-9) 1 else 0)
                    put("partial", if (finalScore > 0.0 && finalScore < target.full - 1e-9) 1 else 0)
                }
                put("pending_review", if (finalScore == null) 1 else 0)
                put("pending", 0)
                put("grading_source", "local_confirmed")
                put("graded_at", if (finalScore == null) 0 else now)
                put("updated_at", now)
            }
            val changed = db.update(
                "record_answers", values,
                if (expectedRev == null) "record_id = ? AND question_id = ?" else
                    "record_id = ? AND question_id = ? AND IFNULL(answer_rev,1) = CAST(? AS INTEGER)",
                if (expectedRev == null) arrayOf(recordId.toString(), questionId.toString()) else
                    arrayOf(recordId.toString(), questionId.toString(), expectedRev.toString())
            )
            if (changed != 1) return null
            db.execSQL(
                "UPDATE record_answers SET answer_rev = IFNULL(answer_rev, 1) + 1 " +
                    "WHERE record_id = ? AND question_id = ?",
                arrayOf(recordId, questionId)
            )
            if (finalScore != null) {
                val outcome = when {
                    finalScore >= target.full - 1e-9 -> "correct"
                    finalScore > 0.0 -> "partial"
                    else -> "wrong"
                }
                insertReviewEvent(
                    db, recordId, questionId, "result", outcome,
                    actionId = "", action = "result", occurredAt = now,
                    payload = org.json.JSONObject(),
                )
            }

            val updated = getRecord(recordId) ?: return null
            val summary = Judge.summarize(updated.results)
            db.update(
                "records",
                ContentValues().apply {
                    put("answered_count", summary.answered)
                    put("correct_count", summary.correct)
                    put("partial_count", summary.partial)
                    put("score", summary.score)
                    put("full_score", summary.fullScore)
                },
                "id = ?", arrayOf(recordId.toString())
            )
            val qGid = ensureGid(db, "question", questionId, target.question.gid)
            appendChange(db, "record_answer", recordId, qGid, "upsert", 0, refId = questionId)
            val recordGid = ensureGid(db, "record", recordId, "")
            appendChange(db, "record", recordId, recordGid, "upsert", 0)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return getRecord(recordId)
    }

    // ---------------- Lesson scripts / personal state / inks ----------------

    fun getLessonScript(questionId: Long): com.lytree.qbank.data.model.LessonScript? {
        if (questionId <= 0) return null
        return readableDatabase.rawQuery(
            "SELECT script_json FROM lesson_scripts WHERE deleted_at = 0 AND question_id = ?",
            arrayOf(questionId.toString())
        ).use { c ->
            if (!c.moveToFirst()) return null
            runCatching {
                com.lytree.qbank.data.model.LessonScript.parse(c.getString(0))
            }.getOrNull()
        }
    }

    fun upsertLessonScript(script: com.lytree.qbank.data.model.LessonScript) {
        require(script.questionId > 0) { "questionId must be positive" }
        val now = System.currentTimeMillis()
        writableDatabase.insertWithOnConflict(
            "lesson_scripts", null,
            ContentValues().apply {
                put("question_id", script.questionId)
                put("content_version", script.contentVersion)
                put("script_json", script.toJsonString())
                put("schema_version", 1)
                put("updated_at", if (script.updatedAt > 0) script.updatedAt else now)
            },
            android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE
        )
    }

    fun deleteLessonScript(questionId: Long) {
        writableDatabase.softDelete("lesson_scripts", "question_id = ?", arrayOf(questionId.toString()))
    }

    fun getLessonState(
        sessionKey: String,
        questionId: Long
    ): com.lytree.qbank.data.model.LessonState? {
        require(com.lytree.qbank.data.model.LessonSessions.isValid(sessionKey, questionId))
        if (sessionKey.startsWith("record:") && !recordExists(readableDatabase, sessionKey.removePrefix("record:").toLong())) return null
        return readableDatabase.rawQuery(
            """SELECT current_step_id, viewed_step_ids_json, bookmarks_json, script_mode, updated_at
               FROM lesson_states WHERE deleted_at = 0 AND session_key = ? AND question_id = ?""",
            arrayOf(sessionKey, questionId.toString())
        ).use { c ->
            if (!c.moveToFirst()) return null
            val viewed = runCatching { org.json.JSONArray(c.getString(1)) }.getOrNull()
            val viewedIds = buildSet {
                if (viewed != null) for (i in 0 until viewed.length()) add(viewed.optString(i))
            }
            val bookmarksJson = runCatching { org.json.JSONArray(c.getString(2)) }.getOrNull()
            val bookmarks = buildList {
                if (bookmarksJson != null) {
                    for (i in 0 until bookmarksJson.length()) {
                        bookmarksJson.optJSONObject(i)?.let {
                            add(com.lytree.qbank.data.model.LessonBookmark.fromJson(it))
                        }
                    }
                }
            }
            com.lytree.qbank.data.model.LessonState(
                sessionKey = sessionKey,
                questionId = questionId,
                currentStepId = c.getString(0).orEmpty(),
                viewedStepIds = viewedIds,
                bookmarks = bookmarks,
                scriptMode = c.getString(3) ?: "visible",
                updatedAt = c.getLong(4)
            )
        }
    }

    fun saveLessonState(state: com.lytree.qbank.data.model.LessonState) {
        require(com.lytree.qbank.data.model.LessonSessions.isValid(state.sessionKey, state.questionId))
        val db = writableDatabase
        if (state.sessionKey.startsWith("record:")) {
            val recordId = state.sessionKey.removePrefix("record:").toLong()
            // 删除记录与播放器 onPause 的异步落库可能竞争；失效会话直接忽略，不能让退出中的页面崩溃。
            if (!recordExists(db, recordId)) return
        }
        val now = System.currentTimeMillis()
        db.insertWithOnConflict(
            "lesson_states", null,
            ContentValues().apply {
                put("session_key", state.sessionKey)
                put("question_id", state.questionId)
                put("current_step_id", state.currentStepId)
                put("viewed_step_ids_json", state.viewedJson().toString())
                put("bookmarks_json", state.bookmarksJson().toString())
                put("script_mode", state.scriptMode)
                put("updated_at", if (state.updatedAt > 0) state.updatedAt else now)
            },
            android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE
        )
    }

    fun getLessonInk(
        sessionKey: String,
        questionId: Long,
        stepId: String,
        anchorType: String
    ): com.lytree.qbank.data.model.LessonInk? {
        require(com.lytree.qbank.data.model.LessonSessions.isValid(sessionKey, questionId))
        if (sessionKey.startsWith("record:") && !recordExists(readableDatabase, sessionKey.removePrefix("record:").toLong())) return null
        require(anchorType in com.lytree.qbank.data.model.LessonSessions.ANCHORS)
        return readableDatabase.rawQuery(
            """SELECT content_version, strokes_json, updated_at FROM lesson_inks
               WHERE deleted_at = 0 AND session_key=? AND question_id=? AND step_id=? AND anchor_type=?""",
            arrayOf(sessionKey, questionId.toString(), stepId, anchorType)
        ).use { c ->
            if (!c.moveToFirst()) return null
            com.lytree.qbank.data.model.LessonInk(
                sessionKey, questionId, stepId, anchorType,
                c.getString(0).orEmpty(), c.getString(1) ?: "[]", c.getLong(2)
            )
        }
    }

    fun saveLessonInk(ink: com.lytree.qbank.data.model.LessonInk) {
        require(com.lytree.qbank.data.model.LessonSessions.isValid(ink.sessionKey, ink.questionId))
        require(ink.anchorType in com.lytree.qbank.data.model.LessonSessions.ANCHORS)
        require(ink.stepId.isNotBlank()) { "stepId must not be blank" }
        org.json.JSONArray(ink.strokesJson) // 拒绝非法笔迹 JSON 覆盖旧数据
        if (ink.sessionKey.startsWith("record:")) {
            val recordId = ink.sessionKey.removePrefix("record:").toLong()
            if (!recordExists(writableDatabase, recordId)) return
        }
        writableDatabase.insertWithOnConflict(
            "lesson_inks", null,
            ContentValues().apply {
                put("session_key", ink.sessionKey)
                put("question_id", ink.questionId)
                put("step_id", ink.stepId)
                put("anchor_type", ink.anchorType)
                put("content_version", ink.contentVersion)
                put("strokes_json", ink.strokesJson)
                put("updated_at", if (ink.updatedAt > 0) ink.updatedAt else System.currentTimeMillis())
            },
            android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE
        )
    }

    fun listLessonInksForSession(sessionKey: String): List<com.lytree.qbank.data.model.LessonInk> {
        require(com.lytree.qbank.data.model.LessonSessions.isValid(sessionKey))
        return readableDatabase.rawQuery(
            """SELECT question_id, step_id, anchor_type, content_version, strokes_json, updated_at
               FROM lesson_inks WHERE deleted_at = 0 AND session_key=? ORDER BY question_id, step_id, anchor_type""",
            arrayOf(sessionKey)
        ).use { c ->
            buildList {
                while (c.moveToNext()) {
                    add(com.lytree.qbank.data.model.LessonInk(
                        sessionKey, c.getLong(0), c.getString(1), c.getString(2),
                        c.getString(3).orEmpty(), c.getString(4) ?: "[]", c.getLong(5)
                    ))
                }
            }
        }
    }

    /** 删除练习记录时清理其个人讲解状态/笔迹；共享脚本保留。 */
    fun deleteLessonSessionsForRecords(recordIds: Collection<Long>) {
        if (recordIds.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            recordIds.forEach { id ->
                val key = com.lytree.qbank.data.model.LessonSessions.record(id)
                db.softDelete("lesson_states", "session_key=?", arrayOf(key))
                db.softDelete("lesson_inks", "session_key=?", arrayOf(key))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    // ---------------- Record ----------------

    /** 直接落一条已交卷的记录（导入 / 测试用；答题页走草稿 → [finalizeRecord]） */
    fun insertRecord(record: ExamRecord, results: List<com.lytree.qbank.data.model.AnswerResult>): Long =
        finalizeRecord(0L, record, results)

    /**
     * 取本卷当前未交卷的草稿记录，没有就新建一条。
     *
     * **进卷即建记录**：以前正式记录是交卷时才生成的，中途退出等于没练过，记录页也查不到；
     * 现在一进来就落一条 `status = 'ongoing'` 的记录，作答数 / 已用时随答题回写，
     * 交卷时再由 [finalizeRecord] 转成 `done`——所以「未完成」也能在记录列表里看到并点回来接着做。
     *
     * 标注也挂在它上面：`source` 存在 `mode` 列，用来区分答题页 / 分屏页各自的草稿，
     * 两个页面不会互相覆盖对方的笔迹。
     *
     * [scope] 是答题范围（见 [com.lytree.qbank.data.model.ExamScope]）：空串 = 整卷。
     * 同一份卷的「整卷」和「资料分析模块」各挂各的未完成记录，互不抢占。
     * [total] 是本范围的题量，<= 0 时按整卷题数兜底。
     */
    fun ensureDraftRecord(
        paperId: Long,
        source: String,
        startedAt: Long,
        name: String = "",
        scope: String = "",
        total: Int = 0,
        clientSessionId: String = "",
        sessionMode: String = "",
        sourceType: String = "",
        preset: String = "",
        settingsJson: String = "{}",
        selectionJson: String = "{}",
        paperKindSnapshot: String = "",
        profileSnapshot: String = "",
        items: List<SessionItemSpec> = emptyList(),
        originalQuestions: List<Question> = emptyList(),
        privateEvidenceOwner: PrivateQuestionEvidence.Owner? = null,
    ): Long {
        val db = writableDatabase
        require((runCatching { JSONObject(selectionJson).optInt("privateSnapshotVersion")==PrivateQuestionEvidence.VERSION }.getOrDefault(false)) == (privateEvidenceOwner != null))
        if(privateEvidenceOwner!=null) require(items.isNotEmpty()&&originalQuestions.size==items.size)
        // 「查有没有 + 没有就插」放进同一个事务：答题页与分屏页先后进入同一份卷时，
        // 不会各建一条未完成记录
        db.beginTransaction()
        try {
            // 只按客户端会话 id 复用。按 paper+scope 复用会让「同卷先考后练」「两次错题重练」
            // （动态题集 paperId=0、scope 为空）串成同一场，答案、模板与成绩互相污染。
            // 新开一场必须显式传入已有 sessionId（记录列表续做 / 进程重建），否则新建。
            val existing = if (clientSessionId.isNotBlank()) {
                db.rawQuery(
                    """SELECT id FROM active_records
                       WHERE client_session_id = ? AND submitted_at = 0 AND status = ?
                       ORDER BY id DESC LIMIT 1""",
                    arrayOf(clientSessionId, STATUS_ONGOING)
                ).use { c -> if (c.moveToFirst()) c.getLong(0) else null }
            } else {
                // 不传会话 id 的旧调用（分屏页/墨迹/测试）保持原语义：同卷同范围共用一条未完成。
                db.rawQuery(
                    """SELECT id FROM active_records
                       WHERE paper_id = ? AND IFNULL(scope, '') = ? AND submitted_at = 0 AND status = ?
                       ORDER BY id DESC LIMIT 1""",
                    arrayOf(paperId.toString(), scope, STATUS_ONGOING)
                ).use { c -> if (c.moveToFirst()) c.getLong(0) else null }
            }
            if (existing != null) {
                if(privateEvidenceOwner!=null)require(
                    runCatching{JSONObject(sessionHeader(existing)?.selectionJson?:"{}").optInt("privateSnapshotVersion")==PrivateQuestionEvidence.VERSION}.getOrDefault(false) &&
                    privateEvidenceOwned(existing,privateEvidenceOwner)){"旧答卷不能补写权威题面证据"}
                db.setTransactionSuccessful()
                return existing
            }

            // 续做键必须是本场新会话；如果调用方给的是已交卷/已删除的旧键，另起新键避免唯一索引冲突。
            val cid = if (clientSessionId.isNotBlank() && !sessionIdUsed(db, clientSessionId)) {
                clientSessionId
            } else {
                "local:" + UUID.randomUUID()
            }
            val cv = ContentValues().apply {
                put("paper_id", paperId)
                put("name", name.ifBlank { paperName(paperId).ifBlank { "答题记录" } })
                put("mode", source)
                put("scope", scope)
                put("started_at", startedAt)
                put("submitted_at", 0)
                put("total_count", if (total > 0) total else countQuestions(paperId))
                put("status", STATUS_ONGOING)
                put("client_session_id", cid)
                put("session_mode", sessionMode.ifBlank { "exam" })
                put("source_type", sourceType.ifBlank { "paper" })
                put("preset", preset)
                put("settings_json", normalizePaperConfig(settingsJson))
                put("grading_status", "not_required")
                put("selection_json", normalizePaperConfig(selectionJson))
                put("paper_kind_snapshot", paperKindSnapshot.ifBlank { "other" })
                put("profile_snapshot", profileSnapshot.ifBlank { "GENERAL" })
                put("last_position", 0)
                put("last_saved_at", startedAt)
            }
            val id = db.insertOrThrow("records", null, cv)
            appendChange(db, "record", id, ensureGid(db, "record", id, ""), "upsert", 0)
            if (items.isNotEmpty()) {
                insertSessionItems(db, id, items, startedAt)
                originalQuestions.forEach { q -> setInitialSnapshot(db, id, q.id, q) }
                privateEvidenceOwner?.let { owner -> freezePrivateEvidence(db,id,paperId,scope,settingsJson,selectionJson,items,owner) }
                db.execSQL(
                    "UPDATE records SET content_fingerprint = ?, has_question_snapshot = 1 WHERE id = ?",
                    arrayOf(sessionFingerprint(db, id), id),
                )
            }
            db.setTransactionSuccessful()
            return id
        } finally {
            db.endTransaction()
        }
    }

    /** A v2 session is created only after all original snapshots have been copied in this transaction. */
    private fun freezePrivateEvidence(db: SQLiteDatabase,rid:Long,paperId:Long,scope:String,settings:String,selection:String,
                                      items:List<SessionItemSpec>,owner:PrivateQuestionEvidence.Owner) {
        require(scope=="private-paper" && JSONObject(settings).opt("timingEnabled")==false)
        val paper=gidInTx(db,"paper",paperId)
        val record=gidInTx(db,"record",rid)
        val selectionDoc=JSONObject(selection)
        require(selectionDoc.optBoolean("privatePaper"))
        val selected=selectionDoc.getJSONArray("questionGids")
        val actual=db.rawQuery("""SELECT q.id FROM paper_questions pq JOIN questions q ON q.id=pq.question_id
            WHERE pq.paper_id=? AND IFNULL(q.disabled,0)=0 ORDER BY pq.position,q.id""",arrayOf(paperId.toString())).use{c->
            buildList {while(c.moveToNext())add(c.getLong(0))}
        }
        require(actual==items.map{it.questionId}){"权威原稿记录须选择完整下载试卷"}
        require(paper.isNotBlank()&&record.isNotBlank()&&items.size==selected.length()&&items.map{it.questionId}.distinct().size==items.size)
        items.forEachIndexed { i,item ->
            val question=gidInTx(db,"question",item.questionId)
            require(item.sourcePaperId==paperId && question==selected.getString(i))
            val localHash=db.rawQuery("SELECT * FROM session_questions WHERE record_id=? AND id=?",arrayOf(rid.toString(),item.questionId.toString())).use{c->
                require(c.moveToFirst());val q=readQuestion(c)
                require(q.gid==question && (q.type==QuestionType.SUBJECTIVE || com.lytree.qbank.data.ai.PrivateMixedPracticeRules.enabled(syncContext) && q.type in setOf(QuestionType.SINGLE,QuestionType.MULTI,QuestionType.TRUE_FALSE))){"混合权威题面未开放或题型不支持"}
                PrivateQuestionEvidence.hash(questionSnapshot(q).toString())
            }
            PrivateQuestionEvidence.freeze(db,owner,paperId,item.questionId,paper,question,rid,record,i,localHash)
        }
    }

    fun privateFrozenEvidence(recordId:Long,questionId:Long)=PrivateQuestionEvidence.frozen(readableDatabase,recordId,questionId)
    fun acknowledgePrivateEvidence(recordId:Long,questionId:Long,owner:PrivateQuestionEvidence.Owner,receipt:JSONObject?)=
        PrivateQuestionEvidence.acknowledge(writableDatabase,recordId,questionId,owner,receipt)

    /** Missing/cross-account provenance must never result in a legacy upload of a v2 session. */
    fun privateEvidenceOwned(recordId:Long,owner:PrivateQuestionEvidence.Owner?):Boolean {
        val header=sessionHeader(recordId)?:return true
        val selection=runCatching{JSONObject(header.selectionJson)}.getOrNull()
        val v2=selection?.optInt("privateSnapshotVersion")==PrivateQuestionEvidence.VERSION
        if(!v2)return selection?.has("privateSnapshotVersion")!=true && !readableDatabase.rawQuery(
            "SELECT 1 FROM private_session_question_evidence WHERE record_id=? LIMIT 1",arrayOf(recordId.toString())
        ).use{it.moveToFirst()}
        val items=listSessionItems(recordId)
        val record=gidOf("record",recordId)?:return false
        return owner!=null && items.isNotEmpty() && items.all { item ->
            val f=privateFrozenEvidence(recordId,item.questionId)
            f!=null && f.download.owner==owner && f.record==record && f.position==item.position
        }
    }

    /** 会话 id：旧草稿为空时返回空串，调用方回退到旧 key。 */
    /** Controlled sessions freeze the exact displayed order in ordinary selection metadata.
     * Existing draft fields and other ordinary records remain untouched. */
    fun freezePaceSelection(recordId:Long,questionIds:List<Long>):List<String> {
        require(canWriteDraft(recordId) && questionIds.distinct().size==questionIds.size)
        val gids=questionIds.map { ensureGid("question",it) }
        require(gids.all{it.isNotBlank()})
        val sql=writableDatabase
        sql.beginTransaction()
        try {
            val existing=sql.rawQuery("SELECT selection_json FROM records WHERE id=?",arrayOf(recordId.toString()))
                .use { c->if(c.moveToFirst())c.getString(0) else "{}" }
            val selected=runCatching{JSONObject(existing)}.getOrDefault(JSONObject())
            selected.put("questionGids",org.json.JSONArray(gids)).put("count",gids.size)
            sql.execSQL("UPDATE records SET selection_json=? WHERE id=?",arrayOf(selected.toString(),recordId))
            questionIds.forEachIndexed { pos,qid->
                sql.execSQL("UPDATE session_items SET position=? WHERE record_id=? AND question_id=?",arrayOf(pos,recordId,qid))
                appendChange(sql,"record_item",recordId,"","upsert",0,refId=qid)
            }
            appendChange(sql,"record",recordId,"","upsert",0)
            sql.setTransactionSuccessful()
        } finally {sql.endTransaction()}
        return gids
    }

    fun replacePaceQuestionSeconds(recordId:Long,times:Map<Long,Long>) {
        val sql=writableDatabase
        sql.beginTransaction()
        try{
            for((qid,ms) in times) {
                sql.insertWithOnConflict("record_question_times",null,ContentValues().apply{
                    put("record_id",recordId);put("question_id",qid);put("seconds",(ms/1000).coerceAtMost(Int.MAX_VALUE.toLong()).toInt())
                    put("updated_at",System.currentTimeMillis())
                },SQLiteDatabase.CONFLICT_REPLACE).also{check(it!=-1L)}
            }
            sql.setTransactionSuccessful()
        }finally{sql.endTransaction()}
    }
    fun recordClientSessionId(recordId: Long): String {
        if (recordId <= 0L) return ""
        return readableDatabase.rawQuery(
            "SELECT IFNULL(client_session_id, '') FROM records WHERE id = ?",
            arrayOf(recordId.toString()),
        ).use { if (it.moveToFirst()) it.getString(0).orEmpty() else "" }
    }

    /** 只有仍在进行中的记录能写草稿；已交卷/已删除记录忽略迟到的 onPause/flush。 */
    fun canWriteDraft(recordId: Long): Boolean {
        if (recordId <= 0L) return false
        return readableDatabase.rawQuery(
            "SELECT 1 FROM active_records WHERE id = ? AND IFNULL(submitted_at, 0) = 0 AND status = ?",
            arrayOf(recordId.toString(), STATUS_ONGOING),
        ).use { it.moveToFirst() }
    }

    fun loadDraftAnswers(recordId: Long): List<DraftAnswerRow> {
        if (recordId <= 0L || !recordExists(readableDatabase, recordId)) return emptyList()
        val out = ArrayList<DraftAnswerRow>()
        readableDatabase.rawQuery(
            """SELECT question_id, IFNULL(answer_json, '{}'), IFNULL(user_answer, ''),
                      IFNULL(marked, 0), IFNULL(spent_sec, 0), IFNULL(client_updated_at, 0),
                      IFNULL(dirty, 0)
               FROM draft_answers WHERE deleted_at = 0 AND record_id = ? ORDER BY question_id""",
            arrayOf(recordId.toString()),
        ).use { c ->
            while (c.moveToNext()) {
                out.add(
                    DraftAnswerRow(
                        questionId = c.getLong(0),
                        answerJson = c.getString(1) ?: "{}",
                        userAnswer = c.getString(2).orEmpty(),
                        marked = c.getInt(3) != 0,
                        spentSec = c.getInt(4),
                        clientUpdatedAt = c.getLong(5),
                        dirty = c.getInt(6) != 0,
                    )
                )
            }
        }
        return out
    }

    /**
     * 写一条会话草稿。按 `record_id + question_id` 合并，[clientUpdatedAt] 更旧的迟到任务直接丢弃，
     * 避免快速连续保存时旧输入/空值覆盖新内容。
     */
    fun saveDraftAnswer(
        recordId: Long,
        questionId: Long,
        answerJson: String,
        userAnswer: String = "",
        marked: Boolean = false,
        spentSec: Int = 0,
        clientUpdatedAt: Long = System.currentTimeMillis(),
        deviceId: String = "",
    ): Boolean {
        if (!canWriteDraft(recordId) || questionId <= 0L) return false
        val db = writableDatabase
        val existingTs = db.rawQuery(
            "SELECT IFNULL(client_updated_at, 0) FROM draft_answers WHERE deleted_at = 0 AND record_id = ? AND question_id = ?",
            arrayOf(recordId.toString(), questionId.toString()),
        ).use { if (it.moveToFirst()) it.getLong(0) else -1L }
        if (existingTs >= 0L && clientUpdatedAt < existingTs) return false
        db.insertWithOnConflict(
            "draft_answers",
            null,
            ContentValues().apply {
                put("record_id", recordId)
                put("question_id", questionId)
                put("answer_json", answerJson)
                put("user_answer", userAnswer)
                put("marked", if (marked) 1 else 0)
                put("spent_sec", spentSec.coerceAtLeast(0))
                put("client_updated_at", clientUpdatedAt)
                put("updated_at", System.currentTimeMillis())
                put("device_id", deviceId)
                put("dirty", 1)
            },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
        // 跨端草稿：只上行“记录 + 题目”这一格，其他题的修改互不覆盖。
        val recordGid = ensureGid(db, "record", recordId, "")
        val questionGid = ensureGid(db, "question", questionId, "")
        if (recordGid.isNotBlank() && questionGid.isNotBlank()) {
            appendChange(db, "draft_answer", recordId, "$recordGid:$questionGid", "upsert", 0, refId = questionId)
        }
        return true
    }

    /** 记录本会话最后停留的 0 起算位置；不改其他会话。 */
    fun updateSessionPosition(recordId: Long, position: Int) {
        if (!canWriteDraft(recordId)) return
        writableDatabase.update(
            "records",
            ContentValues().apply {
                put("last_position", position.coerceAtLeast(0))
                put("last_saved_at", System.currentTimeMillis())
            },
            "id = ? AND submitted_at = 0",
            arrayOf(recordId.toString()),
        )
    }

    /** 交卷只关闭/清理本会话的草稿。 */
    fun clearDraftAnswers(recordId: Long) {
        if (recordId <= 0L) return
        writableDatabase.softDelete("draft_answers", "record_id = ?", arrayOf(recordId.toString()))
    }

    /** 卷名（记录标题用它，别让列表里全是「练习记录」）；整组虚拟卷取组标题 */
    fun paperName(paperId: Long): String {
        if (PaperRef.isGroup(paperId)) {
            return readableDatabase.rawQuery(
                "SELECT title FROM paper_sets WHERE id = ?",
                arrayOf(PaperRef.setIdOf(paperId).toString())
            ).use { c -> if (c.moveToFirst()) c.getString(0) ?: "" else "" }
        }
        return readableDatabase.rawQuery(
            "SELECT name FROM papers WHERE id = ?",
            arrayOf(paperId.toString())
        ).use { c -> if (c.moveToFirst()) c.getString(0) ?: "" else "" }
    }

    /**
     * 一条记录**第一次开始**的时间。
     *
     * 中途退出再进卷复用的是同一条记录，`started_at` 要保住最初那一刻——
     * 否则每次续做都把「开始时间」刷新成今天，记录列表里的时间就全乱了。
     */
    fun recordStartedAt(recordId: Long): Long =
        readableDatabase.rawQuery(
            "SELECT IFNULL(started_at, 0) FROM records WHERE id = ?", arrayOf(recordId.toString())
        ).use { c -> if (c.moveToFirst()) c.getLong(0) else 0L }

    /**
     * 放弃本轮：把未交卷的草稿记成「未完成」而不是删掉。
     *
     * 「重新开始」时会走这里——上一轮已经花掉的时间、答过的题得留在记录里，
     * 但不能再被 `ensureDraftRecord` 当成「进行中」捡回来续做。
     *
     * [scope] 传空串以外的值时只动这个范围的那条：在「资料分析模块」点重新开始，
     * 不该把整卷的草稿一起作废。
     */
    fun abandonDraftRecords(paperId: Long, source: String? = null, scope: String? = null) {
        val cv = ContentValues().apply { put("status", STATUS_ABANDONED) }
        val where = StringBuilder("paper_id = ? AND submitted_at = 0 AND status = ?")
        val args = arrayListOf(paperId.toString(), STATUS_ONGOING)
        if (!source.isNullOrBlank()) {
            where.append(" AND mode = ?")
            args.add(source)
        }
        if (scope != null) {
            where.append(" AND IFNULL(scope, '') = ?")
            args.add(scope)
        }
        writableDatabase.update("records", cv, where.toString(), args.toTypedArray())
    }

    /** 正在答题时把「答了几题 / 一共几题 / 已用多久」回写到这条未完成记录上 */
    fun updateRecordLive(recordId: Long, answered: Int, total: Int, durationSec: Int) {
        if (recordId <= 0L) return
        val cv = ContentValues().apply {
            put("answered_count", answered)
            put("total_count", total)
            put("duration_sec", durationSec)
            put("status", STATUS_ONGOING)
        }
        writableDatabase.update(
            "records", cv, "id = ? AND submitted_at = 0", arrayOf(recordId.toString())
        )
    }

    /**
     * 丢弃未交卷的草稿（连同作答与笔迹）。只留给「这一轮彻底不要了」的场景，
     * 正常的「重新开始」走 [abandonDraftRecords]，记录本身要留下。
     */
    fun discardDraftRecords(paperId: Long, source: String, scope: String? = null) {
        val db = writableDatabase
        val args = arrayListOf(paperId.toString(), source)
        val recordWhere = StringBuilder("paper_id = ? AND submitted_at = 0 AND mode = ?")
        if (scope != null) {
            recordWhere.append(" AND IFNULL(scope, '') = ?")
            args.add(scope)
        }
        val whereText = recordWhere.toString()
        db.beginTransaction()
        try {
            val ids = db.rawQuery("SELECT id FROM active_records WHERE $whereText", args.toTypedArray()).use { c ->
                buildList { while (c.moveToNext()) add(c.getLong(0)) }
            }
            ids.forEach { deleteRecord(it) }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    /** 隐藏记录，保留逐题作答、笔迹及计时。 */
    fun deleteRecord(recordId: Long) {
        if (recordId <= 0L) return
        val db = writableDatabase
        val id = arrayOf(recordId.toString())
        db.beginTransaction()
        try {
            // 已同步记录必须先留墓碑与删除变更，否则另一端会把它当“没删过”再拉回来。
            db.rawQuery(
                "SELECT IFNULL(gid, ''), IFNULL(client_session_id, '') FROM active_records WHERE id = ?",
                id,
            ).use { c ->
                if (c.moveToFirst()) {
                    val gid = c.getString(0) ?: ""
                    if (gid.isNotBlank()) {
                        db.insertWithOnConflict(
                            "record_tombstones",
                            null,
                            ContentValues().apply {
                                put("record_gid", gid)
                                put("client_session_id", c.getString(1) ?: "")
                                put("deleted_at", System.currentTimeMillis())
                            },
                            SQLiteDatabase.CONFLICT_REPLACE,
                        )
                        appendChange(db, "record", recordId, gid, "delete", 0)
                        appendChange(db, "record_tombstone", recordId, gid, "upsert", 0)
                    }
                }
            }
            // 记录删除必须撤回它的有效结果，复习投影才能回到“其他记录里最新的那一条”。
            db.rawQuery(
                """SELECT DISTINCT ra.question_id FROM record_answers ra
                   WHERE ra.record_id = ? AND EXISTS (
                       SELECT 1 FROM review_events e
                       WHERE e.record_gid = (SELECT IFNULL(gid, '') FROM records WHERE id = ?)
                         AND e.question_gid = (SELECT IFNULL(gid, '') FROM questions WHERE id = ra.question_id)
                         AND e.event_type = 'result'
                   )""",
                arrayOf(recordId.toString(), recordId.toString()),
            ).use { c ->
                val ids = buildList { while (c.moveToNext()) add(c.getLong(0)) }
                ids.forEach { qid ->
                    insertReviewEvent(
                        db, recordId, qid, "withdrawn", "skipped",
                        actionId = "", action = "withdraw", occurredAt = System.currentTimeMillis(),
                        payload = org.json.JSONObject(),
                    )
                }
            }
            db.execSQL("UPDATE records SET deleted_at = ? WHERE id = ?", arrayOf<Any>(System.currentTimeMillis(), recordId))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    // ---------------- 复习事件与投影（v21） ----------------

    /**
     * 追加一条复习事件并重建该题投影。返回 false 表示 dedupeKey 已存在（重复交卷/重放）。
     *
     * 结果事件的键为 `result:<recordGid>:<questionGid>:<answerRev>`；撤回为
     * `withdraw:<recordGid>:<questionGid>`；手动动作为 `manual:<...>:<actionId>`。
     */
    fun appendReviewEvent(
        recordId: Long,
        questionId: Long,
        eventType: String,
        outcome: String,
        actionId: String = "",
        action: String = "result",
        occurredAt: Long = System.currentTimeMillis(),
        payload: org.json.JSONObject = org.json.JSONObject(),
    ): Boolean {
        if (recordId <= 0L || questionId <= 0L) return false
        val db = writableDatabase
        db.beginTransaction()
        try {
            val inserted = insertReviewEvent(
                db, recordId, questionId, eventType, outcome, actionId, action, occurredAt, payload,
            )
            db.setTransactionSuccessful()
            return inserted
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 手动动作：skip_today / suspend / resume / manual_fuzzy / master / restore。
     * [recordId] 为 0 表示题目还没有成绩记录，使用保留的 manual 占位 gid，
     * 这样斩题/恢复仍能进入同步队列，又不需要伪造一条作答记录。
     */
    fun applyManualReview(
        recordId: Long,
        questionId: Long,
        action: String,
        actionId: String,
        occurredAt: Long = System.currentTimeMillis(),
    ): Boolean {
        if (questionId <= 0L || recordId < 0L || actionId.isBlank()) return false
        val outcome = if (action == "manual_fuzzy") "wrong" else "skipped"
        val db = writableDatabase
        db.beginTransaction()
        try {
            val inserted = insertReviewEvent(
                db, recordId, questionId, "manual_override", outcome,
                actionId = actionId, action = action, occurredAt = occurredAt,
                standalone = recordId == 0L,
            )
            if (inserted) db.setTransactionSuccessful()
            return inserted
        } finally {
            db.endTransaction()
        }
    }

    /** 到期复习题 id（依赖投影 due_at，不发送通知）。 */
    fun dueReviewQuestionIds(now: Long = System.currentTimeMillis(), limit: Int = 200): List<Long> =
        readableDatabase.rawQuery(
            """SELECT q.id FROM question_review_state s
               JOIN questions q ON q.gid = s.question_gid
               WHERE s.mastered = 0 AND s.suspended = 0 AND s.due_at > 0 AND s.due_at <= ?
               ORDER BY s.due_at, q.id LIMIT ?""",
            arrayOf(now.toString(), limit.coerceAtLeast(1).toString()),
        ).use { c -> buildList { while (c.moveToNext()) add(c.getLong(0)) } }

    /**
     * 错题查询：默认包含最近一次部分正确；排除已掌握/已暂停/待评（投影里根本不会出现待评）。
     */
    fun wrongQuestionIds(
        includePartial: Boolean = true,
        limit: Int = 500,
    ): List<Long> {
        val outcomes = if (includePartial) "('wrong','partial')" else "('wrong')"
        return readableDatabase.rawQuery(
            """SELECT q.id FROM question_review_state s
               JOIN questions q ON q.gid = s.question_gid
               WHERE s.mastered = 0 AND s.suspended = 0 AND s.last_outcome IN $outcomes
               ORDER BY s.updated_at DESC, q.id LIMIT ?""",
            arrayOf(limit.coerceAtLeast(1).toString()),
        ).use { c -> buildList { while (c.moveToNext()) add(c.getLong(0)) } }
    }

    /** 已掌握（斩题）的题目 id；可在错题本「已掌握」里一键恢复。 */
    fun masteredQuestionIds(limit: Int = 500): List<Long> {
        return readableDatabase.rawQuery(
            """SELECT q.id FROM question_review_state s
               JOIN questions q ON q.gid = s.question_gid
               WHERE s.mastered = 1
               ORDER BY s.updated_at DESC, q.id LIMIT ?""",
            arrayOf(limit.coerceAtLeast(1).toString()),
        ).use { c -> buildList { while (c.moveToNext()) add(c.getLong(0)) } }
    }

    /**
     * 斩题 / 取消斩题：直接改复习投影的 mastered 标记。
     *
     * 斩题只是把题移出练习与到期队列，题目、历史作答、收藏、笔迹都保留；
     * 复习中心「已掌握」里可以随时恢复。
     */
    fun setQuestionMastered(questionId: Long, mastered: Boolean): Boolean {
        if (questionId <= 0) return false
        val recordId = latestReviewSource(questionId) ?: 0L
        val action = if (mastered) "master" else "restore"
        return applyManualReview(
            recordId = recordId,
            questionId = questionId,
            action = action,
            actionId = "${UUID.randomUUID()}:$action",
        )
    }

    /** 把 AI 生成的讲解写回题目解析；只改 analysis，不动答案与题干。 */
    fun updateQuestionAnalysis(questionId: Long, analysis: String): Boolean {
        if (questionId <= 0) return false
        return writableDatabase.update(
            "questions",
            ContentValues().apply { put("analysis", analysis) },
            "id = ?",
            arrayOf(questionId.toString()),
        ) > 0
    }

    /** 复习中心四个视图：due / weak / mastered / suspended。 */
    fun reviewQuestionIds(mode: String, limit: Int = 500): List<Long> {
        val where = when (mode) {
            "weak" -> "s.mastered = 0 AND s.suspended = 0 AND s.last_outcome IN ('wrong','partial')"
            "mastered" -> "s.mastered = 1"
            "suspended" -> "s.suspended = 1"
            else -> "s.mastered = 0 AND s.suspended = 0 AND s.due_at > 0 AND s.due_at <= " +
                System.currentTimeMillis()
        }
        return readableDatabase.rawQuery(
            """SELECT q.id FROM question_review_state s
               JOIN questions q ON q.gid = s.question_gid
               WHERE $where ORDER BY s.due_at, s.updated_at DESC, q.id LIMIT ?""",
            arrayOf(limit.coerceAtLeast(1).toString()),
        ).use { c -> buildList { while (c.moveToNext()) add(c.getLong(0)) } }
    }

    /** 复习偏好；未知键返回 [default]。 */
    fun reviewPreference(key: String, default: String = ""): String =
        readableDatabase.rawQuery(
            "SELECT value FROM review_preferences WHERE account_key = 'local' AND key = ?",
            arrayOf(key),
        ).use { if (it.moveToFirst()) it.getString(0) ?: default else default }

    fun setReviewPreference(key: String, value: String) {
        writableDatabase.insertWithOnConflict(
            "review_preferences", null,
            ContentValues().apply {
                put("account_key", "local")
                put("key", key)
                put("value", value)
            },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
        if (key.isNotBlank()) appendChange("review_preference", 0L, "upsert", 0, gid = key)
    }

    /** 到期数量，仅展示用。 */
    fun countDueReviews(now: Long = System.currentTimeMillis()): Int =
        readableDatabase.rawQuery(
            "SELECT COUNT(*) FROM question_review_state WHERE mastered = 0 AND suspended = 0 AND due_at > 0 AND due_at <= ?",
            arrayOf(now.toString()),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }

    /** 从全部事件重建投影；用于备份恢复和审计。 */
    fun rebuildReviewProjection() {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("question_review_state", null, null)
            val gids = db.rawQuery(
                "SELECT DISTINCT question_gid FROM review_events WHERE question_gid <> ''",
                null,
            ).use { c -> buildList { while (c.moveToNext()) add(c.getString(0)) } }
            gids.forEach { rebuildReviewState(db, it) }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    private fun insertReviewEvent(
        db: SQLiteDatabase,
        recordId: Long,
        questionId: Long,
        eventType: String,
        outcome: String,
        actionId: String,
        action: String,
        occurredAt: Long,
        payload: org.json.JSONObject = org.json.JSONObject(),
        standalone: Boolean = false,
    ): Boolean {
        val recordGid = if (standalone) {
            com.lytree.qbank.data.contract.ExamContract.MANUAL_RECORD_GID
        } else {
            ensureGid(db, "record", recordId, "")
        }
        val questionGid = ensureGid(
            db, "question", questionId,
            db.rawQuery("SELECT IFNULL(gid,'') FROM questions WHERE id = ?", arrayOf(questionId.toString()))
                .use { if (it.moveToFirst()) it.getString(0).orEmpty() else "" },
        )
        if (recordGid.isBlank() || questionGid.isBlank()) return false
        val rev = db.rawQuery(
            "SELECT IFNULL(answer_rev, 1) FROM record_answers WHERE record_id = ? AND question_id = ?",
            arrayOf(recordId.toString(), questionId.toString()),
        ).use { if (it.moveToFirst()) it.getInt(0) else 1 }
        val dedupe = when (eventType) {
            "withdrawn" -> "withdraw:$recordGid:$questionGid"
            "manual_override" -> {
                if (actionId.isBlank()) return false
                "manual:$recordGid:$questionGid:$actionId"
            }
            else -> "result:$recordGid:$questionGid:$rev"
        }
        val source = if (standalone) {
            "manual"
        } else {
            db.rawQuery(
                "SELECT IFNULL(source_type, 'paper') FROM records WHERE id = ?",
                arrayOf(recordId.toString()),
            ).use { if (it.moveToFirst()) it.getString(0).orEmpty().ifBlank { "paper" } else "paper" }
        }
        val seq = db.rawQuery("SELECT IFNULL(MAX(account_seq), 0) + 1 FROM review_events", null)
            .use { if (it.moveToFirst()) it.getLong(0) else 1L }
        val body = org.json.JSONObject(payload.toString()).apply {
            put("source", source)
            put("action", action)
            put("answerRev", rev)
            put("occurredAt", occurredAt)
        }
        val row = ContentValues().apply {
            put("dedupe_key", dedupe)
            put("event_type", eventType)
            put("record_gid", recordGid)
            put("question_gid", questionGid)
            put("record_answer_rev", rev)
            put("outcome", outcome)
            put("occurred_at", occurredAt)
            put("account_seq", seq)
            put("payload_json", body.toString())
            put("pushed", 0)
            put("created_at", System.currentTimeMillis())
        }
        val id = db.insertWithOnConflict("review_events", null, row, SQLiteDatabase.CONFLICT_IGNORE)
        if (id <= 0L) return false
        rebuildReviewState(db, questionGid)
        appendChange(db, "review_event", id, dedupe, "upsert", 0)
        return true
    }

    /**
     * 投影：同一 record+question 只取最后一条结果，按 account_seq 重放所有记录的最新结果；
     * 有撤回事件的 record+question 整体剔除（包括挂在该记录上的手动动作）。
     * 没有成绩记录的斩题使用独立的 manual recordGid，不受其他记录撤回影响。
     * occurred_at 不参与排序。
     */
    private fun rebuildReviewState(db: SQLiteDatabase, questionGid: String) {
        val withdrawn = HashSet<String>()
        val latestResults = LinkedHashMap<String, Pair<Long, JSONObject>>()
        val manualEvents = ArrayList<Pair<Long, JSONObject>>()
        db.rawQuery(
            """SELECT event_type, record_gid, outcome, account_seq, IFNULL(payload_json, '{}')
               FROM review_events WHERE question_gid = ? ORDER BY account_seq, id""",
            arrayOf(questionGid),
        ).use { c ->
            while (c.moveToNext()) {
                val type = c.getString(0).orEmpty()
                val recordGid = c.getString(1).orEmpty()
                val key = "$recordGid:$questionGid"
                val seq = c.getLong(3)
                val payload = runCatching { JSONObject(c.getString(4).orEmpty()) }
                    .getOrDefault(JSONObject())
                    .apply {
                        put("_outcome", c.getString(2).orEmpty())
                        put("_type", type)
                        put("_key", key)
                    }
                when (type) {
                    "withdrawn" -> {
                        withdrawn.add(key)
                        latestResults.remove(key)
                    }
                    "result" -> latestResults[key] = seq to payload
                    "manual_override" -> manualEvents.add(seq to payload)
                }
            }
        }
        val events = (latestResults.values + manualEvents)
            .filter { (_, payload) -> payload.optString("_key") !in withdrawn }
            .sortedBy { it.first }
        if (events.isEmpty()) {
            db.delete("question_review_state", "question_gid = ?", arrayOf(questionGid))
            return
        }
        var state = com.lytree.qbank.engine.ReviewScheduler.State()
        var updatedAt = 0L
        events.forEach { (seq, payload) ->
            val outcome = payload.optString("_outcome")
            val source = payload.optString("source", "paper")
            val action = payload.optString("action", "result")
            val at = payload.optLong("occurredAt", 0L).takeIf { it > 0L } ?: updatedAt
            state = com.lytree.qbank.engine.ReviewScheduler.apply(state, outcome, source, action, at)
                ?: state
            updatedAt = maxOf(updatedAt, at, seq)
        }
        val cv = ContentValues().apply {
            put("question_gid", questionGid)
            put("box", state.box)
            put("due_at", state.dueAt)
            put("last_outcome", state.lastOutcome)
            put("last_reviewed_at", state.lastReviewedAt)
            put("result_rev", state.resultRev)
            put("mastered", if (state.status == com.lytree.qbank.engine.ReviewScheduler.MASTERED) 1 else 0)
            put("suspended", if (state.status == com.lytree.qbank.engine.ReviewScheduler.SUSPENDED) 1 else 0)
            put("updated_at", updatedAt)
        }
        db.insertWithOnConflict("question_review_state", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    // ---------------- 会话（v21） ----------------

    /**
     * 创建一场会话：记录头 + 固化的题集快照，同一事务落库。
     *
     * [items] 里同一题重复出现只保留第一次；位置按提交顺序 0 起算，
     * 随机/材料组/范围/错题混合来源都由调用方先排好序再交进来。
     */
    fun createSession(
        paperId: Long,
        clientSessionId: String,
        sessionMode: String,
        sourceType: String,
        sourceKey: String = "",
        preset: String = "",
        settingsJson: String = "{}",
        selectionJson: String = "{}",
        name: String = "",
        scope: String = "",
        startedAt: Long = System.currentTimeMillis(),
        items: List<SessionItemSpec> = emptyList(),
        paperKindSnapshot: String = "",
        profileSnapshot: String = "",
    ): Long {
        require(clientSessionId.isNotBlank()) { "clientSessionId 不能为空" }
        val db = writableDatabase
        db.beginTransaction()
        try {
            val (derivedKind, derivedProfile) = if (paperId > 0L && !PaperRef.isGroup(paperId)) {
                db.rawQuery(
                    "SELECT IFNULL(source_kind, 'other'), IFNULL(profile, 'GENERAL') FROM papers WHERE id = ?",
                    arrayOf(paperId.toString()),
                ).use { c ->
                    if (c.moveToFirst()) {
                        (c.getString(0) ?: "other") to (c.getString(1) ?: "GENERAL")
                    } else {
                        "other" to "GENERAL"
                    }
                }
            } else {
                "other" to "GENERAL"
            }
            val cv = ContentValues().apply {
                put("paper_id", paperId)
                put("name", name.ifBlank { paperName(paperId).ifBlank { "练习记录" } })
                put("mode", sessionMode)
                put("scope", scope)
                put("started_at", startedAt)
                put("submitted_at", 0)
                put("total_count", items.map { it.questionId }.distinct().size)
                put("status", STATUS_ONGOING)
                put("client_session_id", clientSessionId)
                put("session_mode", sessionMode)
                put("source_type", sourceType)
                put("source_key", sourceKey)
                put("preset", preset)
                put("settings_json", normalizePaperConfig(settingsJson))
                put("grading_status", "not_required")
                put("selection_json", normalizePaperConfig(selectionJson))
                put("paper_kind_snapshot", paperKindSnapshot.ifBlank { derivedKind })
                put("profile_snapshot", profileSnapshot.ifBlank { derivedProfile })
                put("last_position", 0)
                put("last_saved_at", startedAt)
            }
            val rid = db.insertOrThrow("records", null, cv)
            appendChange(db, "record", rid, ensureGid(db, "record", rid, ""), "upsert", 0)
            insertSessionItems(db, rid, items, startedAt)
            db.execSQL(
                "UPDATE records SET content_fingerprint = ? WHERE id = ?",
                arrayOf(sessionFingerprint(db, rid), rid),
            )
            db.setTransactionSuccessful()
            return rid
        } finally {
            db.endTransaction()
        }
    }

    private fun insertSessionItems(
        db: SQLiteDatabase,
        recordId: Long,
        items: List<SessionItemSpec>,
        createdAt: Long,
    ) {
        val seen = HashSet<Long>()
        var position = 0
        val recordGid = ensureGid(db, "record", recordId, "")
        items.forEach { item ->
            if (item.questionId <= 0L || !seen.add(item.questionId)) return@forEach
            val questionGid = ensureGid(db, "question", item.questionId, "")
            db.insertOrThrow("session_items", null, ContentValues().apply {
                put("record_id", recordId)
                put("position", position++)
                put("question_id", item.questionId)
                put("source_paper_id", item.sourcePaperId)
                put("source_kind", item.sourceKind)
                put("paper_kind_snapshot", item.paperKindSnapshot)
                put("profile_snapshot", item.profileSnapshot)
                put("material_group", item.materialGroup)
                put("pinned_right", if (item.pinnedRight) 1 else 0)
                put("created_at", createdAt)
                put("record_gid", recordGid)
                put("question_gid", questionGid)
            })
            if (recordGid.isNotBlank() && questionGid.isNotBlank()) {
                appendChange(
                    db, "record_item", recordId, "$recordGid:$questionGid", "upsert", 0,
                    refId = item.questionId,
                )
            }
        }
    }

    /** 会话题集，按 0 起算的位置排序；停用题也返回，历史会话不受后续停用影响。 */
    fun listSessionItems(recordId: Long): List<SessionItem> {
        if (recordId <= 0L || !recordExists(readableDatabase, recordId)) return emptyList()
        val out = ArrayList<SessionItem>()
        readableDatabase.rawQuery(
            """SELECT id, record_id, position, question_id, source_paper_id, source_kind,
                      paper_kind_snapshot, profile_snapshot, material_group, pinned_right, created_at
               FROM session_items WHERE record_id = ? ORDER BY position, id""",
            arrayOf(recordId.toString()),
        ).use { c ->
            while (c.moveToNext()) {
                out.add(
                    SessionItem(
                        id = c.getLong(0),
                        recordId = c.getLong(1),
                        position = c.getInt(2),
                        questionId = c.getLong(3),
                        sourcePaperId = c.getLong(4),
                        sourceKind = c.getString(5) ?: "other",
                        paperKindSnapshot = c.getString(6) ?: "",
                        profileSnapshot = c.getString(7) ?: "",
                        materialGroup = c.getString(8) ?: "",
                        pinnedRight = c.getInt(9) != 0,
                        createdAt = c.getLong(10),
                    ),
                )
            }
        }
        return out
    }

    fun sessionHeader(recordId: Long): SessionHeader? {
        if (recordId <= 0L) return null
        return readableDatabase.rawQuery(
            """SELECT id, client_session_id, session_mode, source_type, source_key, preset,
                      settings_json, grading_status, selection_json, paper_kind_snapshot,
                      profile_snapshot, content_fingerprint, last_position, last_saved_at, sync_rev
               FROM active_records WHERE id = ?""",
            arrayOf(recordId.toString()),
        ).use { c ->
            if (!c.moveToFirst()) return null
            SessionHeader(
                recordId = c.getLong(0),
                clientSessionId = c.getString(1) ?: "",
                sessionMode = c.getString(2) ?: "exam",
                sourceType = c.getString(3) ?: "paper",
                sourceKey = c.getString(4) ?: "",
                preset = c.getString(5) ?: "",
                settingsJson = c.getString(6) ?: "{}",
                gradingStatus = c.getString(7) ?: "not_required",
                selectionJson = c.getString(8) ?: "{}",
                paperKindSnapshot = c.getString(9) ?: "",
                profileSnapshot = c.getString(10) ?: "",
                contentFingerprint = c.getString(11) ?: "",
                lastPosition = c.getInt(12),
                lastSavedAt = c.getLong(13),
                syncRev = c.getLong(14),
            )
        }
    }

    /** 按客户端会话 id 找可续做的进行中记录；同 id 只应有一条。 */
    fun findOngoingSession(clientSessionId: String): Long? {
        if (clientSessionId.isBlank()) return null
        return readableDatabase.rawQuery(
            "SELECT id FROM active_records WHERE client_session_id = ? AND status = ? ORDER BY id DESC LIMIT 1",
            arrayOf(clientSessionId, STATUS_ONGOING),
        ).use { if (it.moveToFirst()) it.getLong(0) else null }
    }

    /**
     * 开考时找可续做的同卷会话：只匹配同范围且模板/模式兼容的记录。
     * 旧记录（空 mode/preset）视为兼容；练习/考试互不复用，避免答案可见性串台。
     * 返回记录 id 与 client_session_id；没有返回 null。
     */
    fun findOngoingSessionForLaunch(
        paperId: Long,
        scope: String,
        sessionMode: String,
        preset: String,
    ): Pair<Long, String>? {
        if (paperId <= 0L) return null
        return readableDatabase.rawQuery(
            """SELECT id, IFNULL(client_session_id, '') FROM active_records
               WHERE paper_id = ? AND IFNULL(scope, '') = ? AND submitted_at = 0 AND status = ?
                 AND (IFNULL(session_mode, '') = '' OR session_mode = ?)
                 AND (IFNULL(preset, '') = '' OR preset = ?)
               ORDER BY id DESC LIMIT 1""",
            arrayOf(paperId.toString(), scope, STATUS_ONGOING, sessionMode, preset),
        ).use { if (it.moveToFirst()) it.getLong(0) to it.getString(1).orEmpty() else null }
    }

    /** 该会话键是否已被任意状态的记录占用（防止拿旧键新建时撞唯一索引）。 */
    private fun sessionIdUsed(db: SQLiteDatabase, clientSessionId: String): Boolean =
        db.rawQuery(
            "SELECT 1 FROM active_records WHERE client_session_id = ? LIMIT 1",
            arrayOf(clientSessionId),
        ).use { it.moveToFirst() }

    /** 同一次开考派生出的记录（放弃后重开等）；用于跨端去重与冲突排查。 */
    fun listRecordIdsForClientSession(clientSessionId: String): List<Long> {
        if (clientSessionId.isBlank()) return emptyList()
        val out = ArrayList<Long>()
        readableDatabase.rawQuery(
            "SELECT id FROM active_records WHERE client_session_id = ? ORDER BY id",
            arrayOf(clientSessionId),
        ).use { c -> while (c.moveToNext()) out.add(c.getLong(0)) }
        return out
    }

    /** 保存最后位置；只对未交卷记录生效，避免重写历史报告。 */
    fun saveSessionPosition(recordId: Long, position: Int, savedAt: Long = System.currentTimeMillis()) {
        if (recordId <= 0L || position < 0) return
        writableDatabase.execSQL(
            """UPDATE records SET last_position = ?, last_saved_at = ?, sync_rev = sync_rev + 1
               WHERE id = ? AND status = ?""",
            arrayOf(position, savedAt, recordId, STATUS_ONGOING),
        )
    }

    /** 明确放弃：只由用户操作调用，不能因长期未打开自动标记。 */
    fun abandonSession(recordId: Long) {
        if (recordId <= 0L) return
        writableDatabase.execSQL(
            "UPDATE records SET status = ? WHERE id = ? AND status = ?",
            arrayOf(STATUS_ABANDONED, recordId, STATUS_ONGOING),
        )
    }

    /**
     * 会话交卷：复用旧交卷事务，再补齐位置、评分状态、指纹与同步版本。
     * 任一步失败整体回滚，记录仍是进行中且答案不丢。
     */
    fun finalizeSession(
        recordId: Long,
        record: ExamRecord,
        results: List<com.lytree.qbank.data.model.AnswerResult>,
        answerStates: Map<Long, AnswerState> = emptyMap(),
    ): Long {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val rid = finalizeRecordInTransaction(db, recordId, record, results, answerStates)
            // 交卷只清理本会话草稿，同卷其他重练会话不受影响。
            db.softDelete("draft_answers", "record_id = ?", arrayOf(rid.toString()))
            val grading = if (results.any { it.pendingReview }) "pending_review" else "not_required"
            db.execSQL(
                """UPDATE records
                   SET last_saved_at = ?, grading_status = ?, content_fingerprint = ?,
                       sync_rev = sync_rev + 1
                   WHERE id = ?""",
                arrayOf(System.currentTimeMillis(), grading, sessionFingerprint(db, rid), rid),
            )
            db.setTransactionSuccessful()
            return rid
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 交卷后原卷题目是否改过（答案/分值/题目集合）。
     *
     * 只做提示，不重判：报告仍按 record_answers 保存的当次结果展示。
     */
    fun contentChangedSinceSession(recordId: Long): Boolean {
        if (recordId <= 0L) return false
        val stored = readableDatabase.rawQuery(
            "SELECT IFNULL(content_fingerprint, '') FROM records WHERE id = ?",
            arrayOf(recordId.toString()),
        ).use { if (it.moveToFirst()) it.getString(0).orEmpty() else "" }
        if (stored.isBlank()) return false
        val hasItems = readableDatabase.rawQuery(
            "SELECT 1 FROM session_items WHERE record_id = ? LIMIT 1",
            arrayOf(recordId.toString()),
        ).use { it.moveToFirst() }
        if (!hasItems) return false
        return sessionFingerprint(readableDatabase, recordId) != stored
    }

    /** 会话内容指纹：位置、题目、标准答案与分值；原卷改题后旧报告仍可提示“内容已变”。 */
    private fun sessionFingerprint(db: SQLiteDatabase, recordId: Long): String {        val material = StringBuilder()
        db.rawQuery(
            """SELECT si.position, si.question_id, IFNULL(q.answer, ''), IFNULL(q.score, 0)
               FROM session_items si LEFT JOIN questions q ON q.id = si.question_id
               WHERE si.record_id = ? ORDER BY si.position, si.id""",
            arrayOf(recordId.toString()),
        ).use { c ->
            while (c.moveToNext()) {
                material.append(c.getInt(0)).append(':')
                    .append(c.getLong(1)).append(':')
                    .append(c.getString(2)).append(':')
                    .append(c.getDouble(3)).append(';')
            }
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(material.toString().toByteArray())
        return digest.joinToString("") { "%02x".format(it) }
    }

    // ---------------- 每题用时 ----------------

    /** 给某题的用时**累加** [seconds]（一题一行，切题时把上一段秒数加进来） */
    fun addQuestionTime(recordId: Long, questionId: Long, seconds: Int) {
        if (recordId <= 0L || questionId <= 0L || seconds <= 0) return
        val db = writableDatabase
        val args = arrayOf(recordId.toString(), questionId.toString())
        val exist = db.rawQuery(
            "SELECT seconds FROM record_question_times WHERE record_id = ? AND question_id = ?", args
        ).use { c -> if (c.moveToFirst()) c.getInt(0) else -1 }
        if (exist >= 0) {
            // 不用 UPSERT 语法：Android 7 上的 SQLite 还不支持 ON CONFLICT DO UPDATE
            db.execSQL(
                "UPDATE record_question_times SET seconds = IFNULL(seconds, 0) + ?, updated_at = ? WHERE record_id = ? AND question_id = ?",
                arrayOf<Any>(seconds, System.currentTimeMillis(), recordId, questionId)
            )
        } else {
            db.insert("record_question_times", null, ContentValues().apply {
                put("record_id", recordId)
                put("question_id", questionId)
                put("seconds", seconds)
                put("updated_at", System.currentTimeMillis())
            })
        }
    }

    /** 一条记录的逐题用时：题目 id → 秒数 */
    fun getQuestionTimes(recordId: Long): Map<Long, Int> {
        val out = HashMap<Long, Int>()
        if (recordId <= 0L || !recordExists(readableDatabase, recordId)) return out
        readableDatabase.rawQuery(
            "SELECT question_id, seconds FROM record_question_times WHERE record_id = ?",
            arrayOf(recordId.toString())
        ).use { c ->
            while (c.moveToNext()) out[c.getLong(0)] = c.getInt(1)
        }
        return out
    }

    /**
     * 一道题的**历史作答统计**（解析页「统计三项」用，对齐参考应用的
     * 答题时间 / 正确率 / 易错项——那边是全站口径，这边只有本机数据）：
     * 全库所有记录里这道题的「作答数 / 答对数 / 最常答错的选项」。
     *
     * record_answers 的主键是 (record_id, question_id)，按题查会扫全表；
     * 本地记录量级小，且只在进解析页时每题查一次，不为它单开索引。
     */
    fun questionHistoryStats(questionId: Long): Triple<Int, Int, String?> {
        if (questionId <= 0L) return Triple(0, 0, null)
        var answered = 0
        var right = 0
        readableDatabase.rawQuery(
            "SELECT COUNT(*), IFNULL(SUM(correct), 0) FROM active_answers " +
                "WHERE question_id = ? AND user_answer != ''",
            arrayOf(questionId.toString())
        ).use { c ->
            if (c.moveToFirst()) {
                answered = c.getInt(0)
                right = c.getInt(1)
            }
        }
        var commonWrong: String? = null
        readableDatabase.rawQuery(
            "SELECT user_answer FROM active_answers " +
                "WHERE question_id = ? AND correct = 0 AND user_answer != '' " +
                "GROUP BY user_answer ORDER BY COUNT(*) DESC LIMIT 1",
            arrayOf(questionId.toString())
        ).use { c ->
            if (c.moveToFirst()) commonWrong = c.getString(0)
        }
        return Triple(answered, right, commonWrong)
    }

    /**
     * 批量读笔记（解析页笔记卡用）：题目 id → 笔记正文。空笔记（''）不进结果。
     * notes 表以 question_id 为主键，按 id 集合一次读全，免得每张卡绑定时各查一遍。
     */
    fun getNotes(ids: Collection<Long>): Map<Long, String> {
        if (ids.isEmpty()) return emptyMap()
        val out = HashMap<Long, String>()
        ids.chunked(500).forEach { chunk ->
            val placeholders = chunk.joinToString(",") { "?" }
            val args = chunk.map { it.toString() }.toTypedArray()
            readableDatabase.rawQuery(
                "SELECT question_id, note FROM notes WHERE question_id IN ($placeholders)",
                args
            ).use { c ->
                while (c.moveToNext()) {
                    val note = c.getString(1) ?: ""
                    if (note.isNotBlank()) out[c.getLong(0)] = note
                }
            }
        }
        return out
    }

    /**
     * 交卷：**一个事务**里完成「记录转成 done（成绩 / 用时 / 标记）+ 逐题作答 + 清未交卷进度」。
     *
     * 任何一步抛异常都整体回滚：记录仍是进行中、进度还在，用户可以直接重试交卷，
     * 不会出现「进度没了、记录却没交上」的半成品。记录已经是 done 时直接返回该 id（幂等），
     * 重复点击交卷 / 页面重建后再交一次都不会写出第二条 done 记录，也不会改动既有成绩。
     */
    fun finishSubmission(
        paperId: Long,
        recordId: Long,
        record: ExamRecord,
        results: List<com.lytree.qbank.data.model.AnswerResult>,
        scope: String = "",
        answerStates: Map<Long, AnswerState> = emptyMap()
    ): Long {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val alreadyDone = recordId > 0L && recordStatus(db, recordId) == STATUS_DONE
            val rid = if (alreadyDone) {
                // 已交过：只清残留进度，不再重写成绩、不再追加作答行
                recordId
            } else {
                finalizeRecordInTransaction(db, recordId, record, results, answerStates)
            }
            if (!alreadyDone) {
                // 报告/导出/复习都依赖这两列：待评状态决定「暂计 vs 最终分」，
                // 指纹决定原卷改题后旧报告能否提示「按交卷时口径展示」。
                val grading = if (results.any { it.pendingReview }) "pending_review" else "not_required"
                db.execSQL(
                    """UPDATE records
                       SET last_saved_at = ?, grading_status = ?, content_fingerprint = ?,
                           sync_rev = sync_rev + 1
                       WHERE id = ?""",
                    arrayOf(System.currentTimeMillis(), grading, sessionFingerprint(db, rid), rid),
                )
            }
            // 只清本范围的进度：整卷交卷不该把「资料分析模块」的未交卷进度一起抹掉
            db.softDelete(
                "exam_progress", "paper_id = ? AND scope = ?", arrayOf(paperId.toString(), scope)
            )
            // 本会话草稿在交卷时关闭；同卷其他会话保留。
            db.softDelete("draft_answers", "record_id = ?", arrayOf(rid.toString()))
            db.setTransactionSuccessful()
            return rid
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 把草稿转成正式记录：补上交卷时间与成绩，并用本次判分结果替换逐题作答。
     *
     * 笔迹（`record_inks`）与每题用时（`record_question_times`）都不删——它们本来就挂在
     * 这条记录上，交卷后仍能回看。[recordId] 为 0 或记录已不存在时直接新插一条。
     */
    fun finalizeRecord(
        recordId: Long,
        record: ExamRecord,
        results: List<com.lytree.qbank.data.model.AnswerResult>,
        answerStates: Map<Long, AnswerState> = emptyMap()
    ): Long {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val rid = finalizeRecordInTransaction(db, recordId, record, results, answerStates)
            db.setTransactionSuccessful()
            return rid
        } finally {
            db.endTransaction()
        }
    }

    /** [finalizeRecord] 的事务内实体：调用方负责 begin / setTransactionSuccessful / end */
    private fun finalizeRecordInTransaction(
        db: SQLiteDatabase,
        recordId: Long,
        record: ExamRecord,
        results: List<com.lytree.qbank.data.model.AnswerResult>,
        answerStates: Map<Long, AnswerState> = emptyMap()
    ): Long {
        val summary = Judge.summarize(results)
        val values = recordValues(record.copy(
            answeredCount = summary.answered,
            correctCount = summary.correct,
            partialCount = summary.partial,
            score = summary.score,
            fullScore = summary.fullScore
        ))
        val rid = if (recordId > 0L && recordExists(db, recordId)) {
            db.update("records", values, "id = ?", arrayOf(recordId.toString()))
            db.delete("record_answers", "record_id = ?", arrayOf(recordId.toString()))
            recordId
        } else {
            // 直接落库（导入/旧调用方）也必须拿到非空会话 id，唯一索引才不会留空串。
            values.put("client_session_id", "local:" + UUID.randomUUID())
            // 用 insertOrThrow：insert() 会把 SQL 异常吞掉、返回 -1，交卷就会「静默半成功」
            db.insertOrThrow("records", null, values)
        }
        for (r in results) {
            val state = answerStates[r.question.id] ?: r.answerState
            val cv = ContentValues().apply {
                put("record_id", rid)
                put("question_id", r.question.id)
                put("user_answer", r.userAnswer)
                put("answer_json", state?.toEnvelopeJson()?.toString())
                put("earned", r.effectiveEarned)
                put("correct", if (r.correct) 1 else 0)
                put("partial", if (r.partial) 1 else 0)
                put("pending", if (r.pending) 1 else 0)
                put("pending_review", if (r.pendingReview) 1 else 0)
                put("grading_version", r.gradingVersion)
                put("grading_source", r.gradingSource)
                put("graded_at", r.gradedAt)
                put("comment", r.comment)
                if (r.question.type == QuestionType.SUBJECTIVE && r.pendingReview) {
                    put("review_status", ReviewStatus.PENDING_REVIEW.code)
                    putNull("self_earned")
                    putNull("rubric_scores_json")
                } else if (r.question.type == QuestionType.SUBJECTIVE && r.reviewStatus != null) {
                    put("review_status", r.reviewStatus)
                    if (r.selfEarned == null) putNull("self_earned") else put("self_earned", r.selfEarned)
                    if (r.rubricScoresJson == null) putNull("rubric_scores_json") else put("rubric_scores_json", r.rubricScoresJson)
                }
                put("updated_at", state?.updatedAt ?: System.currentTimeMillis())
            }
            db.insertOrThrow("record_answers", null, cv)
        }
        // 旧调用方没有开考计划：按交卷顺序补一份题集快照，报告与复习才有稳定位置。
        val planned = db.rawQuery(
            "SELECT COUNT(*) FROM session_items WHERE record_id = ?",
            arrayOf(rid.toString()),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        if (planned == 0) {
            insertSessionItems(
                db,
                rid,
                results.map { SessionItemSpec(questionId = it.question.id) },
                record.startedAt,
            )
        }
        // 会话题集是本机可用于复盘的最小快照；v21 迁移补建的旧题集仍保持 false。
        db.execSQL(
            "UPDATE records SET has_question_snapshot = 1 WHERE id = ?",
            arrayOf(rid),
        )
        db.execSQL(
            """UPDATE record_answers
               SET position = IFNULL((
                   SELECT si.position FROM session_items si
                   WHERE si.record_id = record_answers.record_id
                     AND si.question_id = record_answers.question_id
               ), position)
               WHERE record_id = ?""",
            arrayOf(rid.toString()),
        )
        // 交卷后一次性把记录与逐题结果排进变更队列
        val recordGid = ensureGid(db, "record", rid, "")
        appendChange(db, "record", rid, recordGid, "upsert", 0)
        results.forEach { r ->
            val qGid = ensureGid(db, "question", r.question.id, r.question.gid)
            appendChange(db, "record_answer", rid, qGid, "upsert", 0, refId = r.question.id)
            val outcome = com.lytree.qbank.engine.ReviewScheduler.outcomeOf(
                r.correct, r.partial, r.pending, r.pendingReview, r.userAnswer,
            )
            if (outcome != null) {
                insertReviewEvent(
                    db, rid, r.question.id, "result", outcome,
                    actionId = "", action = "result",
                    occurredAt = record.submittedAt.takeIf { it > 0L } ?: System.currentTimeMillis(),
                    payload = org.json.JSONObject(),
                )
            }
        }
        return rid
    }

    private fun recordExists(db: SQLiteDatabase, id: Long): Boolean =
        db.rawQuery("SELECT 1 FROM active_records WHERE id = ?", arrayOf(id.toString()))
            .use { it.moveToFirst() }

    /** 记录状态；记录不存在时返回空串（交卷时按「没交过」处理） */
    private fun recordStatus(db: SQLiteDatabase, id: Long): String =
        db.rawQuery("SELECT status FROM active_records WHERE id = ?", arrayOf(id.toString()))
            .use { if (it.moveToFirst()) it.getString(0).orEmpty() else "" }

    private fun recordValues(record: ExamRecord): ContentValues = ContentValues().apply {
        put("paper_id", record.paperId)
        put("name", record.name)
        put("mode", record.mode)
        // 答题范围（空串 = 整卷）：记录列表点回来续做时要靠它回到同一个范围
        put("scope", record.scope)
        put("started_at", record.startedAt)
        put("submitted_at", record.submittedAt)
        put("duration_sec", record.durationSec)
        put("total_count", record.totalCount)
        put("answered_count", record.answeredCount)
        put("correct_count", record.correctCount)
        put("partial_count", record.partialCount)
        put("score", record.score)
        put("full_score", record.fullScore)
        // 标记随记录留档（与 exam_progress.marked 同一种逗号串编码）
        put("marked", record.marked.joinToString(","))
        put("status", record.status.ifBlank { STATUS_DONE })
    }

    /**
     * 记录列表：**已交卷的、还没做完的都出**（需求：一进答题页就留痕）。
     *
     * 按记录 id 倒序，最新练的在最上面；未完成的点进去就能接着做。
     */
    fun listRecords(): List<ExamRecord> = queryRecords()

    /**
     * 分页取一页记录：从第 [offset] 条起取 [limit] 条（顺序同上，最新在前）。
     *
     * 记录只会越攒越多（每进一次答题页就落一条），全量读会一天天变慢；记录列表改成
     * 一页一页取，配 [countRecords] 判断还有没有下一页。
     */
    fun listRecords(limit: Int, offset: Int): List<ExamRecord> =
        queryRecords(limit = limit.coerceAtLeast(1), offset = offset.coerceAtLeast(0))

    /** 记录总条数：列表分页用来判断「到底了没有」 */
    fun countRecords(): Int = readableDatabase
        .rawQuery("SELECT COUNT(*) FROM active_records", null)
        .use { if (it.moveToFirst()) it.getInt(0) else 0 }

    /**
     * 学习概览：记录页顶部那一排指标。
     *
     * 全部用聚合查询现算，不落新表；日期按**本地时区**取，跨时区也不会把连续天数算错。
     * 空库 / 从未作答时返回全 0，界面照常显示。
     */
    fun studyOverview(today: java.time.LocalDate = java.time.LocalDate.now()): StudyOverview {
        val db = readableDatabase
        val done = db.rawQuery(
            "SELECT COUNT(*) FROM active_records WHERE status = 'done'", null
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }

        var answered = 0
        var correct = 0
        db.rawQuery(
            """SELECT COUNT(*), IFNULL(SUM(correct), 0) FROM active_answers
               WHERE IFNULL(TRIM(user_answer), '') <> ''""",
            null
        ).use {
            if (it.moveToFirst()) {
                answered = it.getInt(0)
                correct = it.getInt(1)
            }
        }

        val wrong = db.rawQuery(
            """SELECT COUNT(*) FROM question_review_state
               WHERE mastered = 0 AND suspended = 0 AND last_outcome IN ('wrong','partial')""",
            null
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }

        val favorites = db.rawQuery("SELECT COUNT(*) FROM favorites WHERE deleted_at = 0", null)
            .use { if (it.moveToFirst()) it.getInt(0) else 0 }

        var todayAnswered = 0
        var todayCorrect = 0
        var todayGraded = 0
        // 今日已练包含未交卷草稿；正确率只统计已交卷且已判分的答案，否则草稿会把
        // 分母抬高、却没有对应 correct 分子。待评题同样不进入正确率分母。
        db.rawQuery(
            """SELECT COUNT(*) FROM (
                   SELECT ra.record_id, ra.question_id
                   FROM active_answers ra JOIN active_records r ON r.id = ra.record_id
                   WHERE IFNULL(TRIM(ra.user_answer), '') <> ''
                     AND date(r.started_at / 1000, 'unixepoch', 'localtime') = date('now', 'localtime')
                   UNION
                   SELECT da.record_id, da.question_id
                   FROM draft_answers da JOIN active_records r ON r.id = da.record_id AND da.deleted_at = 0
                   WHERE IFNULL(TRIM(da.user_answer), '') <> ''
                     AND date(r.started_at / 1000, 'unixepoch', 'localtime') = date('now', 'localtime')
               )""",
            null,
        ).use { if (it.moveToFirst()) todayAnswered = it.getInt(0) }
        db.rawQuery(
            """SELECT COUNT(*), IFNULL(SUM(CASE WHEN ra.correct = 1 THEN 1 ELSE 0 END), 0)
               FROM active_answers ra JOIN active_records r ON r.id = ra.record_id
               WHERE IFNULL(TRIM(ra.user_answer), '') <> ''
                 AND IFNULL(ra.pending, 0) = 0 AND IFNULL(ra.pending_review, 0) = 0
                 AND date(r.started_at / 1000, 'unixepoch', 'localtime') = date('now', 'localtime')""",
            null,
        ).use { if (it.moveToFirst()) { todayGraded = it.getInt(0); todayCorrect = it.getInt(1) } }

        // 有记录的本地日期（新 → 旧），连续天数从今天或昨天往前数
        val days = db.rawQuery(
            """SELECT DISTINCT date(started_at / 1000, 'unixepoch', 'localtime') AS d
               FROM active_records WHERE started_at > 0 ORDER BY d DESC""",
            null
        ).use { c ->
            buildList {
                while (c.moveToNext()) {
                    c.getString(0)?.let { raw ->
                        runCatching { java.time.LocalDate.parse(raw) }.getOrNull()?.let(::add)
                    }
                }
            }
        }
        var cursor = when {
            days.firstOrNull() == today -> today
            days.firstOrNull() == today.minusDays(1) -> today.minusDays(1)
            else -> null
        }
        var streak = 0
        if (cursor != null) {
            for (d in days) {
                if (d == cursor) {
                    streak++
                    cursor = cursor.minusDays(1)
                } else if (d < cursor) {
                    break
                }
            }
        }

        return StudyOverview(
            doneSessions = done,
            answeredTotal = answered,
            correctRate = if (answered > 0) correct.toDouble() / answered else 0.0,
            wrongCount = wrong,
            favoriteCount = favorites,
            streakDays = streak,
            todayAnswered = todayAnswered,
            todayCorrect = todayCorrect,
            todayGraded = todayGraded,
        )
    }

    /** 按 id 取单条记录（不带逐题作答）：报告页 / 继续答题只用得上这一条，不必为此读全表 */
    fun recordById(id: Long): ExamRecord? =
        queryRecords(where = "r.id = ?", args = arrayOf(id.toString()), limit = 1).firstOrNull()

    private fun queryRecords(
        where: String? = null,
        args: Array<String>? = null,
        limit: Int? = null,
        offset: Int = 0
    ): List<ExamRecord> {
        val out = ArrayList<ExamRecord>()
        val filter = if (where.isNullOrBlank()) "" else " WHERE $where"
        // 不传 limit 就是整表（MCP / 备份这类确实要全量的调用方），传了才拼分页
        val page = if (limit == null) "" else " LIMIT $limit OFFSET $offset"
        readableDatabase.rawQuery(
            """SELECT r.id, r.paper_id, r.name, r.mode, r.started_at, r.submitted_at,
                      r.duration_sec, r.total_count, r.answered_count, r.correct_count,
                      r.partial_count, r.score, r.full_score, r.marked,
                      IFNULL(r.status, ''), IFNULL(p.name, ''), IFNULL(r.scope, ''),
                      IFNULL(r.client_session_id, ''), IFNULL(r.session_mode, ''),
                      IFNULL(r.source_type, ''), IFNULL(r.preset, ''), IFNULL(r.grading_status, ''),
                      IFNULL(r.grading_version, ''), IFNULL(r.grading_source, ''),
                      IFNULL(r.graded_at, 0), IFNULL(r.server_rev, 0),
                      IFNULL(r.has_question_snapshot, 0), IFNULL(r.content_fingerprint, ''),
                      IFNULL(r.gid, '')
               FROM active_records r LEFT JOIN papers p ON p.id = r.paper_id$filter
               ORDER BY r.id DESC$page""",
            args
        ).use { c ->
            while (c.moveToNext()) {
                out.add(
                    ExamRecord(
                        id = c.getLong(0), paperId = c.getLong(1), name = c.getString(2) ?: "",
                        mode = c.getString(3) ?: "", startedAt = c.getLong(4), submittedAt = c.getLong(5),
                        durationSec = c.getInt(6), totalCount = c.getInt(7), answeredCount = c.getInt(8),
                        correctCount = c.getInt(9), partialCount = c.getInt(10),
                        score = c.getDouble(11), fullScore = c.getDouble(12),
                        marked = parseIdTextSet(c.getString(13) ?: ""),
                        status = c.getString(14).orEmpty().ifBlank { STATUS_DONE },
                        paperName = c.getString(15) ?: "",
                        scope = c.getString(16) ?: "",
                        clientSessionId = c.getString(17).orEmpty(),
                        sessionMode = c.getString(18).orEmpty(),
                        sourceType = c.getString(19).orEmpty(),
                        preset = c.getString(20).orEmpty(),
                        gradingStatus = c.getString(21).orEmpty(),
                        gradingVersion = c.getString(22).orEmpty(),
                        gradingSource = c.getString(23).orEmpty(),
                        gradedAt = c.getLong(24),
                        serverRev = c.getInt(25),
                        hasQuestionSnapshot = c.getInt(26) != 0,
                        contentFingerprint = c.getString(27).orEmpty(),
                        gid = c.getString(28).orEmpty(),
                    )
                )
            }
        }
        return out
    }

    /** 按本次作答的原始顺序读取题面 */
    fun sessionQuestions(recordId: Long): List<Question> =
        readableDatabase.rawQuery(
            """SELECT q.* FROM session_questions q JOIN session_items si
                ON si.record_id = q.record_id AND si.question_id = q.id
                JOIN active_records r ON r.id = q.record_id WHERE q.record_id = ? ORDER BY si.position, si.id""",
            arrayOf(recordId.toString()),
        ).use { cursor -> buildList { while (cursor.moveToNext()) add(readQuestion(cursor)) } }

    /** 只比较本场已选题，停用或缺失的题继续使用原快照。 */
    fun pendingQuestionUpdates(recordId: Long, original: List<Question>): List<Question> {
        if (original.isEmpty() || !canWriteDraft(recordId)) return emptyList()
        val previous = original.associateBy { it.id }
        return readableDatabase.rawQuery(
            """SELECT q.* FROM session_items si JOIN questions q ON q.id = si.question_id
               WHERE si.record_id = ? AND q.disabled = 0 ORDER BY si.position, si.id""",
            arrayOf(recordId.toString()),
        ).use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    val current = readQuestion(cursor)
                    val old = previous[current.id] ?: continue
                    if (old.gid.isNotBlank() && old.gid != current.gid) continue
                    if (old.copy(gid = current.gid, disabled = false) != current) add(current)
                }
            }
        }
    }

    fun applyQuestionUpdates(recordId: Long, updates: List<Question>): Boolean {
        if (updates.isEmpty()) return false
        val db = writableDatabase
        db.beginTransaction()
        try {
            // 弹窗期间可能已经交卷，或题库再次更新。仅应用用户确认过的版本。
            if (pendingQuestionUpdates(recordId, sessionQuestions(recordId)) != updates) return false
            val recordGid = ensureGid(db, "record", recordId, "")
            for (q in updates) {
                setInitialSnapshot(db, recordId, q.id, q)
                val questionGid = ensureGid(db, "question", q.id, "")
                appendChange(db, "record_item", recordId, "$recordGid:$questionGid", "upsert", 0, refId = q.id)
            }
            db.execSQL("UPDATE records SET content_fingerprint = ? WHERE id = ?",
                arrayOf(sessionFingerprint(db, recordId), recordId))
            appendChange(db, "record", recordId, recordGid, "upsert", 0)
            db.setTransactionSuccessful()
            return true
        } finally {
            db.endTransaction()
        }
    }

    fun getRecord(id: Long, useSnapshot: Boolean = true): ExamRecord? {
        val base = recordById(id) ?: return null
        val frozen = if (useSnapshot) sessionQuestions(id).associateBy { it.id } else emptyMap()
        val locallyFrozen = useSnapshot && base.status == STATUS_DONE && base.submittedAt > 0L &&
            base.serverRev == 0 && base.hasQuestionSnapshot && base.contentFingerprint.isNotBlank() &&
            base.scope !in setOf("essay", "math-timed-v1") &&
            sessionHeader(id)?.sourceKey?.let { it !in setOf("private-paper", "math-timed-v1") } == true
        val results = ArrayList<com.lytree.qbank.data.model.AnswerResult>()
        readableDatabase.rawQuery(
            """SELECT q.*, ra.user_answer, ra.answer_json, ra.earned, ra.correct,
                      ra.review_status, ra.self_earned, ra.rubric_scores_json, ra.ai_suggestion_json,
                      IFNULL(ra.partial,0) AS partial,
                      IFNULL(ra.pending,0) AS pending,
                      IFNULL(ra.pending_review,0) AS pending_review,
                      IFNULL(ra.grading_version,'') AS grading_version,
                      IFNULL(ra.grading_source,'') AS grading_source,
                      IFNULL(ra.graded_at,0) AS graded_at,
                      IFNULL(ra.comment,'') AS comment,
                      IFNULL(ra.answer_rev,1) AS answer_rev,
                      IFNULL(ra.server_rev,0) AS server_rev,
                      IFNULL(ra.position,0) AS position
               FROM record_answers ra
               JOIN questions q ON q.id = ra.question_id
               WHERE ra.record_id = ? ORDER BY ra.position, q.id""",
            arrayOf(id.toString())
        ).use { c ->
            while (c.moveToNext()) {
                val q = frozen[c.getLong(c.getColumnIndexOrThrow("id"))] ?: readQuestion(c)
                val earned = c.getDouble(c.getColumnIndexOrThrow("earned"))
                val full = q.score
                val answerJsonColumn = c.getColumnIndex("answer_json")
                val answerState = if (answerJsonColumn >= 0 && !c.isNull(answerJsonColumn)) {
                    AnswerState.fromEnvelopeJson(c.getString(answerJsonColumn), q.id)
                } else {
                    null
                }
                val reviewColumn = c.getColumnIndex("review_status")
                val reviewStatus = if (reviewColumn >= 0 && !c.isNull(reviewColumn)) {
                    c.getString(reviewColumn)
                } else {
                    null
                }
                val selfColumn = c.getColumnIndex("self_earned")
                val selfEarned = if (selfColumn >= 0 && !c.isNull(selfColumn)) c.getDouble(selfColumn) else null
                val isSubjective = q.type == QuestionType.SUBJECTIVE
                val userAnswer = c.getString(c.getColumnIndexOrThrow("user_answer")).orEmpty()
                val storedPending = c.getInt(c.getColumnIndexOrThrow("pending")) != 0
                val pending = storedPending || !Judge.hasStandard(q)
                val storedPendingReview = c.getInt(c.getColumnIndexOrThrow("pending_review")) != 0
                val pendingReview = !pending && (
                    storedPendingReview || (
                        isSubjective &&
                            reviewStatus == ReviewStatus.PENDING_REVIEW.code &&
                            userAnswer.isNotBlank()
                        )
                    )
                val confirmed = reviewStatus == ReviewStatus.CONFIRMED.code && selfEarned != null
                val storedPartial = c.getInt(c.getColumnIndexOrThrow("partial")) != 0 ||
                    earned > 0.0 && earned < full
                results.add(
                    com.lytree.qbank.data.model.AnswerResult(
                        question = q,
                        userAnswer = c.getString(c.getColumnIndexOrThrow("user_answer")) ?: "",
                        // 已确认主观题以 self_earned 为准；历史记录仍读取原 earned。
                        earned = if (confirmed) selfEarned!! else earned,
                        full = full,
                        correct = if (confirmed) selfEarned == full && full > 0.0 else c.getInt(c.getColumnIndexOrThrow("correct")) == 1,
                        partial = if (confirmed) selfEarned!! > 0.0 && selfEarned < full else storedPartial,
                        pending = pending,
                        pendingReview = pendingReview,
                        selfEarned = selfEarned,
                        reviewStatus = reviewStatus,
                        rubricScoresJson = c.getColumnIndex("rubric_scores_json").takeIf { it >= 0 }
                            ?.let { c.getString(it) },
                        aiSuggestionJson = if (c.getColumnIndex("ai_suggestion_json") >= 0) {
                            c.getString(c.getColumnIndexOrThrow("ai_suggestion_json"))
                        } else {
                            null
                        },
                        answerState = answerState,
                        gradingVersion = c.getString(c.getColumnIndexOrThrow("grading_version")).orEmpty(),
                        gradingSource = c.getString(c.getColumnIndexOrThrow("grading_source")).orEmpty(),
                        gradedAt = c.getLong(c.getColumnIndexOrThrow("graded_at")),
                        comment = c.getString(c.getColumnIndexOrThrow("comment")).orEmpty(),
                        answerRev = c.getInt(c.getColumnIndexOrThrow("answer_rev")),
                        serverRev = c.getInt(c.getColumnIndexOrThrow("server_rev")),
                        position = c.getInt(c.getColumnIndexOrThrow("position")),
                        // A remote session_items trigger can populate from current bank content without
                        // per-item proof. Only locally completed, genuinely frozen rows qualify here.
                        verifiedFrozenQuestion = locallyFrozen && frozen.containsKey(q.id) &&
                            (q.type == QuestionType.FILL || (q.type == QuestionType.SUBJECTIVE && ResponseSpec.fromJson(q.responseJson)?.taskKind == TaskKind.TRANSLATION)),
                    )
                )
            }
        }
        return base.copy(results = results)
    }

    /** 导出/同步前读取记录 gid；空串时由 [ensureGid] 生成稳定 UUID。 */
    fun recordGid(recordId: Long): String = gidOf("record", recordId).orEmpty()

    /** 尚未交卷的记录可能没有 record_answers，导出时用草稿补齐，不改写正式成绩。 */
    fun recordDraftRows(recordId: Long): List<DraftAnswerRow> = loadDraftAnswers(recordId)

    // ---------------- Settings ----------------
    fun getPolicy(): Policy {
        val v = getSetting("policy") ?: return Policy.DEFAULT
        return try {
            val o = org.json.JSONObject(v)
            Policy(
                multiPartial = o.optBoolean("multiPartial", false),
                uncertainPartial = o.optBoolean("uncertainPartial", true),
                uncertainPartialRatio = o.optDouble("uncertainPartialRatio", 0.5),
                fillPartial = o.optBoolean("fillPartial", true),
                subjectivePartial = o.optBoolean("subjectivePartial", false),
                judgeLenient = o.optBoolean("judgeLenient", true),
                matchPartial = o.optBoolean("matchPartial", false),
                orderPartial = o.optBoolean("orderPartial", false)
            )
        } catch (_: Exception) {
            Policy.DEFAULT
        }
    }

    fun setPolicy(p: Policy) {
        val o = org.json.JSONObject().apply {
            put("multiPartial", p.multiPartial)
            put("uncertainPartial", p.uncertainPartial)
            put("uncertainPartialRatio", p.uncertainPartialRatio)
            put("fillPartial", p.fillPartial)
            put("subjectivePartial", p.subjectivePartial)
            put("judgeLenient", p.judgeLenient)
            put("matchPartial", p.matchPartial)
            put("orderPartial", p.orderPartial)
        }
        setSetting("policy", o.toString())
    }

    fun getSetting(key: String): String? {
        readableDatabase.rawQuery("SELECT value FROM settings WHERE key = ?", arrayOf(key))
            .use { c -> return if (c.moveToFirst()) c.getString(0) else null }
    }

    fun setSetting(key: String, value: String) {
        val cv = ContentValues().apply {
            put("key", key); put("value", value)
        }
        writableDatabase.insertWithOnConflict("settings", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    // ---------------- Ink（手写标注，跟随作答记录） ----------------

    /**
     * 读取一条记录里某个目标的笔迹。
     *
     * [kind] 见 [INK_KIND_QUESTION] / [INK_KIND_MATERIAL]；[targetId] 是题目 id
     * 或材料组首题 id。旧 `inks` 表不再读取——那份数据没有记录归属，无法安全迁移到某一轮练习。
     */
    fun getInk(recordId: Long, kind: String, targetId: Long): String? {
        if (recordId <= 0L || !recordExists(readableDatabase, recordId)) return null
        readableDatabase.rawQuery(
            "SELECT strokes FROM record_inks WHERE deleted_at = 0 AND record_id = ? AND kind = ? AND target_id = ?",
            arrayOf(recordId.toString(), kind, targetId.toString())
        ).use { c -> return if (c.moveToFirst()) c.getString(0) else null }
    }

    /**
     * 一次性读出某条记录的全部笔迹。
     *
     * 进答题页 / 切写画模式时用它在后台预取，绘制路径就只读内存缓存；
     * 按锚点逐个 [getInk] 会在开页时连查好几次库。
     */
    fun listInkForRecord(recordId: Long): List<InkRow> {
        if (recordId <= 0L || !recordExists(readableDatabase, recordId)) return emptyList()
        val out = ArrayList<InkRow>()
        readableDatabase.rawQuery(
            "SELECT kind, target_id, strokes FROM record_inks WHERE deleted_at = 0 AND record_id = ?",
            arrayOf(recordId.toString())
        ).use { c ->
            while (c.moveToNext()) {
                out.add(InkRow(c.getString(0) ?: "", c.getLong(1), c.getString(2) ?: ""))
            }
        }
        return out
    }

    /** `record_inks` 的一行：目标（题目 / 材料）+ 该目标最新的笔迹串 */
    data class InkRow(val kind: String, val targetId: Long, val strokes: String)

    /** 写入笔迹：同一记录、同一目标只有一份，后写的覆盖前一份（只保留最新批注） */
    fun setInk(recordId: Long, kind: String, targetId: Long, strokes: String) {
        if (recordId <= 0L) return
        val cv = ContentValues().apply {
            put("record_id", recordId)
            put("kind", kind)
            put("target_id", targetId)
            put("strokes", strokes)
            put("updated_at", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict(
            "record_inks", null, cv, SQLiteDatabase.CONFLICT_REPLACE
        )
    }

    /** 撤销到空白时标记删除。读取只认 deleted_at = 0，统计可见笔迹时也要使用相同条件。 */
    fun deleteInk(recordId: Long, kind: String, targetId: Long) {
        if (recordId <= 0L) return
        writableDatabase.softDelete(
            "record_inks", "record_id = ? AND kind = ? AND target_id = ?",
            arrayOf(recordId.toString(), kind, targetId.toString())
        )
    }

    // ---------------- Note（笔记） ----------------

    fun getNote(questionId: Long): String {
        readableDatabase.rawQuery(
            "SELECT note FROM notes WHERE question_id = ?", arrayOf(questionId.toString())
        ).use { c -> return if (c.moveToFirst()) c.getString(0) ?: "" else "" }
    }

    /** 笔记只记在安卓本地，不参与服务端同步。 */
    fun setNote(questionId: Long, note: String) {
        val cv = ContentValues().apply {
            put("question_id", questionId); put("note", note)
        }
        writableDatabase.insertWithOnConflict(
            "notes", null, cv, SQLiteDatabase.CONFLICT_REPLACE
        )
    }

    // ---------------- Favorite（收藏，跨会话持久） ----------------

    fun isFavorite(questionId: Long): Boolean {
        readableDatabase.rawQuery(
            "SELECT 1 FROM favorites WHERE deleted_at = 0 AND question_id = ?", arrayOf(questionId.toString())
        ).use { return it.moveToFirst() }
    }

    /** 收藏只记在安卓本地，不参与服务端同步。 */
    fun setFavorite(questionId: Long, fav: Boolean) {
        if (fav) {
            writableDatabase.insertWithOnConflict(
                "favorites", null,
                ContentValues().apply { put("question_id", questionId) },
                SQLiteDatabase.CONFLICT_REPLACE
            )
        } else {
            writableDatabase.softDelete("favorites", "question_id = ?", arrayOf(questionId.toString()))
        }
    }

    /** 全部收藏题 id（答题页按本卷题 id 过滤使用） */
    fun listFavoriteIds(): Set<Long> {
        val out = HashSet<Long>()
        readableDatabase.rawQuery("SELECT question_id FROM favorites WHERE deleted_at = 0", null).use { c ->
            while (c.moveToNext()) out.add(c.getLong(0))
        }
        return out
    }

    /** 已有有效作答的题目；空白答案和尚未交卷的草稿不算“已做过”。 */
    fun answeredQuestionIds(): Set<Long> {
        val out = HashSet<Long>()
        readableDatabase.rawQuery(
            """SELECT DISTINCT question_id FROM active_answers
               WHERE IFNULL(TRIM(user_answer), '') <> ''""",
            null,
        ).use { c ->
            while (c.moveToNext()) out.add(c.getLong(0))
        }
        return out
    }

    /** 清空全部收藏，返回删除条数；复习设置里的「清空全部收藏」用。 */
    fun clearFavorites(): Int = writableDatabase.softDelete("favorites", null, null)

    // ---------------- 服务端变更落到本地（不产生新的 change_log） ----------------

    fun questionIdOfGid(gid: String): Long? = localIdOf("question", gid)
    fun paperIdOfGid(gid: String): Long? = localIdOf("paper", gid)
    fun recordIdOfGid(gid: String): Long? = localIdOf("record", gid)

    /** 清掉不再上行的历史变更（收藏 / 笔记改为纯本地后，旧队列不能一直挂着）。 */
    fun purgePendingChanges(entities: Collection<String>) {
        if (entities.isEmpty()) return
        val filter = entities.joinToString(",") { "'${it.replace("'", "''")}'" }
        writableDatabase.execSQL("DELETE FROM change_log WHERE pushed = 0 AND entity IN ($filter)")
    }

    private data class RemoteRecordGrading(
        val serverRev: Int,
        val source: String,
        val version: String,
        val gradedAt: Long,
        val score: Double,
        val fullScore: Double,
        val status: String,
        val correct: Int,
        val partial: Int,
        val answered: Int,
    )

    /** 设备未下载原卷时也接收记录，题面由后续会话项或答案快照补齐。 */
    fun applyRemoteRecord(
        gid: String,
        paperGid: String,
        paperName: String,
        name: String,
        mode: String,
        status: String,
        scope: String,
        startedAt: Long,
        submittedAt: Long,
        durationSec: Int,
        score: Double,
        fullScore: Double,
        marked: String,
        clientSessionId: String = "",
        sessionMode: String = "",
        sourceType: String = "",
        preset: String = "",
        gradingStatus: String = "",
        paperKindSnapshot: String = "",
        profileSnapshot: String = "",
        contentFingerprint: String = "",
        settingsJson: String = "{}",
        selectionJson: String = "{}",
        lastPosition: Int = 0,
        lastSavedAt: Long = 0,
        rev: Int = 0,
        gradingVersion: String = "",
        gradingSource: String = "",
        gradedAt: Long = 0,
    ): Boolean {
        if (gid.isBlank()) return false
        if (readableDatabase.rawQuery("SELECT 1 FROM record_tombstones WHERE record_gid = ?", arrayOf(gid))
                .use { it.moveToFirst() }) return false
        val paperId = localIdOf("paper", paperGid) ?: 0L
        val db = writableDatabase
        val existing = localIdOf("record", gid)
        val old = existing?.let { id ->
            db.rawQuery(
                """SELECT IFNULL(server_rev,0), IFNULL(grading_source,''),
                          IFNULL(grading_version,''), IFNULL(graded_at,0), IFNULL(score,0),
                          IFNULL(full_score,0), IFNULL(grading_status,''), IFNULL(correct_count,0),
                          IFNULL(partial_count,0), IFNULL(answered_count,0)
                   FROM records WHERE id = ?""",
                arrayOf(id.toString()),
            ).use { c ->
                if (!c.moveToFirst()) null else RemoteRecordGrading(
                    serverRev = c.getInt(0), source = c.getString(1).orEmpty(),
                    version = c.getString(2).orEmpty(), gradedAt = c.getLong(3),
                    score = c.getDouble(4), fullScore = c.getDouble(5),
                    status = c.getString(6).orEmpty(), correct = c.getInt(7),
                    partial = c.getInt(8), answered = c.getInt(9),
                )
            }
        }
        val oldServerRev = old?.serverRev ?: 0
        // 同一 rev 的重复拉取直接幂等返回，不用旧 payload 重算统计或覆盖新草稿头。
        if (existing != null && rev > 0 && rev <= oldServerRev) return true
        val source = gradingSource.ifBlank { old?.source.orEmpty() }
        val dirtyConfirmed = existing != null && db.rawQuery(
            """SELECT 1 FROM record_answers WHERE record_id = ?
               AND IFNULL(answer_rev,1) > MAX(IFNULL(server_rev,0),IFNULL((SELECT CAST(value AS INTEGER) FROM sync_state WHERE key='recordAnswerAck:'||record_answers.record_id||':'||record_answers.question_id),0))
               AND IFNULL(review_status,'')='confirmed' LIMIT 1""", arrayOf(existing.toString())
        ).use { it.moveToFirst() }
        if(dirtyConfirmed) return false // Keep both entity and transport baseline unchanged.
        val protectScore = old != null && (dirtyConfirmed ||
            rev <= oldServerRev && isProtectedGradingSource(source))
        val values = ContentValues().apply {
            put("paper_id", paperId)
            put("name", name.ifBlank { paperName.ifBlank { "答题记录" } })
            put("mode", mode)
            put("scope", scope)
            put("started_at", startedAt)
            put("submitted_at", submittedAt)
            put("duration_sec", durationSec)
            put("score", score)
            put("full_score", fullScore)
            put("marked", marked)
            put("status", status.ifBlank { STATUS_DONE })
            put("gid", gid)
            if (clientSessionId.isNotBlank()) put("client_session_id", clientSessionId)
            if (sessionMode.isNotBlank()) put("session_mode", sessionMode)
            if (sourceType.isNotBlank()) put("source_type", sourceType)
            if (preset.isNotBlank()) put("preset", preset)
            if (gradingStatus.isNotBlank()) put("grading_status", gradingStatus)
            if (paperKindSnapshot.isNotBlank()) put("paper_kind_snapshot", paperKindSnapshot)
            if (profileSnapshot.isNotBlank()) put("profile_snapshot", profileSnapshot)
            if (contentFingerprint.isNotBlank()) put("content_fingerprint", contentFingerprint)
            if (settingsJson.isNotBlank()) put("settings_json", settingsJson)
            if (selectionJson.isNotBlank()) put("selection_json", selectionJson)
            put("last_position", lastPosition.coerceAtLeast(0))
            if (lastSavedAt > 0) put("last_saved_at", lastSavedAt)
            if (rev > 0) put("server_rev", rev)
            if (gradingVersion.isNotBlank()) put("grading_version", gradingVersion)
            if (gradingSource.isNotBlank()) put("grading_source", gradingSource)
            if (gradedAt > 0) put("graded_at", gradedAt)
        }
        if (protectScore) {
            checkNotNull(old)
            if (dirtyConfirmed) values.put("server_rev", oldServerRev)
            values.put("score", old.score)
            values.put("full_score", old.fullScore)
            values.put("grading_status", old.status)
            values.put("correct_count", old.correct)
            values.put("partial_count", old.partial)
            values.put("answered_count", old.answered)
            values.put("grading_version", old.version)
            values.put("grading_source", old.source)
            values.put("graded_at", old.gradedAt)
        }
        val rid = if (existing != null) {
            db.update("records", values, "id = ?", arrayOf(existing.toString()))
            existing
        } else {
            db.insert("records", null, values)
        }
        if (rid <= 0) return false
        rememberGid(db, "record", rid, gid)
        return true
    }

    private fun isProtectedGradingSource(source: String?): Boolean =
        source == "server_auto" || source == "server_confirmed" || source == "human"

    /**
     * 服务端逐题结果合并落库；题目或记录没有映射时跳过（等下次全量下载补映射）。
     *
     * 已存在的本地行保留非空原始作答与 answer_json：评分下行只能更新分数 / 状态 / 元数据，
     * 不能把另一台设备的旧答案或空答案覆盖到本机。高 rev 的服务端评分还会拒绝旧修订。
     */
    fun applyRemoteRecordAnswer(
        recordGid: String,
        questionGid: String,
        userAnswer: String? = null,
        earned: Double? = null,
        full: Double? = null,
        correct: Boolean? = null,
        pending: Boolean? = null,
        pendingReview: Boolean? = null,
        reviewStatus: String? = null,
        selfEarned: Double? = null,
        rubricScoresJson: String? = null,
        aiSuggestionJson: String? = null,
        answerStateJson: String? = null,
        updatedAt: Long = 0,
        partial: Boolean? = null,
        rev: Int = 0,
        position: Int = -1,
        gradingVersion: String? = null,
        gradingSource: String? = null,
        gradedAt: Long? = null,
        comment: String? = null,
        selfEarnedProvided: Boolean = true,
        snapshot: Question? = null,
        confirmedLocalRev: Int? = null,
    ): Boolean {
        val rid = localIdOf("record", recordGid) ?: return false
        if (snapshot != null && !applyRemoteRecordItem(recordGid, questionGid, position,
                "", "", "", "", "", snapshot, onlyIfMissing = true)) return false
        val qid = localIdOf("question", questionGid) ?: return false
        val db = writableDatabase
        db.beginTransaction()
        try {
            val old = db.rawQuery(
                """SELECT IFNULL(user_answer,''), IFNULL(answer_json,''), IFNULL(server_rev,0),
                          IFNULL(grading_source,''), IFNULL(review_status,''), IFNULL(answer_rev,1), self_earned
                   FROM record_answers WHERE record_id = ? AND question_id = ?""",
                arrayOf(rid.toString(), qid.toString()),
            ).use { c ->
                if (!c.moveToFirst()) null else RemoteAnswerMerge(
                    userAnswer = c.getString(0).orEmpty(),
                    answerState = c.getString(1).orEmpty(),
                    serverRev = c.getInt(2),
                    gradingSource = c.getString(3).orEmpty(),
                    reviewStatus = c.getString(4).orEmpty(),
                    answerRev = c.getInt(5), selfEarned = if(c.isNull(6)) null else c.getDouble(6),
                )
            }
            if (confirmedLocalRev != null && old?.answerRev != confirmedLocalRev && (old == null || rev > old.serverRev)) {
                // Local answer/grade changed after the user approved the center revision.
                return false
            }
            if (old != null && rev > 0 && rev <= old.serverRev) {
                db.setTransactionSuccessful()
                return true
            }
            val explicitConfirmation = confirmedLocalRev != null && old?.answerRev == confirmedLocalRev &&
                reviewStatus == ReviewStatus.CONFIRMED.code && selfEarned != null && rev > (old?.serverRev ?: 0)
            val dirty = old != null && hasUnsyncedAnswerRevision(rid,qid,old.answerRev,old.serverRev)
            val previouslyConfirmed = old?.reviewStatus == ReviewStatus.CONFIRMED.code
            // A late auto/AI report cannot withdraw a confirmed score. A dirty local
            // revision keeps its old center baseline so the next submit can get 409.
            // Clean server_auto/pending rows can accept a newer valid report.
            if (old != null && !explicitConfirmation && (dirty ||
                    previouslyConfirmed && (reviewStatus != ReviewStatus.CONFIRMED.code || selfEarned == null ||
                        gradingSource !in setOf("human","server_confirmed","local_confirmed") && old.selfEarned != selfEarned))) {
                return false
            }

            val values = ContentValues()
            if (old == null) {
                values.put("record_id", rid)
                values.put("question_id", qid)
                values.put("user_answer", userAnswer.orEmpty())
                values.put("answer_json", answerStateJson)
            } else {
                if (old.userAnswer.isBlank() && !userAnswer.isNullOrBlank()) {
                    values.put("user_answer", userAnswer)
                }
                if (old.answerState.isBlank() && !answerStateJson.isNullOrBlank()) {
                    values.put("answer_json", answerStateJson)
                }
            }
            if (position >= 0) values.put("position", position)
            if (rev > 0) {
                values.put("server_rev", rev)
                values.put("answer_rev", maxOf(old?.answerRev ?: 1, rev))
            }
            if (updatedAt > 0) values.put("updated_at", updatedAt)
            // Only a newer valid clean or explicitly confirmed center revision reaches these fields.
            run {
                earned?.let { values.put("earned", it) }
                full?.let { values.put("full", it) }
                correct?.let { values.put("correct", if (it) 1 else 0) }
                partial?.let { values.put("partial", if (it) 1 else 0) }
                pending?.let { values.put("pending", if (it) 1 else 0) }
                pendingReview?.let { values.put("pending_review", if (it) 1 else 0) }
                reviewStatus?.let { values.put("review_status", it.ifBlank { null }) }
                if (selfEarnedProvided) {
                    if (selfEarned == null) values.putNull("self_earned")
                    else if (selfEarned.isFinite() && selfEarned >= 0 &&
                        (full == null || selfEarned <= full)) values.put("self_earned", selfEarned)
                }
                rubricScoresJson?.let { values.put("rubric_scores_json", it) }
                aiSuggestionJson?.let { values.put("ai_suggestion_json", it) }
                gradingVersion?.let { values.put("grading_version", it) }
                gradingSource?.let { values.put("grading_source", it) }
                gradedAt?.let { values.put("graded_at", it) }
                comment?.let { values.put("comment", it) }
            }
            if (old == null) {
                // 新行允许所有可选列走数据库默认值；CONFLICT_IGNORE 防止并发重复插入。
                db.insertWithOnConflict(
                    "record_answers", null, values, SQLiteDatabase.CONFLICT_IGNORE,
                )
            } else if (values.size() > 0) {
                db.update(
                    "record_answers", values,
                    "record_id = ? AND question_id = ?",
                    arrayOf(rid.toString(), qid.toString()),
                )
            }
            if(rev > 0) acknowledgeRecordAnswer(rid,qid,maxOf(old?.answerRev ?: 1,rev))
            // 服务端记录头随后/先前提供总分；这里只回算题数，不把待评/缺答案计入对错。
            db.execSQL(
                """UPDATE records SET
                     total_count = (SELECT COUNT(*) FROM record_answers WHERE record_id = records.id),
                     answered_count = (SELECT COUNT(*) FROM record_answers
                                       WHERE record_id = records.id
                                         AND IFNULL(pending,0) = 0
                                         AND (IFNULL(TRIM(user_answer),'') <> '' OR (IFNULL(pending_review,0)=1 AND grading_version='private-pages-review-v1') OR (review_status='confirmed' AND self_earned IS NOT NULL))),
                     correct_count = (SELECT COUNT(*) FROM record_answers
                                       WHERE record_id = records.id AND correct = 1
                                         AND IFNULL(pending,0) = 0
                                         AND IFNULL(pending_review,0) = 0),
                     partial_count = (SELECT COUNT(*) FROM record_answers
                                       WHERE record_id = records.id AND IFNULL(partial,0) = 1
                                         AND correct = 0 AND IFNULL(pending,0) = 0
                                         AND IFNULL(pending_review,0) = 0)
                   WHERE id = ?""",
                arrayOf<Any>(rid)
            )
            db.setTransactionSuccessful()
            return true
        } finally {
            db.endTransaction()
        }
    }


    /** Mirror the freshly read center total only when every local answer still matches its
     * authoritative revision and score. No outgoing writes or regrading of old content. */
    fun mirrorRemoteGradingHeader(recordId: Long, header: JSONObject): Boolean {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val record = getRecord(recordId) ?: return false
            if (!record.isDone || record.gid != header.optString("gid") || header.optString("status") != "done") return false
            val rev = header.optInt("rev")
            val score = header.optDouble("score", Double.NaN)
            val full = header.optDouble("fullScore", Double.NaN)
            val items = header.optJSONArray("answers") ?: return false
            if (!(rev >= record.serverRev && rev > 0 && score.isFinite() && full.isFinite() &&
                    score >= 0 && score <= full && items.length() == record.results.size)) return false
            val local = record.results.associateBy { it.question.gid }
            val seen = mutableSetOf<String>()
            var answered = 0
            for (i in 0 until items.length()) {
                val row = items.optJSONObject(i) ?: return false
                val gid = row.optString("questionGid")
                val r = local[gid] ?: return false
                if (!seen.add(gid) || r.serverRev != row.optInt("rev") ||
                    hasUnsyncedAnswerRevision(recordId,r.question.id,r.answerRev,r.serverRev) || r.earned != row.optDouble("earned", Double.NaN) ||
                    r.selfEarned != (row.opt("selfEarned") as? Number)?.toDouble() ||
                    r.pending != row.optBoolean("pending") || r.pendingReview != row.optBoolean("pendingReview")) return false
                if (!r.pending && (r.userAnswer.isNotBlank() || row.optInt("privatePageCount") > 0)) answered++
            }
            db.update("records", ContentValues().apply {
                put("score", score); put("full_score", full)
                put("grading_status", header.optString("gradingStatus"))
                put("grading_source", header.optString("gradingSource"))
                put("grading_version", header.optString("gradingVersion"))
                put("graded_at", header.optLong("gradedAt"))
                put("server_rev", rev)
                put("answered_count", answered)
            }, "id = ?", arrayOf(recordId.toString()))
            db.setTransactionSuccessful()
            return true
        } finally { db.endTransaction() }
    }

    private data class RemoteAnswerMerge(
        val userAnswer: String,
        val answerState: String,
        val serverRev: Int,
        val gradingSource: String,
        val reviewStatus: String,
        val answerRev: Int,
        val selfEarned: Double?,
    )

    /** 内容类变更只更新已有本地行；新内容留给「下载题库」全量补齐。 */
    fun applyRemoteQuestion(
        gid: String, stem: String?, answer: String?, analysis: String?, knowledge: String?,
        disabled: Boolean?, rev: Int,
    ): Boolean {
        val qid = localIdOf("question", gid) ?: return false
        val values = ContentValues()
        stem?.let { values.put("stem", it) }
        answer?.let { values.put("answer", it) }
        analysis?.let { values.put("analysis", it) }
        knowledge?.let { values.put("knowledge", it) }
        disabled?.let { values.put("disabled", if (it) 1 else 0) }
        if (values.size() > 0) writableDatabase.update("questions", values, "id = ?", arrayOf(qid.toString()))
        setSyncRev("question", gid, rev)
        return true
    }

    fun applyRemoteContentDeletion(entity: String, gid: String): Boolean {
        val id = localIdOf(entity, gid) ?: return false
        val db = writableDatabase
        val args = arrayOf(id.toString())
        return when (entity) {
            "set" -> db.softDelete("paper_sets", "id = ?", args) > 0
            "paper" -> db.update("papers", ContentValues().apply {
                put("deleted_at", System.currentTimeMillis())
                put("disabled", 1)
            }, "id = ?", args) > 0
            else -> false
        }
    }

    fun applyRemotePaper(
        gid: String,
        name: String?,
        disabled: Boolean?,
        rev: Int,
        sourceKind: String? = null,
        examYear: String? = null,
        examRegion: String? = null,
    ): Boolean {
        val pid = localIdOf("paper", gid) ?: return false
        val values = ContentValues()
        name?.takeIf { it.isNotBlank() }?.let { values.put("name", it) }
        disabled?.let { values.put("disabled", if (it) 1 else 0) }
        sourceKind?.let { values.put("source_kind", PaperKind.parse(it).code) }
        examYear?.let { values.put("exam_year", it.trim()) }
        examRegion?.let { values.put("exam_region", it.trim()) }
        if (values.size() > 0) writableDatabase.update("papers", values, "id = ?", arrayOf(pid.toString()))
        setSyncRev("paper", gid, rev)
        return true
    }

    fun applyRemoteSet(
        gid: String,
        title: String?,
        archived: Boolean?,
        parentGid: String? = null,
        rev: Int,
    ): Boolean {
        val sid = localIdOf("set", gid) ?: return false
        val values = ContentValues()
        title?.takeIf { it.isNotBlank() }?.let { values.put("title", it) }
        archived?.let { values.put("archived", if (it) 1 else 0) }
        parentGid?.let { parent ->
            // 空串 = 挪回顶层；父行还没同步下来时保持原值，等目录刷新再纠正。
            if (parent.isBlank()) values.put("parent_id", 0)
            else localIdOf("set", parent)?.let { values.put("parent_id", it) }
        }
        if (values.size() > 0) writableDatabase.update("paper_sets", values, "id = ?", arrayOf(sid.toString()))
        setSyncRev("set", gid, rev)
        return true
    }

    // ---------------- Task 10：会话 / 草稿 / 复习事件跨端 ----------------

    /** 服务端已经有同一 clientSessionId 的记录时，把本地记录改成服务端 gid，后续逐题结果才能挂上。 */
    fun remapRecordGid(recordId: Long, gid: String) {
        if (recordId <= 0L || gid.isBlank()) return
        val db = writableDatabase
        db.update("records", ContentValues().apply { put("gid", gid) }, "id = ?", arrayOf(recordId.toString()))
        rememberGid(db, "record", recordId, gid)
    }

    /** 上行载荷：复习事件按本地自增 id 取；返回 null 表示行已不在。 */
    fun reviewEventJson(id: Long): JSONObject? {
        readableDatabase.rawQuery(
            """SELECT dedupe_key, event_type, record_gid, question_gid,
                      IFNULL(record_answer_rev, 0), IFNULL(outcome, ''),
                      IFNULL(occurred_at, 0), IFNULL(account_seq, 0), IFNULL(payload_json, '{}')
               FROM review_events WHERE id = ?""",
            arrayOf(id.toString()),
        ).use { c ->
            if (!c.moveToFirst()) return null
            val dedupe = c.getString(0).orEmpty()
            if (dedupe.isBlank()) return null
            val eventType = c.getString(1).orEmpty()
            val payloadText = c.getString(8).orEmpty().ifBlank { "{}" }
            val payload = runCatching { JSONObject(payloadText) }.getOrElse { JSONObject() }
            val body = JSONObject(payload.toString())
                .put("eventId", dedupe)
                .put("dedupeKey", dedupe)
                .put("eventType", eventType)
                .put("outcome", c.getString(5).orEmpty().ifBlank { "skipped" })
                .put("recordGid", c.getString(2).orEmpty())
                .put("questionGid", c.getString(3).orEmpty())
                .put("occurredAt", c.getLong(6))
                .put("deviceId", "")
            val rev = c.getInt(4)
            if (eventType == "result") body.put("recordAnswerRev", rev.coerceAtLeast(1))
            if (eventType == "manual_override") {
                // actionId 自身可能含冒号（UUID:master），只能去掉固定的前三段前缀。
                val prefix = "manual:${c.getString(2).orEmpty()}:${c.getString(3).orEmpty()}:"
                val actionId = dedupe.removePrefix(prefix)
                if (actionId.isNotBlank() && actionId != dedupe) body.put("actionId", actionId)
            }
            return body
        }
    }

    /** 上行载荷：删除墓碑。 */
    fun tombstoneJson(recordGid: String): JSONObject? {
        readableDatabase.rawQuery(
            "SELECT client_session_id, IFNULL(deleted_at, 0) FROM record_tombstones WHERE record_gid = ?",
            arrayOf(recordGid),
        ).use { c ->
            if (!c.moveToFirst()) return null
            return JSONObject()
                .put("recordGid", recordGid)
                .put("clientSessionId", c.getString(0).orEmpty())
                .put("deletedAt", c.getLong(1))
        }
    }

    /** 会话题集上行载荷：来源快照尽量带上，服务端只存不判分。 */
    fun recordItemJson(recordId: Long, questionId: Long): JSONObject? {
        val recordGid = gidOf("record", recordId) ?: return null
        val questionGid = gidOf("question", questionId) ?: return null
        if (recordGid.isBlank() || questionGid.isBlank()) return null
        val item = listSessionItems(recordId).firstOrNull { it.questionId == questionId } ?: return null
        val body = JSONObject()
            .put("recordGid", recordGid)
            .put("questionGid", questionGid)
            .put("position", item.position)
            .put("sourcePaperNameSnapshot", dbPaperName(item.sourcePaperId))
            .put("sourcePaperKindSnapshot", item.paperKindSnapshot)
            .put("sourceProfileSnapshot", item.profileSnapshot)
        val evidence=privateFrozenEvidence(recordId,questionId)
        val selection=runCatching{JSONObject(sessionHeader(recordId)?.selectionJson?:"{}")}.getOrNull()
        val v2=selection?.optInt("privateSnapshotVersion")==PrivateQuestionEvidence.VERSION
        if(!v2&&(evidence!=null||selection?.has("privateSnapshotVersion")==true))return null
        readableDatabase.rawQuery("SELECT * FROM session_questions WHERE record_id = ? AND id = ?",
            arrayOf(recordId.toString(), questionId.toString())).use { c ->
            if (c.moveToFirst()) {
                val snapshot=questionSnapshot(readQuestion(c))
                if(v2) {
                    if(evidence==null || evidence.record!=recordGid || evidence.download.question!=questionGid ||
                        evidence.position!=item.position || evidence.download.paper!=gidOf("paper",item.sourcePaperId) ||
                        evidence.localHash!=PrivateQuestionEvidence.hash(snapshot.toString()))return null
                    val raw=JSONObject(evidence.download.snapshot)
                    body.put("questionSnapshot",raw).put("privateSnapshotVersion",PrivateQuestionEvidence.VERSION)
                        .put("sourceScopeKey","private-paper").put("sourceQuestionRev",evidence.download.revision)
                        .put("sourceSubjectSnapshot",raw.optString("subject"))
                        .put("contentFingerprint",evidence.canonical.ifBlank{PrivateQuestionEvidence.hash(raw.toString())})
                } else {
                    body.put("questionSnapshot",snapshot)
                    if(recordById(recordId)?.scope=="private-paper") body.put("contentFingerprint",com.lytree.qbank.data.ai.AiSuggestion.answerFingerprint(snapshot.toString()))
                }
            } else if(v2)return null
        }
        val sourcePaperGid = if (item.sourcePaperId > 0) gidOf("paper", item.sourcePaperId).orEmpty() else ""
        if (sourcePaperGid.isNotBlank()) body.put("sourcePaperGid", sourcePaperGid)
        return body
    }

    fun questionSnapshot(q: Question): org.json.JSONObject = org.json.JSONObject()
        .put("type", q.type.code).put("stem", q.stem).put("material", q.material)
        .put("options", org.json.JSONArray(q.optionsJson())).put("answer", q.answer)
        .put("analysis", q.analysis).put("knowledge", q.knowledge).put("score", q.score)
        .put("subject", q.subject).put("keywords", q.keywords).put("optionLayout", q.optionLayout)
        .put("responseJson", q.responseJson).put("gradingJson", q.gradingJson)

    private fun dbPaperName(paperId: Long): String =
        if (paperId <= 0) "" else rawPaperName(paperId)

    private fun rawPaperName(paperId: Long): String =
        readableDatabase.rawQuery("SELECT IFNULL(name, '') FROM papers WHERE id = ?", arrayOf(paperId.toString()))
            .use { if (it.moveToFirst()) it.getString(0).orEmpty() else "" }

    /** 跨端草稿：不同题独立合并；同一题本地有新输入时保留本地，等下次上行。 */
    fun applyRemoteDraftAnswer(
        recordGid: String,
        questionGid: String,
        answerJson: String,
        marked: Boolean,
        spentSec: Int,
        rev: Int,
        updatedAt: Long,
    ): Boolean {
        val rid = localIdOf("record", recordGid) ?: return false
        val qid = localIdOf("question", questionGid) ?: return false
        val db = writableDatabase
        val local = db.rawQuery(
            """SELECT IFNULL(dirty, 0), IFNULL(client_updated_at, 0), IFNULL(user_answer, '')
               FROM draft_answers WHERE deleted_at = 0 AND record_id = ? AND question_id = ?""",
            arrayOf(rid.toString(), qid.toString()),
        ).use { c ->
            if (!c.moveToFirst()) null else Triple(c.getInt(0) != 0, c.getLong(1), c.getString(2).orEmpty())
        }
        // 本机有未上行草稿时一律保留本机：跨设备冲突的确定性策略是「本机优先」，
        // 下一次 push 用服务端 rev 作基线覆盖云端；Web 端仍提供逐题「本机 / 云端」选择。
        // 不能按时间戳比较——两端时钟不一致时会把用户刚输入的答案换掉。
        if (local != null && local.first) return true
        db.insertWithOnConflict(
            "draft_answers", null,
            ContentValues().apply {
                put("record_id", rid)
                put("question_id", qid)
                put("answer_json", answerJson.ifBlank { "{}" })
                put("user_answer", local?.third.orEmpty())
                put("marked", if (marked) 1 else 0)
                put("spent_sec", spentSec.coerceAtLeast(0))
                put("sync_rev", rev)
                put("dirty", 0)
                put("client_updated_at", updatedAt)
                put("updated_at", System.currentTimeMillis())
                put("device_id", "")
            },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
        setSyncRev("draft_answer", "$recordGid:$questionGid", rev)
        return true
    }

    private fun setInitialSnapshot(db: SQLiteDatabase, rid: Long, qid: Long, question: Question) {
        db.update("session_questions", questionValues(question.copy(disabled = false)),
            "record_id = ? AND id = ?", arrayOf(rid.toString(), qid.toString()))
    }

    /** 新设备没有下载过原卷时，用同步快照建立仅供历史引用的题目。 */
    fun applyRemoteRecordItem(
        recordGid: String,
        questionGid: String,
        position: Int,
        sourcePaperGid: String,
        sourcePaperName: String,
        sourceSubject: String,
        sourceProfile: String,
        sourcePaperKind: String,
        snapshot: Question? = null,
        onlyIfMissing: Boolean = false,
    ): Boolean {
        val rid = localIdOf("record", recordGid) ?: return false
        val db = writableDatabase
        if (!recordExists(db, rid)) return false
        val qid = localIdOf("question", questionGid) ?: run {
            val q = snapshot ?: return false
            val id = db.insertOrThrow("questions", null, questionValues(q.copy(gid = questionGid, disabled = true)))
            rememberGid(db, "question", id, questionGid)
            id
        }
        val sourcePaperId = if (sourcePaperGid.isBlank()) 0L else localIdOf("paper", sourcePaperGid) ?: 0L
        val values = ContentValues().apply {
            put("record_id", rid)
            put("position", position.coerceAtLeast(0))
            put("question_id", qid)
            put("source_paper_id", sourcePaperId)
            put("source_kind", "other")
            put("paper_kind_snapshot", sourcePaperKind)
            put("profile_snapshot", sourceProfile)
            put("record_gid", recordGid)
            put("question_gid", questionGid)
            put("created_at", System.currentTimeMillis())
        }
        val existing = db.rawQuery(
            "SELECT id FROM session_items WHERE record_id = ? AND question_id = ?",
            arrayOf(rid.toString(), qid.toString()),
        ).use { if (it.moveToFirst()) it.getLong(0) else 0L }
        if (existing > 0) {
            if (!onlyIfMissing) db.update("session_items", values, "id = ?", arrayOf(existing.toString()))
        } else {
            db.beginTransaction()
            try {
                val inserted = db.insertWithOnConflict("session_items", null, values, SQLiteDatabase.CONFLICT_IGNORE)
                if (inserted > 0 && snapshot != null) {
                    setInitialSnapshot(db, rid, qid, snapshot.copy(gid = questionGid))
                    db.execSQL("UPDATE records SET has_question_snapshot = 1 WHERE id = ?", arrayOf<Any>(rid))
                }
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
        }
        return true
    }

    /** 跨端复习事件：dedupe_key 幂等，落库后按该题重放投影。 */
    fun applyRemoteReviewEvent(
        eventId: String,
        dedupeKey: String,
        eventType: String,
        outcome: String,
        recordGid: String,
        questionGid: String,
        recordAnswerRev: Int,
        occurredAt: Long,
        accountSeq: Long,
        payloadJson: String,
    ): Boolean {
        if (dedupeKey.isBlank() || questionGid.isBlank()) return false
        val db = writableDatabase
        val inserted = db.insertWithOnConflict(
            "review_events", null,
            ContentValues().apply {
                put("dedupe_key", dedupeKey)
                put("event_type", eventType)
                put("record_gid", recordGid)
                put("question_gid", questionGid)
                put("record_answer_rev", recordAnswerRev)
                put("outcome", outcome)
                put("occurred_at", occurredAt)
                put("account_seq", accountSeq)
                put("payload_json", payloadJson.ifBlank { "{}" })
                put("pushed", 1)
                put("created_at", System.currentTimeMillis())
            },
            SQLiteDatabase.CONFLICT_IGNORE,
        )
        if (inserted <= 0) return true
        rebuildReviewState(db, questionGid)
        return true
    }

    /** 跨端复习偏好：服务端已按账号合并，直接覆盖本地。 */
    fun applyRemoteReviewPreference(key: String, value: String): Boolean {
        if (key.isBlank()) return false
        writableDatabase.insertWithOnConflict(
            "review_preferences", null,
            ContentValues().apply {
                put("account_key", "local")
                put("key", key)
                put("value", value)
            },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
        return true
    }

    /** 另一台设备删除记录：本地静默删除，不再生成墓碑或上行变更。 */
    fun applyRemoteRecordTombstone(recordGid: String): Boolean {
        val rid = localIdOf("record", recordGid)
        writableDatabase.insertWithOnConflict(
            "record_tombstones", null,
            ContentValues().apply {
                put("record_gid", recordGid)
                put("client_session_id", "")
                put("deleted_at", System.currentTimeMillis())
                put("pushed", 1)
            },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
        if (rid == null) return true
        writableDatabase.execSQL("UPDATE records SET deleted_at = ? WHERE id = ?", arrayOf<Any>(System.currentTimeMillis(), rid))
        return true
    }

    // ---------------- ExamProgress（答题进度，中途退出可续做） ----------------

    /**
     * 某份试卷某个范围的未交卷进度；无进度或进度为空时返回 null。
     *
     * [scope] 为空串 = 整卷；分模块答题时每个范围各存一份（见 [com.lytree.qbank.data.model.ExamScope]）。
     */
    fun getProgress(paperId: Long, scope: String = ""): ExamProgress? {
        readableDatabase.rawQuery(
            "SELECT answers, marked, elapsed_sec FROM exam_progress WHERE deleted_at = 0 AND paper_id = ? AND scope = ?",
            arrayOf(paperId.toString(), scope)
        ).use { c ->
            if (!c.moveToFirst()) return null
            val decoded = decodeAnswerProgress(c.getString(0) ?: "")
            val specs = listQuestions(paperId, includeDisabled = true).associate { question ->
                question.id to ResponseSpec.fromJson(question.responseJson)
            }
            val validStates = decoded.states.filterValues { state ->
                val expected = specs[state.questionId]?.expectedCount ?: 0
                val actual = when (val payload = state.payload) {
                    is List<*> -> payload.size
                    is Map<*, *> -> payload.size
                    else -> 0
                }
                expected <= 0 || actual == expected
            }
            val issues = decoded.recoverableIssues + decoded.states.mapNotNull { (id, state) ->
                val expected = specs[id]?.expectedCount ?: 0
                val actual = when (val payload = state.payload) {
                    is List<*> -> payload.size
                    is Map<*, *> -> payload.size
                    else -> 0
                }
                if (expected > 0 && actual != expected) {
                    "题目 $id 的答案条目数为 $actual，与声明的 $expected 不符，已保留文本摘要"
                } else {
                    null
                }
            }
            val answers = decoded.summaries
            val marked = parseIdTextSet(c.getString(1) ?: "")
            if (answers.isEmpty() && marked.isEmpty()) return null
            return ExamProgress(
                paperId = paperId,
                answers = answers,
                marked = marked,
                elapsedSec = c.getInt(2),
                scope = scope,
                answerStates = validStates,
                recoverableIssues = issues
            )
        }
    }

    /**
     * 落库本次作答进度。
     *
     * [merge] 为 true 时先读库里的旧进度再合并：同一题以本次传入的值为准，
     * 其它题的作答、标记原样保留，已用时长取两者较大值。分屏页只有一组题，
     * 必须用这种写法，否则会把答题页做的其它题一起冲掉。
     *
     * @return 合并后的整卷作答；[merge] 为 false 时原样返回入参
     */
    fun saveProgress(
        paperId: Long,
        answers: Map<Long, String>,
        marked: Set<Long>,
        elapsedSec: Int,
        merge: Boolean = false,
        scope: String = "",
        answerStates: Map<Long, AnswerState> = emptyMap(),
        mergeAnswers: Boolean = merge,
        mergeMarked: Boolean = merge
    ): Map<Long, String> {
        val incomingStates = answers.mapValues { (id, value) ->
            answerStates[id]?.takeIf { it.questionId == id }
                ?: AnswerState.text(id, value)
        }

        val db = writableDatabase
        var mergedAnswers: Map<Long, String> = answers
        var mergedStates: Map<Long, AnswerState> = incomingStates
        var mergedMarked: Set<Long> = marked
        var mergedElapsedSec = elapsedSec
        db.beginTransaction()
        try {
            // 「读-合并-写」放在一个事务里。答案始终按题 id + updatedAt 合并，
            // 旧页面的整卷快照既不能覆盖较新的同题输入，也不能抹掉刚新增的其它题。
            // marked 只有分屏 merge=true 时取并集；主页面传 false 仍可正常取消星标。
            db.rawQuery(
                "SELECT answers, marked, elapsed_sec FROM exam_progress WHERE deleted_at = 0 AND paper_id = ? AND scope = ?",
                arrayOf(paperId.toString(), scope)
            ).use { c ->
                if (c.moveToFirst()) {
                    val oldDecoded = decodeAnswerProgress(c.getString(0) ?: "")
                    if (mergeAnswers) {
                        val allStates = mergeAnswerStates(oldDecoded.states, incomingStates)
                        val allAnswers = HashMap<Long, String>()
                        allAnswers.putAll(oldDecoded.summaries)
                        allAnswers.putAll(allStates.mapValues { (_, state) -> state.summary })
                        // 损坏 envelope 的题目只有旧摘要、没有可信结构；摘要仍保留在合并结果中。
                        oldDecoded.legacySummaries.forEach { (id, value) ->
                            if (id !in allStates && id !in incomingStates) allAnswers[id] = value
                        }
                        mergedStates = allStates
                        mergedAnswers = allAnswers
                    }
                    if (mergeMarked) {
                        val allMarked = HashSet<Long>()
                        allMarked.addAll(parseIdTextSet(c.getString(1) ?: ""))
                        allMarked.addAll(marked)
                        mergedMarked = allMarked
                    }
                    mergedElapsedSec = maxOf(elapsedSec, c.getInt(2))
                }
            }
            writeProgress(
                paperId, scope, encodeAnswerProgress(mergedStates, mergedAnswers),
                mergedMarked.joinToString(","), mergedElapsedSec
            )
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return mergedAnswers
    }

    private fun writeProgress(
        paperId: Long,
        scope: String,
        answersText: String,
        markedText: String,
        elapsedSec: Int
    ) {
        writableDatabase.insertWithOnConflict(
            "exam_progress", null,
            ContentValues().apply {
                put("paper_id", paperId)
                put("scope", scope)
                put("answers", answersText)
                put("marked", markedText)
                put("elapsed_sec", elapsedSec)
                put("updated_at", System.currentTimeMillis())
            },
            SQLiteDatabase.CONFLICT_REPLACE
        )
    }

    fun clearProgress(paperId: Long, scope: String = "") {
        writableDatabase.softDelete(
            "exam_progress", "paper_id = ? AND scope = ?", arrayOf(paperId.toString(), scope)
        )
    }

    private fun parseIdTextSet(raw: String): HashSet<Long> {
        val out = HashSet<Long>()
        if (raw.isBlank()) return out
        raw.split(',').forEach { it.toLongOrNull()?.let(out::add) }
        return out
    }

    companion object {
        /** 数据库文件名（云备份打交道时用，保持一致） */
        const val DB_NAME = "qbank.db"

        /**
         * 库版本。云备份包里的 manifest 会记下它，恢复时据此判断能否直接落地。
         *
         * v12：表结构没变，只有 `exam_progress.answers` 的编码从 `id,value;` 换成了 US 分隔
         * （见 [encodeProgressAnswers]）。读旧串仍兼容，但**新串老版本读不了**，
         * 所以提一版，让老 App 在恢复 v12 备份时直接拒绝，而不是静默把进度读丢。
         *
         * v14：`paper_sets` 加 `archived` 列（组归档）。纯增列、老数据默认 0，
         * 老 App 读到这一版备份会拒绝恢复（数据本身不会丢）。
         *
         * v15：`questions` 加 `option_layout` 列（选项排布按题存）。纯增列、默认空串 = 单列，
         * 老 App 同样只是拒绝恢复这一版备份，不会读坏数据。
         *
         * v16：`questions` / `papers` 各加 `disabled` 列（题目、卷都不再物理删除，只停用）。
         * 纯增列、默认 0；老 App 拒绝恢复 v16 备份，但当前库里已有的题与记录一条不少。
         *
         * v24：按需离线包与目录版本（见 `createV24OfflineSchema`）。版本号必须同步递增，
         * 否则已经到 v23 的库不会执行这段迁移。
         *
         * v25：`paper_sets` 加 `sort_order`（组的次序跟服务端一致）。
         * 纯增列、默认 0；老 App 拒绝恢复 v25 备份，但已有的组与卷一条不少。
         *
         * v26：`paper_sets` 加 `parent_id`（套卷允许多层级）。纯增列、默认 0 = 顶层；
         * 老 App 拒绝恢复 v26 备份，但已有的组、卷与记录一条不少。
         *
         * v28：`papers.sort_order` 保存目录中的工作表次序，NULL 表示尚未刷新目录。
         */
        const val DB_VERSION = 34

        /** 重练卷统一挂的组名 */
        private const val RETRY_SET_TITLE = "错题重练"

        /** 没有组信息的卷子在列表里的兜底标题 */
        private const val UNGROUPED_SET_TITLE = "未分组"

        /** 旧数据回填时，连来源都没有的卷子归到这组 */
        private const val LEGACY_SET_TITLE = "历史试卷"

        /** 从「导入自 xxx.xlsx」这类来源串里取出组标题（去前缀、去扩展名） */
        fun setTitleOf(source: String): String {
            val s = source.trim()
            if (s.isEmpty()) return LEGACY_SET_TITLE
            val name = s.removePrefix("导入自").trim()
            val base = name.substringBeforeLast('.', name).trim()
            return base.ifBlank { LEGACY_SET_TITLE }
        }

        // ---------------- 作答进度串编解码 ----------------

        /** envelope JSON 与旧 US 摘要之间的真实换行；JSON 字符串内部的换行已转义。 */
        private const val ANSWER_SUMMARY_SEPARATOR = '\n'

        /** 新草稿：版本化结构 JSON + 旧 US 摘要双写，坏 JSON 时仍能恢复文本答案。 */
        internal fun encodeAnswerProgress(
            states: Map<Long, AnswerState>,
            summaries: Map<Long, String> = emptyMap()
        ): String {
            val allSummaries = LinkedHashMap<Long, String>()
            allSummaries.putAll(summaries)
            states.forEach { (id, state) -> allSummaries[id] = state.summary }
            if (states.isEmpty() && allSummaries.isEmpty()) return ""
            val json = ProgressAnswerEnvelope(states = states).toJson().toString()
            return ProgressAnswerEnvelope.PREFIX + json + ANSWER_SUMMARY_SEPARATOR +
                encodeProgressAnswers(allSummaries)
        }

        /** 读取新/旧草稿；JSON 损坏只产生可恢复问题，不清空整份进度。 */
        internal fun decodeAnswerProgress(raw: String): AnswerDecodeResult {
            if (!raw.startsWith(ProgressAnswerEnvelope.PREFIX)) {
                val legacy = decodeProgressAnswers(raw)
                return AnswerDecodeResult(emptyMap(), legacy)
            }
            val jsonEnd = raw.indexOf(
                ANSWER_SUMMARY_SEPARATOR,
                startIndex = ProgressAnswerEnvelope.PREFIX.length
            )
            val summaryRaw = if (jsonEnd >= 0) raw.substring(jsonEnd + 1) else ""
            val fallback = decodeProgressAnswers(summaryRaw)
            val jsonRaw = if (jsonEnd >= 0) {
                raw.substring(ProgressAnswerEnvelope.PREFIX.length, jsonEnd)
            } else {
                raw.substring(ProgressAnswerEnvelope.PREFIX.length)
            }
            val envelope = ProgressAnswerEnvelope.decode(
                ProgressAnswerEnvelope.PREFIX + jsonRaw
            )
            if (envelope == null) {
                return AnswerDecodeResult(
                    states = emptyMap(),
                    legacySummaries = fallback,
                    recoverableIssues = listOf("无法识别答案 envelope，已回退到摘要")
                )
            }
            return envelope.copy(legacySummaries = fallback)
        }

        /**
         * 条目分隔符：Unit Separator（不可见控制字符）。
         * 用户作答里可能出现 `;`（主观题分点）、换行、逗号，这些都不能再当分隔符用。
         */
        internal const val PROGRESS_UNIT_SEP = '\u001F'

        /**
         * 编码作答进度。新格式为：
         *
         * ```
         * US  id,value  US  id,value …
         * ```
         *
         * - 串首的 US 是**版本标记**：没有它的一律按旧的 `id,value;` 解析；
         *   之所以要标记而不只靠「有没有 US 判断」，是因为只有一条作答时新串里也不会出现 US，
         *   值里带 `;` 就会被旧解析器截断；
         * - 键是自增数字，所以键与值之间仍用第一个逗号切开，值里的逗号原样保留（旧格式也如此）；
         * - 值里真出现 US 或反斜杠时按反斜杠转义，任意字符串都能无损往返。
         */
        internal fun encodeProgressAnswers(answers: Map<Long, String>): String {
            if (answers.isEmpty()) return ""
            val sb = StringBuilder()
            sb.append(PROGRESS_UNIT_SEP)
            answers.entries.forEachIndexed { index, (id, value) ->
                if (index > 0) sb.append(PROGRESS_UNIT_SEP)
                sb.append(id).append(',').append(escapeProgressValue(value))
            }
            return sb.toString()
        }

        /** 解码作答进度：串首有 US 标记走新格式，否则按历史数据 `id,value;` 解析 */
        internal fun decodeProgressAnswers(raw: String): HashMap<Long, String> {
            val out = HashMap<Long, String>()
            if (raw.isBlank()) return out
            if (raw[0] != PROGRESS_UNIT_SEP) {
                // 旧格式（升级前落库的数据）：值里出现 `;` 本来就会被截断，保持旧行为不变
                for (entry in raw.split(';')) {
                    val i = entry.indexOf(',')
                    if (i <= 0) continue
                    val id = entry.substring(0, i).toLongOrNull() ?: continue
                    out[id] = entry.substring(i + 1)
                }
                return out
            }
            // 新格式逐字符扫描：值里被转义的 US / 反斜杠不能参与切分，所以不能先 split 再反转义
            val body = raw.substring(1)
            val idBuf = StringBuilder()
            val valueBuf = StringBuilder()
            var inValue = false
            fun flushEntry() {
                if (inValue && idBuf.isNotEmpty()) {
                    idBuf.toString().toLongOrNull()?.let { out[it] = valueBuf.toString() }
                }
                idBuf.setLength(0)
                valueBuf.setLength(0)
                inValue = false
            }
            var i = 0
            while (i < body.length) {
                val ch = body[i]
                if (ch == PROGRESS_UNIT_SEP) {
                    flushEntry()
                    i++
                    continue
                }
                if (inValue && ch == '\\' && i + 1 < body.length) {
                    val next = body[i + 1]
                    if (next == '\\' || next == PROGRESS_UNIT_SEP) {
                        valueBuf.append(next)
                        i += 2
                        continue
                    }
                }
                if (!inValue) {
                    if (ch == ',') inValue = true else idBuf.append(ch)
                } else {
                    valueBuf.append(ch)
                }
                i++
            }
            flushEntry()
            return out
        }

        private fun escapeProgressValue(value: String): String {
            if (value.indexOf('\\') < 0 && value.indexOf(PROGRESS_UNIT_SEP) < 0) return value
            val sb = StringBuilder(value.length + 4)
            for (ch in value) {
                when (ch) {
                    '\\' -> sb.append("\\\\")
                    PROGRESS_UNIT_SEP -> sb.append('\\').append(PROGRESS_UNIT_SEP)
                    else -> sb.append(ch)
                }
            }
            return sb.toString()
        }

        /** v9 重建时整体清空、一并重建的表（题库相关；词库 / 背诵 / 设置不动） */
        private val QUESTION_TABLES = listOf(
            "banks", "paper_questions", "questions", "papers",
            "records", "record_answers", "record_inks", "exam_progress",
            "favorites", "notes", "inks"
        )

        /** 试卷来源：由导入文件生成 */
        const val MODE_IMPORT = "导入"

        /** 试卷来源：错题重练（从练习记录的错题生成） */
        const val MODE_RETRY = "错题重练"

        /** 笔迹目标：题目（target_id = 题目 id） */
        const val INK_KIND_QUESTION = "question"

        /** 笔迹目标：材料（target_id = 材料组首题 id） */
        const val INK_KIND_MATERIAL = "material"

        /** 记录状态：还没交卷，正在做（可以从记录列表点回来接着答） */
        const val STATUS_ONGOING = "ongoing"

        /** 记录状态：已交卷，成绩与用时都可回看 */
        const val STATUS_DONE = "done"

        /** 记录状态：这一轮放弃了（「重新开始」把上一轮留成这个状态），仍算「未完成」 */
        const val STATUS_ABANDONED = "abandoned"

        @Volatile
        private var instance: QBankDb? = null

        fun get(context: Context): QBankDb =
            instance ?: synchronized(this) {
                instance ?: QBankDb(context.applicationContext).also { instance = it }
            }

        /**
         * 关掉单例。云备份恢复要整库替换文件，必须先放开句柄，
         * 否则换过去的库会被仍在打开的连接覆盖回去。
         */
        fun closeInstance() = synchronized(this) {
            runCatching { instance?.close() }
            instance = null
        }
    }
}

/** 导入结果：一个文件生成的一份试卷 */
data class ImportResult(
    val paperId: Long,
    val questionCount: Int,
    val paperName: String
)

/**
 * 一次导入 = 一个标题（树上的第一层）。
 *
 * [papers] 只在 `listPaperSets()` 里带内容，`withPapers = false` 时为空。
 */
data class PaperSet(
    val id: Long = 0L,
    val title: String = "",
    /** 来源说明：「导入自 xxx.xlsx」/「错题重练」 */
    val source: String = "",
    val createdAt: Long = 0L,
    val paperCount: Int = 0,
    val questionCount: Int = 0,
    /** 组里还缺标准答案的题数 */
    val missingAnswers: Int = 0,
    /** 已归档：默认列表不显示，数据（题目 / 记录）都在 */
    val archived: Boolean = false,
    /** 组里被禁用的题数（题还在，只是不参与卷面与统计） */
    val disabledQuestions: Int = 0,
    /** 父套卷 id；0 = 顶层。套卷可以任意层级嵌套 */
    val parentId: Long = 0L,
    val papers: List<Paper> = emptyList(),
    /** 子套卷（只有 [PaperSetTree] 建树后才有值） */
    val children: List<PaperSet> = emptyList(),
    val serverArchived: Boolean = false,
)

/** 待写入的一组导入：标题 + 来源 + 组里的各份卷 */
data class SetImport(
    val title: String,
    val source: String,
    val papers: List<PaperImport>,
    /** 服务端全局 id；本机新导入的组为空，写库时补齐。 */
    val gid: String = "",
    val rev: Int = 0,
    val updatedAt: Long = 0L,
)

/** 一组导入写完的结果 */
data class SetImportResult(
    val setId: Long,
    val title: String,
    val papers: List<ImportResult>
) {
    val questionCount: Int get() = papers.sumOf { it.questionCount }
}

/**
 * 待建的一份试卷（批量导入用）。
 *
 * [id] 只由覆盖发布带回来：卷名可以改，id 才是「还是那卷」的凭据——
 * 靠卷名对应时改个名字就成了「删一卷 + 加一卷」，卷上的作答记录会对不上。
 */
data class PaperImport(
    val name: String,
    val description: String,
    val durationMin: Int,
    val questions: List<Question>,
    val id: Long = 0L,
    val profile: PaperProfile = PaperProfile.GENERAL,
    val configJson: String = "{}",
    /** 服务端全局 id；本机新导入的卷为空，写库时补齐。 */
    val gid: String = "",
    /** 来源卷种；null 表示本次没有提供，覆盖发布时保留旧值。 */
    val sourceKind: PaperKind? = null,
    /** 考试年份；null 表示本次没有提供，覆盖发布时保留旧值。 */
    val examYear: String? = null,
    /** 考试地区；null 表示本次没有提供，覆盖发布时保留旧值。 */
    val examRegion: String? = null,
    val contentRev: Int = 0,
    val rev: Int = 0,
    val updatedAt: Long = 0L,
    /** 服务端或客户端按规范化内容计算的 SHA-256。 */
    val contentHash: String = "",
    val setGid: String = "",
    /** true = 本次确实下载了完整正文，而不是仅同步目录。 */
    val completeDownload: Boolean = false,
    val downloadSizeBytes: Long = 0L,
)

/** 待写入的标准答案（[analysis] 为空时保留题目原有解析） */
data class AnswerUpdate(
    val questionId: Long,
    val answer: String,
    val analysis: String = ""
)

/** 未交卷的答题进度（中途退出保存，重进可续做） */
data class ExamProgress(
    val paperId: Long,
    val answers: Map<Long, String>,
    val marked: Set<Long>,
    /** 已用掉的秒数（续做时从剩余时长继续倒计时） */
    val elapsedSec: Int,
    /** 答题范围：空串 = 整卷；分模块答题时每个范围各存一份（见 ExamScope） */
    val scope: String = "",
    /** 结构化答案；旧草稿没有 envelope 时为空，仅使用 [answers] 摘要。 */
    val answerStates: Map<Long, AnswerState> = emptyMap(),
    /** 单条损坏等可恢复问题；调用方可提示，但不得清空整份草稿。 */
    val recoverableIssues: List<String> = emptyList()
)

/** Option 便捷扩展 */
fun List<Option>.keys(): List<String> = map { it.key }
