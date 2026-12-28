package app.raygun.audio

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebsiteVideoHoldTest {
    private fun press() = VideoSlide(180f, 320f, 8)

    @Test
    fun aHoldAndReleaseOrSmallFingerJitterNeverDownload() {
        val slide = press()
        assertTrue(slide.move(182f, 321f))
        val target = requireNotNull(slide.arm(360, 640, 1f))
        assertEquals(238f, target.x, 0f)
        assertEquals(262f, target.y, 0f)
        assertTrue(slide.move(185f, 315f))
        assertFalse(slide.dragging)
        assertFalse(slide.accepts(185f, 315f))
        // A release on the target without a drag event does not count either.
        assertFalse(slide.accepts(target.x, target.y))
    }

    @Test
    fun aTapOrScrollBeforeTheTimeoutDoesNotStartDragging() {
        val slide = press()
        assertFalse(slide.move(193f, 309f))
        assertFalse(slide.dragging)
        assertFalse(slide.accepts(238f, 262f))
    }

    @Test
    fun afterTheTimeoutNormalSeeksAndScrollsStillBelongToThePlayer() {
        for ((dx, dy) in listOf(24 to 1, -24 to 1, 1 to 24, 1 to -24, -16 to 16)) {
            val slide = press()
            assertNotNull(slide.arm(360, 640, 1f))
            assertFalse(slide.move(slide.x + dx, slide.y + dy))
            assertFalse(slide.dragging)
        }
    }

    @Test
    fun onlyReleasingInsideTheCircleCountsEvenAfterEnteringAndLeaving() {
        val slide = press()
        val target = requireNotNull(slide.arm(360, 640, 1f))
        assertTrue(slide.move(195f, 301f))
        assertTrue(slide.dragging)
        assertFalse(slide.accepts(195f, 301f))
        assertTrue(slide.move(target.x, target.y))
        assertTrue(slide.accepts(target.x, target.y))
        assertTrue(slide.accepts(target.x + target.radius, target.y))
        assertFalse(slide.accepts(target.x + target.radius, target.y + target.radius))
        assertTrue(slide.move(slide.x, slide.y))
        assertFalse(slide.accepts(slide.x, slide.y))
    }

    @Test
    fun theTargetMirrorsAtEdgesAndStaysReachableOnDenseAndLandscapeScreens() {
        for ((width, height) in listOf(1080 to 1920, 1920 to 1080)) {
            for (x in listOf(0f, width.toFloat())) {
                for (y in listOf(0f, height.toFloat())) {
                    val slide = VideoSlide(x, y, 24)
                    val target = requireNotNull(slide.arm(width, height, 3f))
                    assertEquals(72, target.radius)
                    assertTrue(target.x - target.radius >= 0 && target.x + target.radius <= width)
                    assertTrue(target.y - target.radius >= 0 && target.y + target.radius <= height)
                    assertFalse(target.contains(x, y))
                    assertTrue(slide.move(target.x, target.y))
                    assertTrue(slide.accepts(target.x, target.y))
                }
            }
        }
    }

    @Test
    fun noTargetInAViewportTooSmallToSafelySlide() {
        assertNull(VideoSlide(20f, 250f, 8).arm(50, 640, 1f))
        assertNull(VideoSlide(43f, 43f, 8).arm(86, 86, 1f))
    }

    @Test
    fun releaseRequiresTheSameClipButAllowsPlaybackToContinue() {
        val video = requireNotNull(
            parseVideo(JSONObject().put("id", 1).put("version", 3), "frame", "https://example.org/watch?v=1"),
        )
        val another = video.copy(id = 2)
        val before = listOf(video)
        for (changed in listOf(
            another, video.copy(version = 4), video.copy(frame = "other"),
            video.copy(page = "https://example.org/watch?v=2"), video.copy(protected = true),
            video.copy(blob = "blob:https://example.org/movie"),
            video.copy(sources = listOf(VideoSource("https://example.org/movie.mp4", "", ""))),
        )) {
            assertFalse(VideoWords.sameSelection(before, listOf(changed)))
        }
        assertFalse(VideoWords.sameSelection(before, emptyList()))
        assertFalse(VideoWords.sameSelection(before, listOf(video, another)))
        val playing = video.copy(playing = true, area = 100.0, title = "Now playing")
        assertTrue(VideoWords.sameSelection(before, listOf(playing)))
        assertTrue(VideoWords.sameSelection(listOf(video, another), listOf(another, playing)))
    }
}
