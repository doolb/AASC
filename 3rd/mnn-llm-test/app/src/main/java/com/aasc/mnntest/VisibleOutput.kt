package com.aasc.mnntest

/** 累计文本过滤器，保留跨chunk的标签边界，未闭合的思考段不会提前泄漏到正文。 */
object VisibleOutput {
    private val openings = listOf("<think>", "<thinking>")
    private val closings = listOf("</think>", "</thinking>")
    fun render(raw: String, thinking: Boolean): String {
        if (thinking) return raw
        val out = StringBuilder()
        var hidden = false
        var index = 0
        while (index < raw.length) {
            val remaining = raw.substring(index)
            val opening = openings.firstOrNull { remaining.startsWith(it) }
            val closing = closings.firstOrNull { remaining.startsWith(it) }
            when {
                opening != null -> { hidden = true; index += opening.length }
                closing != null -> { hidden = false; index += closing.length }
                (openings + closings).any { it.startsWith(remaining) } -> break
                else -> { if (!hidden) out.append(raw[index]); index++ }
            }
        }
        return out.toString()
    }
}
