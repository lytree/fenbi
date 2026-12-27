package com.lytree.qbank.data.ai

/** Immutable plan for one explicit managed-essay edit. The answer itself is never modified. */
internal object EssayPageEditPlan {
    data class Expected(val revision:Int,val expected:Int,val pages:List<PrivateAnswerPagesClient.Page>){
        val missing:List<Int> get()=(1..expected).filter{slot->pages.none{it.order==slot}}
        fun matches(m:PrivateAnswerPagesClient.Manifest):Boolean =
            m.revision==revision&&m.expected==expected&&m.pages.sortedBy{it.order}==pages&&
                m.missing==missing&&m.frozenAt==0L&&m.frozenAnswerRev==0
    }
    fun valid(m:PrivateAnswerPagesClient.Manifest):Boolean{
        return m.revision>=0&&m.expected in 0..40&&m.pages.size<=m.expected&&m.pages.map{it.id}.distinct().size==m.pages.size&&
            m.pages.all{it.order in 1..m.expected&&it.id.matches(Regex("[A-Za-z0-9_-]{1,160}"))&&it.sha256.matches(Regex("[0-9a-f]{64}"))&&it.mime in setOf("image/png","image/jpeg")&&it.bytes in 1..PrivatePageOutbox.LIMIT}&&m.pages.map{it.order}.distinct().size==m.pages.size&&
            m.missing==(1..m.expected).filter{slot->m.pages.none{it.order==slot}}&&
            m.frozenAt>=0L&&m.frozenAnswerRev>=0
    }
    fun same(a:PrivateAnswerPagesClient.Manifest,b:PrivateAnswerPagesClient.Manifest):Boolean =
        valid(a)&&valid(b)&&a.session==b.session&&a.path==b.path&&a.revision==b.revision&&a.expected==b.expected&&
            a.pages==b.pages&&a.missing==b.missing&&a.frozenAt==b.frozenAt&&a.frozenAnswerRev==b.frozenAnswerRev
    private fun editable(m:PrivateAnswerPagesClient.Manifest){
        require(valid(m)&&m.revision<Int.MAX_VALUE&&m.frozenAt==0L&&m.frozenAnswerRev==0){"原稿目录或冻结状态不允许编辑"}
    }
    fun order(m:PrivateAnswerPagesClient.Manifest,placements:List<Pair<String,Int>>,expected:Int,maxPages:Int):Expected{
        editable(m)
        require(expected in 0..minOf(maxPages,40)&&placements.size==m.pages.size&&
            placements.map{it.first}.toSet()==m.pages.map{it.id}.toSet()&&placements.map{it.second}.distinct().size==placements.size&&
            placements.all{it.second in 1..expected}){"必须准确保留所有已接收页，页位不可重复"}
        val slots=placements.toMap()
        val pages=m.pages.map{it.copy(order=slots.getValue(it.id))}.sortedBy{it.order}
        require(pages!=m.pages||expected!=m.expected){"页位和预计页数没有变化"}
        return Expected(m.revision+1,expected,pages)
    }
    fun move(m:PrivateAnswerPagesClient.Manifest,page:PrivateAnswerPagesClient.Page,slot:Int,maxPages:Int):Expected{
        require(page in m.pages&&slot in 1..m.expected&&slot!=page.order)
        return order(m,m.pages.map{p->p.id to when{p.id==page.id->slot;p.order==slot->page.order;else->p.order}},m.expected,maxPages)
    }
    fun compact(m:PrivateAnswerPagesClient.Manifest,expected:Int,maxPages:Int):Expected =
        order(m,m.pages.sortedBy{it.order}.mapIndexed{i,p->p.id to i+1},expected,maxPages)
    fun remove(m:PrivateAnswerPagesClient.Manifest,page:PrivateAnswerPagesClient.Page):Expected{
        editable(m);require(page in m.pages)
        return Expected(m.revision+1,m.expected,m.pages.filterNot{it.id==page.id}.sortedBy{it.order})
    }
}
