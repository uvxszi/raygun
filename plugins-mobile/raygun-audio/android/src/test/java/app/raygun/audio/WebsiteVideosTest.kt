package app.raygun.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WebsiteVideosTest {
    @Test
    fun lengthsReadAsOnPlayers() {
        assertEquals("4:05", VideoWords.length(245.2))
        assertEquals("1:02:03", VideoWords.length(3723.0))
    }

    @Test
    fun playlistsAreToldByTheirPath() {
        assertTrue(VideoWords.playlist("https://media.example.org/a/master.m3u8?token=1"))
        assertTrue(VideoWords.playlist("https://media.example.org/a.MPD"))
        assertTrue(VideoWords.playlist("https://media.example.org/a.ism/manifest.mpd/x"))
        assertFalse(VideoWords.playlist("https://stats.example.org/seen?url=https://media.example.org/a.m3u8"))
        assertFalse(VideoWords.playlist("https://media.example.org/a.mpdx"))
        assertFalse(VideoWords.playlist("https://media.example.org/a.mp4"))
    }

    @Test
    fun aFileThePageMadeIsOfferedAsItIsFirst() {
        val webm = VideoWords.madeFormats("video/webm;codecs=vp9")
        assertEquals(listOf("original", "mp4", "mkv", "m4a", "mp3"), webm.map { it.id })
        assertEquals("webm", webm.first().extension)
        // The same format isn't offered twice.
        assertEquals(listOf("original", "mkv", "m4a", "mp3"), VideoWords.madeFormats("video/mp4").map { it.id })
        assertEquals(listOf("m4a", "mp3"), webm.filter { it.sound }.map { it.id })
    }

    @Test
    fun framesAreMatchedByTheirPage() {
        assertTrue(VideoWords.samePage("https://player.example.org/embed/1?autoplay=1", "https://player.example.org/embed/1#t=3"))
        assertFalse(VideoWords.samePage("https://player.example.org/embed/1", "https://player.example.org/embed/2"))
    }
}
