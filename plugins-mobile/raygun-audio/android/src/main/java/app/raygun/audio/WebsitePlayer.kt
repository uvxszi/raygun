package app.raygun.audio

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import androidx.webkit.JavaScriptReplyProxy
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.Executors

/** Only unfinished player transfers use this suffix. Keep active and queued files. */
internal fun sweepPlayerRecordings(folder: File, now: Long = System.currentTimeMillis()) {
    folder.listFiles().orEmpty().forEach { file ->
        if (file.extension != "recording" || !file.isFile) return@forEach
        if (runCatching { UUID.fromString(file.nameWithoutExtension).toString() }.getOrNull() != file.nameWithoutExtension) return@forEach
        val time = file.lastModified()
        if (time > 0 && now - time >= 86_400_000L) file.delete()
    }
}

/** A page can only send the next small piece of a file the person chose to save. */
internal class PlayerBytes(private val expected: Long?, private val extension: String) {
    var written = 0L
        private set

    fun accept(offset: Long, bytes: ByteArray): Boolean {
        val end = written + bytes.size
        if (offset != written || bytes.isEmpty() || bytes.size > 36 * 1024 || end > MAX_SIZE) return false
        if (expected != null && end > expected) return false
        if (offset == 0L) {
            val correct = when (extension) {
                "webm", "mkv" -> bytes.take(4) == listOf(0x1a, 0x45, 0xdf, 0xa3).map { it.toByte() }
                "mov", "mp4" -> bytes.size >= 8 && String(bytes, 4, 4, Charsets.US_ASCII) in listOf("ftyp", "moov", "mdat")
                "image" -> true // Raygun verifies the image signature before placing the file.
                else -> false
            }
            if (!correct) return false
        }
        written = end
        return true
    }

    fun complete(size: Long): Boolean = size >= 16 && size == written && (expected == null || written == expected)

    companion object {
        const val MAX_SIZE = 4L * 1024 * 1024 * 1024
    }
}

/**
 * Copies whole Blob/inline files and records playback in the selected frame. The
 * page never sees a path, a folder grant, or a download request. Disk work is
 * serialized away from the WebView thread. The next piece requires our reply.
 */
internal class WebsitePlayer(
    private val context: Context,
    private val changed: () -> Unit,
    private val notice: (String) -> Unit,
    private val ready: (JSONObject, JSONObject) -> Unit,
) {
    private class Save(
        val tab: BrowserTab,
        val port: JavaScriptReplyProxy,
        val frame: String,
        val token: String,
        val file: File,
        val request: JSONObject,
        val destination: JSONObject,
        val bytes: PlayerBytes,
        val recording: Boolean,
    ) {
        val partial = File(file.parentFile, "$token.recording")
        var output: FileOutputStream? = null
        var busy = false
        var waiting = false
        var last = SystemClock.elapsedRealtime()
        var moved = last

        fun tell(action: String, extra: JSONObject = JSONObject()) {
            port.tell(extra.put("type", "playerCommand").put("frame", frame).put("token", token).put("action", action).toString())
        }
    }

    private val disk = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var active: Save? = null
    val busy: Boolean get() = active != null
    val title: String? get() = active?.request?.text("name")
    val recording: Boolean get() = active?.recording == true
    val waiting: Boolean get() = active?.waiting == true

    init {
        disk.execute { sweepPlayerRecordings(filesFolder(context)) }
    }

    private val check = object : Runnable {
        override fun run() {
            val save = active ?: return
            val now = SystemClock.elapsedRealtime()
            if (now - save.last > 25_000 || now - save.moved > 600_000) {
                discard("The player stopped responding. Keep the page open and try again.")
            } else main.postDelayed(this, 2500)
        }
    }

    fun start(tab: BrowserTab, pages: PageVideos, spec: JSONObject, request: JSONObject, destination: JSONObject) {
        if (active != null) return notice("Finish the current save in Downloads first")
        val frame = spec.optString("frame")
        val port = pages.port(frame) ?: return notice("The page changed. Try again.")
        val token = UUID.randomUUID().toString()
        val mode = spec.optString("mode")
        val ext = if (mode == "image") "image" else request.optJSONObject("video")?.optJSONObject("pick")?.text("extension") ?: return
        val expected = spec.optLong("bytes").takeIf { it > 0 }
        if (expected != null && expected > PlayerBytes.MAX_SIZE) return notice("This file exceeds the 4 GB player limit")
        val save = Save(
            tab, port, frame, token, File(filesFolder(context), token), request, destination,
            PlayerBytes(expected, ext), mode == "start" || mode == "here",
        )
        active = save
        changed()
        main.postDelayed(check, 2500)
        save.tell("begin", JSONObject().put("mode", mode).put("id", spec.optInt("id")).put("version", spec.optInt("version"))
            .put("audio", spec.text("audio")))
        notice(if (save.recording) "Recording playback. Stop and save in Downloads." else "Saving the file from the page…")
    }

    fun message(tab: BrowserTab, port: JavaScriptReplyProxy, message: JSONObject) {
        val save = active ?: return
        if (tab !== save.tab || port !== save.port || message.text("frame") != save.frame || message.text("token") != save.token) return
        save.last = SystemClock.elapsedRealtime()
        when (message.optString("kind")) {
            "ping" -> return
            "wait", "playing" -> {
                val waiting = message.optString("kind") == "wait"
                if (!save.recording || save.waiting == waiting || save.busy || save.bytes.written != 0L) return
                save.waiting = waiting
                changed()
                notice(if (waiting) "Tap Play in the video to start recording." else "Recording playback. Stop and save in Downloads.")
            }
            "error" -> if (save.request.optBoolean("image")) {
                discard("The page couldn't supply that image. Reload the page and try again.")
            } else discard(when (message.text("reason")) {
                "protected" -> VideoWords.PROTECTED
                "changed" -> "The player changed. Play the video and try again."
                "seek" -> "This player couldn't restart. Try recording from here."
                "play" -> "Start playback on the page before recording."
                "volume" -> "Raise the volume in the video player before recording with sound."
                "empty" -> "There was no video to save"
                "slow" -> "The file couldn't be written fast enough"
                else -> "This player couldn't supply the file. Try a direct download."
            })
            "part" -> {
                val encoded = message.text("data") ?: return discard("The file is unreadable")
                val offset = message.optLong("offset", -1L)
                if (save.busy || encoded.length > 48 * 1024) return discard("The file is unreadable")
                save.busy = true
                disk.execute {
                    val result = runCatching {
                        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
                        require(save.bytes.accept(offset, bytes))
                        val output = save.output ?: run {
                            save.file.parentFile?.mkdirs()
                            require(save.partial.createNewFile())
                            FileOutputStream(save.partial).also { save.output = it }
                        }
                        output.write(bytes)
                        save.bytes.written
                    }
                    main.post {
                        if (active === save) {
                            save.busy = false
                            save.moved = SystemClock.elapsedRealtime()
                            val next = result.getOrNull()
                            if (next == null) discard("Can't write this file. Check available space and the 4 GB player limit.")
                            else save.tell("ack", JSONObject().put("offset", next))
                        }
                    }
                }
            }
            "end" -> {
                if (save.busy || !save.bytes.complete(message.optLong("size"))) return discard("The file was incomplete")
                save.busy = true
                disk.execute {
                    val success = runCatching {
                        save.output?.close()
                        check(save.partial.renameTo(save.file))
                    }.isSuccess
                    main.post {
                        if (active === save) {
                            if (!success) discard("The file couldn't be written")
                            else {
                                active = null
                                main.removeCallbacks(check)
                                changed()
                                ready(save.request.put("localFile", save.file.path).put("size", save.bytes.written), save.destination)
                            }
                        }
                    }
                }
            }
        }
    }

    fun stop(save: Boolean) {
        if (save && recording) active?.tell("save") else discard()
    }

    fun leave(tab: BrowserTab) {
        if (active?.tab === tab) discard("The page changed. The unfinished save was discarded.")
    }

    private fun discard(reason: String? = null) {
        val save = active ?: return
        active = null
        main.removeCallbacks(check)
        save.tell("cancel")
        disk.execute {
            runCatching { save.output?.close() }
            save.partial.delete()
            save.file.delete()
        }
        changed()
        if (reason != null) notice(reason)
    }

    fun close() {
        discard()
        disk.shutdown()
    }
}
