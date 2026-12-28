package com.aritsia.client

import java.io.File
import java.nio.file.Files

internal val markdownExtensions = setOf("md", "markdown", "mdown", "mkd")
internal val supportedArtExtensions = markdownExtensions + setOf(
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "psd", "psb",
    "doc", "docx", "xls", "xlsx", "ppt", "pptx", "pdf"
)

// Document providers can label Markdown as plain text, or omit the extension
// and supply a Markdown MIME type. Preserve Unicode and spaces in the basename.
internal fun markdownFileName(name: String?, mime: String?): String? {
    val base = name.orEmpty().substringAfterLast('/').substringAfterLast('\\').replace('\u0000', '_')
    if (base.substringAfterLast('.', "").lowercase() in markdownExtensions) return base
    return when (mime?.substringBefore(';')?.trim()?.lowercase()) {
        "text/markdown", "text/x-markdown", "application/markdown", "application/x-markdown" ->
            base.ifBlank { "document" } + ".md"
        else -> null
    }
}

internal data class WorkspaceFilePage(val totalMatched: Long, val files: List<Pair<File, File>>)

/** Keep the same root and breadth-first name order as the desktop tool. */
internal fun scanWorkspacePage(
    roots: List<File>, query: String, offset: Long, limit: Int, countAll: Boolean = true
): WorkspaceFilePage {
    require(offset >= 0 && limit in 1..2000)
    val files = mutableListOf<Pair<File, File>>()
    var total = 0L
    for (root in roots) {
        val queue = ArrayDeque<File>()
        queue.add(root)
        while (queue.isNotEmpty()) {
            val children = queue.removeFirst().listFiles() ?: continue
            children.sortBy { it.name }
            for (child in children) {
                if (child.name.startsWith(".") || child.name == "node_modules" || Files.isSymbolicLink(child.toPath())) continue
                if (child.isDirectory) {
                    queue.add(child)
                    continue
                }
                if (!child.isFile || child.extension.lowercase() !in supportedArtExtensions) continue
                if (query.isNotEmpty() && !child.relativeTo(root).path.lowercase().contains(query)) continue
                total++
                if (total <= offset || files.size >= limit) continue
                files.add(root to child)
                if (!countAll && files.size == limit) return WorkspaceFilePage(total, files)
            }
        }
    }
    return WorkspaceFilePage(total, files)
}
