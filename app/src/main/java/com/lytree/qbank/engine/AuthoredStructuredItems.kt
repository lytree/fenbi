package com.lytree.qbank.engine
import com.lytree.qbank.data.model.ResponseItem
import org.json.JSONObject

/** Presentation-only validation: do not derive selectable IDs from reference answers or generate missing IDs. */
internal object AuthoredStructuredItems{
    fun read(raw:String?,key:String,kind:String,checkCount:Boolean=false):List<ResponseItem>{
        if(raw.isNullOrBlank())return emptyList()
        return runCatching{
            val obj=JSONObject(raw)
            if(obj.has("version"))require((obj.opt("version") as? Number)?.toDouble()==1.0)
            if(obj.has("kind"))require(obj.opt("kind")==kind)
            val arr=obj.getJSONArray(key);require(arr.length() in 2..100)
            if(checkCount&&obj.has("expectedCount")){val count=(obj.opt("expectedCount") as? Number)?.toDouble();require(count==0.0||count==arr.length().toDouble())}
            val ids=mutableSetOf<String>()
            (0 until arr.length()).map{i->
                val item=arr.getJSONObject(i);val id=item.get("id") as String
                val text=(if(item.isNull("text"))item.get("content") else item.get("text")) as String
                require(id.isNotBlank()&&id==id.trim()&&ids.add(id)&&text.isNotBlank())
                ResponseItem(id,text)
            }
        }.getOrDefault(emptyList())
    }
}
