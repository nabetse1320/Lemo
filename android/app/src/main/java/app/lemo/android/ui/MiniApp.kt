package app.lemo.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.*
import kotlin.math.*
import java.text.NumberFormat

private val variable=Regex("[A-Z]")
private val literal=Regex("-?\\d+(?:\\.\\d+)?")
private val operators=setOf("+","-","*","/","min","max","<",">","<=",">=","==")
internal fun miniEval(expr:String, state:Map<String,Double>,syntax:Boolean=false):Double? {
    val stack=mutableListOf<Double>()
    for (token in expr.trim().split(Regex("\\s+"))) {
        val v=when {
            token in operators && stack.size>=2 -> {
                val b=stack.removeAt(stack.lastIndex)
                val a=stack.removeAt(stack.lastIndex)
                if(syntax) 1.0 else when(token) {
                    "+"->a+b; "-"->a-b; "*"->a*b; "/"->a/b; "min"->min(a,b); "max"->max(a,b)
                    else -> if(when(token) {">"->a>b; "<"->a<b; ">="->a>=b; "<="->a<=b; else->a==b}) 1.0 else 0.0
                }
            }
            variable.matches(token) -> state[token] ?: return null
            literal.matches(token) -> token.toDoubleOrNull() ?: return null
            else -> return null
        }
        if(!v.isFinite() || abs(v)>1e12) return null
        stack.add(v)
    }
    return stack.singleOrNull()
}

internal data class MiniSpec(val title:String,val initial:Map<String,Double>,val rows:List<List<String>>)
private fun accepts(r:List<String>,v:Double):Boolean = when(r[0]) {
    "toggle"-> v==0.0 || v==1.0
    "select"-> v==floor(v) && v>=0 && v<r.size-3
    else -> {
        val n=(v-r[3].toDouble())/r[5].toDouble()
        v in r[3].toDouble()..r[4].toDouble() && abs(n-round(n))<1e-6
    }
}
internal fun parseMini(raw:String):MiniSpec?=runCatching {
    require(raw.length<=12000)
    val obj=Json.parseToJsonElement(raw).jsonObject
    require(obj["type"]?.jsonPrimitive?.content=="app")
    val title=obj.getValue("title").jsonPrimitive.content
    require(title.isNotBlank() && title.length<=240)
    val state=obj.getValue("state").jsonObject.mapValues { it.value.jsonPrimitive.double }
    require(state.size in 1..16 && state.all { variable.matches(it.key) && abs(it.value)<=1e12 })
    val used=mutableSetOf<String>()
    val rows=obj.getValue("rows").jsonArray.map { item ->
        val r=item.jsonArray.map { it.jsonPrimitive.content.also { s->require(s.isNotBlank() && s.length<=240) } }
        val x=r.getOrNull(2).orEmpty()
        require(when(r[0]) {
            "text","heading"->r.size==2
            "value","if","bar"-> {
                val ok=when(r[0]) {
                    "bar"->r.size==4 && r[3].toDouble()>0 && r[3].toDouble()<=1e12
                    "if"->r.size==3
                    else->r.size in 3..4
                }
                ok && miniEval(x,state,true)!=null
            }
            "button"->r.size==4 && x in state && miniEval(r[3],state,true)!=null
            else -> {
                val ok=when(r[0]) {
                    "toggle"->r.size==3
                    "select"->r.size in 5..15
                    "slider","number"->r.size==6 && r.drop(3).all { abs(it.toDouble())<=1e12 } &&
                        r[4].toDouble()>r[3].toDouble() && r[5].toDouble()>0 &&
                        (r[4].toDouble()-r[3].toDouble())/r[5].toDouble()<=1e9
                    else->false
                }
                ok && x in state && used.add(x) && accepts(r,state.getValue(x))
            }
        })
        r
    }
    require(rows.size in 1..32)
    MiniSpec(title,state,rows)
}.getOrNull()

@Composable
internal fun MiniApp(app:MiniSpec) {
    val state=remember(app) { app.initial.toList().toMutableStateMap() }
    val fields=remember(app) { app.rows.filter { it[0] in listOf("toggle","select","number","slider") }.associateBy { it[2] } }
    val fmt=remember { NumberFormat.getNumberInstance().apply { maximumFractionDigits=6 } }
    var reset by remember { mutableIntStateOf(0) }
    Card(Modifier.fillMaxWidth().padding(vertical=6.dp)) {
        Column(Modifier.padding(12.dp),verticalArrangement=Arrangement.spacedBy(8.dp)) {
            Text(app.title,style=MaterialTheme.typography.titleLarge)
            app.rows.forEachIndexed { i,r -> key(i,reset) {
                val name=r[1]
                val x=r.getOrNull(2).orEmpty()
                val v=state[x]?:0.0
                when(r[0]) {
                    "heading" -> Text(name,style=MaterialTheme.typography.titleMedium)
                    "text" -> Text(name)
                    "if" -> if((miniEval(x,state)?:0.0)!=0.0) Text(name,color=MaterialTheme.colorScheme.primary)
                    "value","bar" -> {
                        val result=miniEval(x,state)
                        Text(name+"   "+(result?.let { fmt.format(it) }?:"—")+
                            (if(r[0]=="bar") " / "+r[3] else " "+r.getOrNull(3).orEmpty()),style=MaterialTheme.typography.titleMedium)
                        if(r[0]=="bar") LinearProgressIndicator(progress={((result?:0.0)/r[3].toDouble()).toFloat().coerceIn(0f,1f)},modifier=Modifier.fillMaxWidth())
                    }
                    "toggle" -> Row { Checkbox(v==1.0,{state[x]=if(it) 1.0 else 0.0});Text(name) }
                    "select" -> {
                        var open by remember { mutableStateOf(false) }
                        Box {
                            OutlinedButton(onClick={open=true}) { Text(name+" · "+r[3+v.toInt()]) }
                            DropdownMenu(expanded=open,onDismissRequest={open=false}) {
                                r.drop(3).forEachIndexed { j,item ->
                                    DropdownMenuItem(text={Text(item)},onClick={state[x]=j.toDouble();open=false})
                                }
                            }
                        }
                    }
                    "number" -> {
                        var input by remember(v) { mutableStateOf(v.toString().removeSuffix(".0")) }
                        OutlinedTextField(value=input,onValueChange={s->
                            input=s.take(24)
                            input.replace(',','.').toDoubleOrNull()?.takeIf { accepts(r,it) }?.let { state[x]=it }
                        },singleLine=true,label={Text(name)},isError=input.replace(',','.').toDoubleOrNull()?.let { !accepts(r,it) }?:true)
                    }
                    "slider" -> {
                        val low=r[3].toDouble()
                        val span=r[4].toDouble()-low
                        val step=r[5].toDouble()
                        Text(name+"   "+fmt.format(v))
                        Slider(((v-low)/span).toFloat(),{ t->
                            val next=low+round(t*span/step)*step
                            if(accepts(r,next)) state[x]=next
                        })
                    }
                    "button" -> {
                        val next=miniEval(r[3],state)?.takeIf { fields[x]?.let { row->accepts(row,it) }!=false }
                        Button(enabled=next!=null,onClick={if(next!=null) state[x]=next}) { Text(name) }
                    }
                }
            } }
            TextButton(onClick={state.putAll(app.initial);reset++}) { Text("Reiniciar") }
        }
    }
}
