package com.lytree.qbank
import com.lytree.qbank.data.model.*
import com.lytree.qbank.ui.exam.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class WritingWordReviewTest {
    private fun q()=Question(id=1,type=QuestionType.SUBJECTIVE,subject="英语",responseJson="""{"kind":"longText","taskKind":"essay","countUnit":"words","minChars":5,"maxChars":8,"hardMax":false}""")
    @Test fun frozenCountsAndOldUnknown(){val q=q();val low=WritingWordReview.describe(q,"don't stop well-known",true)!!;assertTrue(low.contains("实际词数 3 词"));assertTrue(low.contains("距最低还差 2 词"));assertTrue(WritingWordReview.describe(q,"one two three four five",true)!!.contains("符合词数范围"));assertTrue(WritingWordReview.describe(q,"one two three four five six seven eight nine",true)!!.contains("超出上限 1 词"));assertNull(WritingWordReview.describe(q,"one",false));assertNull(WritingWordReview.describe(q.copy(responseJson="""{"kind":"longText","taskKind":"essay"}"""),"one",true))}
    @Test fun separateSummaryAndTranslationFraming(){val q=q();val writing=WritingWordReview.summarize(q,"don't stop well-known",true);assertEquals(3,writing.words);assertTrue(writing.usesWords);assertFalse(writing.usesChars);val legacy=WritingWordReview.summarize(q,"one two",false);assertEquals(7,legacy.chars);assertFalse(legacy.usesWords)
        val t=q.copy(stem="Translate.",material="First sentence.\nSecond sentence.",responseJson="""{"version":1,"kind":"longText","taskKind":"translation","countUnit":"words","translationSentences":[{"id":"s1","text":"First sentence."},{"id":"s2","text":"Second sentence."}]}""")
        val src=TranslationSentences.source(t)!!;val text=TranslationSentences.answer(src,mapOf("s2" to "two words"));val count=WritingWordReview.summarize(t,text,true);assertEquals(2,count.words);assertEquals(0,count.chars);assertTrue(WritingWordReview.summarize(t,text,false).unknown);assertTrue(WritingWordReview.summarize(t.copy(material="changed"),text,true).unknown)
    }
}
