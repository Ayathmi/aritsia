package com.aritsia.client

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.util.LruCache
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.roundToInt

/** Called on WebView's request threads. Cache encoded thumbnails only. */
internal class AlbumThumbnails {
    private val cache = object : LruCache<String, ByteArray>(8 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ByteArray) = value.size
    }

    fun read(source: File): ByteArray {
        val key = "${source.path}:${source.lastModified()}:${source.length()}"
        cache.get(key)?.let { return it }
        // Keep simultaneous cold requests from allocating multiple large decoders.
        return synchronized(this) {
            cache.get(key) ?: decode(source).also { cache.put(key, it) }
        }
    }

    private fun decode(source: File): ByteArray {
        require(source.length() <= 100L * 1024 * 1024)
        val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(source)) { decoder, info, _ ->
            val width = info.size.width
            val height = info.size.height
            require(width.toLong() * height <= 120_000_000L)
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val longest = maxOf(width, height)
            if (longest > 256) {
                val scale = 256.0 / longest
                decoder.setTargetSize(
                    (width * scale).roundToInt().coerceAtLeast(1),
                    (height * scale).roundToInt().coerceAtLeast(1)
                )
            }
        }
        try {
            val bytes = ByteArrayOutputStream()
            check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes))
            return bytes.toByteArray()
        } finally {
            bitmap.recycle()
        }
    }
}
