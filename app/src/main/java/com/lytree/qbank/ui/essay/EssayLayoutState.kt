package com.lytree.qbank.ui.essay

/** View-only per-question state; answers and receipts remain owned by the existing encrypted journal. */
enum class EssayLayoutMode { SPLIT, MATERIAL, ANSWER }
data class EssayLayoutPosition(val mode:EssayLayoutMode?=null,val ratio:Int=42,val materialY:Int=0,val answerY:Int=0,val selectionStart:Int=0,val selectionEnd:Int=0,val textY:Int=0,val materialKey:String?=null,val materialYs:Map<String,Int> = emptyMap())
object EssayLayoutState {
    const val WIDE_DP=600
    fun initial(kind:String,widthDp:Int)=if(widthDp<WIDE_DP&&kind=="essay")EssayLayoutMode.ANSWER else EssayLayoutMode.SPLIT
    fun ratio(value:Int)=value.coerceIn(25,70)
    fun cursor(value:Int,length:Int)=value.coerceIn(0,length)
    fun materialPosition(position:EssayLayoutPosition,key:String)=position.materialYs[key]?:if(key=="legacy")position.materialY else 0
    fun rememberMaterial(position:EssayLayoutPosition,key:String,y:Int)=position.copy(materialY=y,materialKey=key,materialYs=position.materialYs+(key to y))
}