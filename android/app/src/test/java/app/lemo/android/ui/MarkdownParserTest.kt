package app.lemo.android.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownParserTest {

    private fun paragraph(text: String): List<MdInline> = (parseMarkdown(text).single() as MdBlock.Paragraph).content

    private fun plain(text: String) = listOf<MdInline>(MdInline.Text(text))

    private fun links(inlines: List<MdInline>): List<MdInline.Link> = inlines.flatMap {
        when (it) {
            is MdInline.Link -> listOf(it)
            is MdInline.Bold -> links(it.children)
            is MdInline.Italic -> links(it.children)
            is MdInline.Strike -> links(it.children)
            else -> emptyList()
        }
    }

    /** Todo lo que se vería, sin formato. */
    private fun visible(blocks: List<MdBlock>): String = blocks.joinToString("\n") { block ->
        when (block) {
            is MdBlock.Paragraph -> plainText(block.content)
            is MdBlock.Heading -> plainText(block.content)
            is MdBlock.Items -> block.items.joinToString("\n") { visible(it.blocks) }
            is MdBlock.Quote -> visible(block.blocks)
            is MdBlock.CodeBlock -> block.language + " " + block.code
            is MdBlock.Table -> (listOf(block.header) + block.rows).joinToString("\n") { row -> row.joinToString(" ") { plainText(it) } }
            MdBlock.Rule -> ""
        }
    }

    @Test
    fun emphasisAndCode() {
        assertEquals(
            listOf(
                MdInline.Text("a "),
                MdInline.Bold(plain("negrita")),
                MdInline.Text(" "),
                MdInline.Italic(plain("cursiva")),
                MdInline.Text(" "),
                MdInline.Strike(plain("fuera")),
                MdInline.Text(" "),
                MdInline.Code("x * y"),
            ),
            paragraph("a **negrita** *cursiva* ~~fuera~~ `x * y`"),
        )
        assertEquals(listOf(MdInline.Italic(listOf(MdInline.Bold(plain("todo"))))), paragraph("***todo***"))
        assertEquals(listOf(MdInline.Bold(listOf(MdInline.Text("a "), MdInline.Italic(plain("b"))))), paragraph("**a _b_**"))
    }

    @Test
    fun falsePositivesStayAsText() {
        for (text in listOf(
            "2 * 3 * 4 = 24",
            "2*3*4",
            "la variable snake_case_largo y __init",
            "borra *.txt y *.log",
            "cuesta ~5 o ~10 euros",
            "un acento ` suelto y **sin cerrar",
            "#hashtag y [1] sin enlace",
            "C:\\temp\\*.log y C:\\Users\\_x",
        )) {
            assertEquals(plain(text), paragraph(text))
        }
        assertEquals(plain("mi_variable"), paragraph("mi\\_variable"))
    }

    @Test
    fun linksOnlyWithSafeSchemes() {
        val link = links(paragraph("[la web](https://example.com/a_(b) \"título\")")).single()
        assertEquals("https://example.com/a_(b)", link.url)
        assertEquals("la web", plainText(link.children))
        for (text in listOf(
            "[x](javascript:alert(1))",
            "[x](file:///etc/passwd)",
            "[x](intent://algo)",
            "[x](https://a.com y algo más)",
            "[x](https://a.com/\u202Egpj.exe)",
        )) {
            assertTrue(text, links(paragraph(text)).none { it.children == plain("x") })
            assertTrue(text, visible(parseMarkdown(text)).startsWith("[x]("))
        }
        val image = links(paragraph("![un gato](https://example.com/g.png)")).single()
        assertTrue(image.image)
    }

    @Test
    fun bareUrls() {
        assertEquals("https://example.com/a_b_c?x=1&y=*", links(paragraph("mira https://example.com/a_b_c?x=1&y=*z ya")).single().url.removeSuffix("z"))
        assertEquals("https://example.com/x", links(paragraph("(ver https://example.com/x).")).single().url)
        assertEquals("https://es.wikipedia.org/wiki/A_(b)", links(paragraph("https://es.wikipedia.org/wiki/A_(b).")).single().url)
        assertEquals("mailto:a@b.com", links(paragraph("escribe a <mailto:a@b.com>")).single().url)
        assertEquals("https://example.com", links(paragraph("**https://example.com**")).single().url)
        assertEquals(emptyList<MdInline.Link>(), links(paragraph("xhttps://no y https:// solo")))
    }

    @Test
    fun blocks() {
        val text = """
            ## Título ##

            Un párrafo
            en dos líneas.
            - uno
            - [x] hecho
            - [ ] pendiente
              1. dentro
              2. más

            > cita
            sigue

            ---
            ```kotlin
            val a = "**no**"
              sangrado
            ```
        """.trimIndent()
        val blocks = parseMarkdown(text)
        assertEquals(MdBlock.Heading(2, plain("Título")), blocks[0])
        assertEquals("Un párrafo\nen dos líneas.", plainText((blocks[1] as MdBlock.Paragraph).content))
        val list = blocks[2] as MdBlock.Items
        assertEquals(false, list.ordered)
        assertEquals(listOf(null, true, false), list.items.map { it.checked })
        val nested = list.items[2].blocks[1] as MdBlock.Items
        assertTrue(nested.ordered)
        assertEquals(2, nested.items.size)
        assertEquals("cita\nsigue", visible((blocks[3] as MdBlock.Quote).blocks))
        assertEquals(MdBlock.Rule, blocks[4])
        assertEquals(MdBlock.CodeBlock("kotlin", "val a = \"**no**\"\n  sangrado"), blocks[5])
        assertEquals(6, blocks.size)
    }

    @Test
    fun listNumberingAndYears() {
        assertEquals(3, (parseMarkdown("3. tres\n4. cuatro").single() as MdBlock.Items).start)
        assertTrue(parseMarkdown("Nació en\n1994. Fue un buen año.").single() is MdBlock.Paragraph)
        assertEquals(1, parseMarkdown("- a\n\n- b").size)
        // Un bloque de código en medio no reinicia la numeración.
        val blocks = parseMarkdown("1. uno\n```\nx\n```\n2. dos")
        assertEquals(2, (blocks[2] as MdBlock.Items).start)
    }

    @Test
    fun tables() {
        val table = parseMarkdown("| a | b |\n|:--|--:|\n| 1 | `x|y` | extra |\n| 2 |").single() as MdBlock.Table
        assertEquals(listOf(MdAlign.START, MdAlign.END, MdAlign.START), table.align)
        assertEquals(3, table.header.size)
        assertEquals(listOf(MdInline.Code("x|y")), table.rows[0][1])
        assertEquals("extra", plainText(table.rows[0][2]))
        assertEquals(3, table.rows[1].size)
        // A medio llegar, se ve como texto.
        assertTrue(parseMarkdown("| a | b |\n|--").single() is MdBlock.Paragraph)
        assertTrue(parseMarkdown("a | b").single() is MdBlock.Paragraph)
    }

    @Test
    fun unfinishedAndHostileInputNeverFails() {
        assertEquals(MdBlock.CodeBlock("py", "x = 1"), parseMarkdown("```py\nx = 1").single())
        assertEquals("Visualización ```no``` cerrada", visible(parseMarkdown("Visualización \\`\\`\\`no\\`\\`\\` cerrada")))
        for (text in listOf("", "\n\n", "-", "1.", "> ", "#", "|", "[", "](", "![", "<", "**", "\\", "```", "- [x]", "|\n|-|")) {
            parseMarkdown(text)
        }
        // Anidamientos y repeticiones enormes: sin desbordar la pila ni tardar.
        val started = System.nanoTime()
        for (text in listOf(
            ">".repeat(20_000),
            "- ".repeat(20_000),
            "*a ".repeat(20_000),
            "[".repeat(20_000),
            "`".repeat(20_001) + "a",
            "(".repeat(5_000) + "https://" + ")".repeat(5_000),
            "a_".repeat(20_000),
            "*".repeat(20_000) + "a" + "*".repeat(20_000),
            "x|".repeat(5_000) + "\n" + "-|".repeat(5_000),
        )) {
            parseMarkdown(text)
        }
        assertTrue((System.nanoTime() - started) / 1_000_000 < 10_000)
    }

    @Test
    fun noWordIsLost() {
        val text = "# uno\ndos **tres** _cuatro_ [cinco](https://seis.com) siete\n\n- ocho\n  - nueve\n\n> diez\n\n| once |\n|---|\n| doce |\n\n```\ntrece\n```\ncatorce *quince"
        val words = "uno dos tres cuatro cinco siete ocho nueve diez once doce trece catorce *quince".split(" ")
        val shown = visible(parseMarkdown(text))
        for (word in words) assertTrue(word, shown.contains(word))
    }

    @Test
    fun streamingCacheMatchesFullParse() {
        val text = "# Plan\n\nPrimero **esto** y\nluego aquello.\n\n- a\n\n- b\n\n  sigue b\n- c\n\n1. uno\n\n```js\nlet x\n\n\nlet y\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> cita\n\nfin https://example.com\r\n\r\notro\n"
        for (step in listOf(1, 3, 7)) {
            val cache = MarkdownCache()
            var end = 0
            while (end < text.length) {
                end = minOf(text.length, end + step)
                val part = text.substring(0, end)
                assertEquals(part, parseMarkdown(part), cache.parse(part))
            }
        }
    }

    @Test
    fun streamingCacheKeepsClosedBlocks() {
        val cache = MarkdownCache()
        val first = cache.parse("uno\n\ndos\n\ntres\n")
        val second = cache.parse("uno\n\ndos\n\ntres\ny más")
        assertSame(first[0], second[0])
        assertSame(first[1], second[1])
        // Si el texto cambia por otro, no arrastra nada.
        assertEquals(parseMarkdown("otra cosa"), cache.parse("otra cosa"))
    }

    @Test
    fun hashAloneIsText() {
        assertNull(parseMarkdown("#").single() as? MdBlock.Heading)
    }
}
