package app.lemo.android.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.*
import java.text.NumberFormat
import kotlin.math.abs

private val blocks = Regex("""(?m)^[ \t]*\x60{3}lemo-widget[ \t]*\r?\n([\s\S]*?)^[ \t]*\x60{3}[ \t]*\r?$""")
internal fun spokenReply(text:String) = blocks.replace(text," ")
internal fun evaluate(formula:String, numbers:List<Double>):Double? {
    val s=mutableListOf<Double>()
    for (token in formula.trim().split(Regex("\\s+"))) {
        val n=when {
            token.length==1 && token[0] in 'A'..'F' -> numbers.getOrNull(token[0]-'A') ?: return null
            token in listOf("+","-","*","/") && s.size>=2 -> {
                val b=s.removeAt(s.lastIndex)
                val a=s.removeAt(s.lastIndex)
                when(token) { "+"->a+b; "-"->a-b; "*"->a*b; else->a/b }
            }
            token.matches(Regex("-?\\d+(?:\\.\\d+)?")) -> token.toDoubleOrNull() ?: return null
            else -> return null
        }
        if (!n.isFinite() || abs(n)>1e15) return null
        s.add(n)
    }
    return s.singleOrNull()
}

private data class Spec(val type:String,val title:String,val unit:String,val rows:List<List<String>>,val columns:List<String>,val formula:String)
internal fun validWidget(raw:String)=parse(raw)!=null
private fun parse(raw:String):Spec? = runCatching {
    require(raw.length<=12000)
    val obj=Json.parseToJsonElement(raw).jsonObject
    fun field(key:String)=obj[key]?.jsonPrimitive?.content.orEmpty()
    val type=field("type")
    val title=field("title")
    val formula=field("formula")
    val unit=field("unit")
    val cols=obj["columns"]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()
    require(title.isNotBlank() && title.length<=120 && unit.length<=20 && formula.length<=120)
    val rows=obj.getValue("rows").jsonArray.map { row ->
        row.jsonArray.map { it.jsonPrimitive.content.also { c->require(c.isNotBlank() && c.length<=120) } }
    }
    require(rows.size in 1..24 && cols.all { it.length<=120 })
    val width=when(type) { "table"->cols.size; "calculator"->4; else->2 }
    require(width in 2..6 && rows.all { it.size==width })
    when(type) {
        "table","metrics" -> Unit
        "checklist" -> require(rows.all { it[1]=="true" || it[1]=="false" })
        "calculator","bars","line","donut" -> {
            require(rows.all { r->r.drop(1).all { abs(it.toDouble())<=1e15 } })
            val v=rows.map { it[1].toDouble() }
            if (type=="calculator") require(rows.size<=6 && rows.all { it[2].toDouble()<it[3].toDouble() && it[1].toDouble() in it[2].toDouble()..it[3].toDouble() } && evaluate(formula,v)!=null)
            if (type=="donut") require(v.size<=10 && v.all { it>=0 } && v.sum()>0)
            if (type=="line") require(v.size>1)
        }
        else -> error("Tipo desconocido")
    }
    Spec(type,title,unit,rows,cols,formula)
}.getOrNull()

@Composable
private fun Prose(text:String) {
    if (text.isNotBlank()) SelectionContainer {
        Text(markdownToAnnotated(text.trim(),MaterialTheme.colorScheme.surfaceVariant),
            style=MaterialTheme.typography.bodyLarge,color=MaterialTheme.colorScheme.onSurface,modifier=Modifier.padding(top=4.dp))
    }
}

@Composable
fun ReplyContent(text:String, streaming:Boolean) {
    if (streaming) {
        Prose(text.substringBefore("\u0060\u0060\u0060lemo-widget"))
        return
    }
    val matches=remember(text) { blocks.findAll(text).toList() }
    var start=0
    matches.forEachIndexed { i,m ->
        Prose(text.substring(start,m.range.first))
        val spec=remember(m.value) { if(i<4) parse(m.groupValues[1]) else null }
        val app=remember(i,m.value) { if(i<4 && spec==null) parseMini(m.groupValues[1]) else null }
        if(app!=null) key(i,app) { MiniApp(app) }
        else if(spec==null) Text("Visualización no disponible") else key(i,spec) { WidgetCard(spec) }
        start=m.range.last+1
    }
    Prose(text.substring(start))
}

@Composable
private fun WidgetCard(w:Spec) {
    val rows=w.rows
    val fmt=remember { NumberFormat.getNumberInstance().apply { maximumFractionDigits=4 } }
    val accent=MaterialTheme.colorScheme.primary
    Card(Modifier.fillMaxWidth().padding(vertical=6.dp)) {
        Column(Modifier.padding(12.dp),verticalArrangement=Arrangement.spacedBy(6.dp)) {
            Text(w.title,style=MaterialTheme.typography.titleMedium)
            when(w.type) {
                "checklist" -> {
                    val checks=remember { rows.map { it[1].toBoolean() }.toMutableStateList() }
                    LinearProgressIndicator(progress={checks.count { it }.toFloat()/rows.size},modifier=Modifier.fillMaxWidth())
                    rows.forEachIndexed { i,r ->
                        Row(verticalAlignment=androidx.compose.ui.Alignment.CenterVertically) {
                            Checkbox(checks[i],{checks[i]=it})
                            Text(r[0])
                        }
                    }
                }
                "calculator" -> {
                    val values=remember { rows.map { it[1].toDouble() }.toMutableStateList() }
                    Text(evaluate(w.formula,values)?.let { fmt.format(it)+" "+w.unit } ?: "Resultado no definido",style=MaterialTheme.typography.headlineSmall)
                    rows.forEachIndexed { i,r ->
                        val low=r[2].toDouble()
                        val span=r[3].toDouble()-low
                        Text(r[0]+"   "+fmt.format(values[i]))
                        val whole=listOf(low,span,r[1].toDouble()).all { it%1.0==0.0 }
                        Slider(((values[i]-low)/span).toFloat(),{
                            val next=low+it*span
                            values[i]=if(whole) kotlin.math.round(next) else next
                        })
                    }
                }
                "table" -> Column(Modifier.horizontalScroll(rememberScrollState())) {
                    Row { w.columns.forEach { Text(it,Modifier.width(128.dp),style=MaterialTheme.typography.labelLarge) } }
                    rows.forEach { row ->
                        HorizontalDivider()
                        Row { row.forEach { Text(it,Modifier.width(128.dp).padding(vertical=4.dp)) } }
                    }
                }
                "metrics" -> rows.forEach { Text(it[0]+"   "+it[1]+" "+w.unit) }
                else -> {
                    val v=rows.map { it[1].toDouble() }
                    val low=minOf(0.0,v.min())
                    val high=maxOf(0.0,v.max())
                    val palette=listOf(0xff8458ef,0xff17a493,0xffec9855,0xff548be8,0xffdf659a,0xff8caa42,0xffbc76ce,0xffda6955,0xff549fae,0xff898798).map { androidx.compose.ui.graphics.Color(it) }
                    Canvas(Modifier.fillMaxWidth().height(136.dp).padding(8.dp)) {
                        val dx=size.width/v.size
                        fun y(n:Double)=size.height*(1-((n-low)/(if(high==low) 1.0 else high-low)).toFloat())
                        var start=-90f
                        v.forEachIndexed { i,n ->
                            val x=(i+.5f)*dx
                            when(w.type) {
                                "bars" -> drawRect(accent,Offset(x-.33f*dx,minOf(y(n),y(0.0))),Size(dx*.66f,abs(y(n)-y(0.0))))
                                "line" -> {
                                    if(i>0) drawLine(accent,Offset(x-dx,y(v[i-1])),Offset(x,y(n)),3.dp.toPx())
                                    drawCircle(accent,4.dp.toPx(),Offset(x,y(n)))
                                }
                                else -> {
                                    val d=size.minDimension*.8f
                                    val angle=(n/v.sum()*360).toFloat()
                                    drawArc(palette[i],start,angle,false,center-Offset(d/2,d/2),Size(d,d),style=Stroke(d*.2f))
                                    start+=angle
                                }
                            }
                        }
                    }
                    rows.forEachIndexed { i,r ->
                        Row {
                            Text("●  ",color=if(w.type=="donut") palette[i] else accent)
                            Text(r[0]+"   "+fmt.format(v[i])+" "+w.unit)
                        }
                    }
                }
            }
        }
    }
}
