package com.lytree.qbank
import com.lytree.qbank.engine.AuthoredStructuredItems
import com.lytree.qbank.engine.StructuredAnswerEditor
import org.junit.Assert.*
import org.junit.Test
class AuthoredOrderInputTest{
 @Test fun authoredStableBankAndExplicitOrder(){
  val raw="""{"version":1,"kind":"order","expectedCount":3,"fragments":[{"id":"f1","text":"Return"},{"id":"f2","text":"Enter"},{"id":"f3","text":"Borrow"}]}"""
  val items=AuthoredStructuredItems.read(raw,"fragments","order",true)
  assertEquals(listOf("f1","f2","f3"),items.map{it.id})
  val order=StructuredAnswerEditor(StructuredAnswerEditor.Type.ORDER)
  assertTrue(order.order().isEmpty());assertTrue(order.appendFragment("f1"));assertTrue(order.appendFragment("f2"));assertTrue(order.move(1,-1));assertEquals(listOf("f2","f1"),order.order());assertTrue(order.removeFragment("f1"));assertTrue(order.appendFragment("f3"));assertTrue(order.appendFragment("f1"));assertEquals(listOf("f2","f3","f1"),order.order());assertTrue(order.clear());assertTrue(order.order().isEmpty())
 }
 @Test fun insufficientOrInventedItemsNeverAppear(){
  listOf(null,"{}", """{"fragments":["x","y"]}""","""{"expectedCount":3,"fragments":[{"id":"a","text":"A"},{"id":"b","text":"B"}]}""","""{"fragments":[{"id":"a","text":"A"},{"id":"a","text":"B"}]}""").forEach{assertTrue(AuthoredStructuredItems.read(it,"fragments","order",true).isEmpty())}
 }
}
