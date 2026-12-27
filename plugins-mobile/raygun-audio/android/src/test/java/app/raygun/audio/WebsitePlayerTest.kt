package app.raygun.audio

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebsitePlayerTest {
    private val page = "https://player.example/watch"
    private val header = "1234ftypisom5678".toByteArray()

    @Test
    fun sweepOnlyRemovesAbandonedCaptures() {
        val folder = java.nio.file.Files.createTempDirectory("player-sweep").toFile()
        val now = System.currentTimeMillis()
        val old = now - 2 * 86_400_000L
        val id = java.util.UUID.randomUUID().toString()
        val unfinished = folder.resolve("$id.recording")
        val running = folder.resolve("${java.util.UUID.randomUUID()}.recording")
        val ready = folder.resolve(id)
        val other = folder.resolve("other.recording")
        val files = listOf(unfinished, running, ready, other)
        try {
            files.forEach { it.writeBytes(header) }
            files.filterNot { it == running }.forEach { assertTrue(it.setLastModified(old)) }
            sweepPlayerRecordings(folder, now)
            assertFalse(unfinished.exists())
            assertTrue(running.exists() && ready.exists() && other.exists())
        } finally {
            files.forEach { it.delete() }
            folder.delete()
        }
    }

    @Test
    fun playerWritesAreOrderedBoundedAndComplete() {
        val copy = PlayerBytes(32, "mp4")
        assertFalse(copy.accept(2, header))
        assertFalse(copy.accept(0, ByteArray(16)))
        assertFalse(copy.accept(0, ByteArray(36 * 1024 + 1)))
        assertTrue(copy.accept(0, header))
        assertFalse(copy.complete(16))
        assertFalse(copy.accept(0, header))
        assertFalse(copy.accept(16, ByteArray(17)))
        assertTrue(copy.accept(16, header))
        assertFalse(copy.complete(33))
        assertTrue(copy.complete(32))
        assertEquals(32L, copy.written)
    }

    @Test
    fun recorderHasNoUpfrontLengthButMustSupplyMedia() {
        val clip = PlayerBytes(null, "webm")
        assertFalse(clip.complete(0))
        assertFalse(clip.accept(0, header))
        assertTrue(clip.accept(0, byteArrayOf(0x1a, 0x45, 0xdf.toByte(), 0xa3.toByte()) + header))
        assertTrue(clip.complete(20))
    }

    @Test
    fun fallbackRequiresACapableUnprotectedPlayer() {
        val item = JSONObject().put("id", 2).put("record", "mp4").put("version", 4).put("muted", true)
        val loop = requireNotNull(parseVideo(item, "frame", page))
        assertTrue(loop.reachable && loop.muted)
        assertEquals(4, loop.version)
        assertEquals("mp4", loop.record)
        assertNull(parseVideo(item.put("record", "exe"), "frame", page)?.record)
        item.put("protected", true).put("record", "webm").put("blob", "blob:https://player.example/file")
        val protected = requireNotNull(parseVideo(item, "frame", page))
        assertFalse(protected.reachable)
        assertNull(protected.blob)
        assertNull(protected.record)
    }

    @Test
    fun thePlayersTracksStayTogether() {
        val picture = JSONObject().put("url", "$page?video").put("bytes", 32000L).put("mime", "video/mp4")
        val sound = JSONObject().put("url", "$page?audio").put("bytes", 1200L).put("mime", "video/mp4")
        val item = JSONObject().put("id", 5).put("tracks", JSONArray().put(picture).put(sound))
        val video = requireNotNull(parseVideo(item, "frame", page))
        val tracks = video.ask("ticket", "Agent", { null }).getJSONArray("tracks")
        assertEquals(2, tracks.length())
        assertEquals(1200L, tracks.getJSONObject(1).getLong("bytes"))
        assertTrue(video.with(listOf("$page/a.m3u8")).streams.isEmpty())
        sound.put("url", "file:///a.mp4")
        assertTrue(requireNotNull(parseVideo(item, "frame", page)).tracks.isEmpty())
    }

    @Test
    fun linkedAndInlineImagesHaveSeparateActions() {
        val item = JSONObject().put("image", true).put("imageType", "image/gif").put("record", "mp4")
        assertNull(parseVideo(item, "frame", page))
        val inline = requireNotNull(parseVideo(item.put("inline", true), "frame", page))
        assertTrue(inline.image && inline.inline)
        assertNull(inline.record)
        assertEquals("image/gif", inline.imageType)
        item.put("inline", false).put("sources", JSONArray().put(JSONObject().put("url", "$page/a.gif")))
        val linked = requireNotNull(parseVideo(item, "frame", page))
        assertEquals("$page/a.gif", linked.sources.single().url)
        assertFalse(linked.inline)
    }
}
