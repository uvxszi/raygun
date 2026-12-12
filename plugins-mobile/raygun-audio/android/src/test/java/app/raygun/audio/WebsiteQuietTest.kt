package app.raygun.audio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WebsiteQuietTest {
    @Test
    fun hidingCallsTheBridgesHookAndPausesMediaWithoutOne() {
        val script = quietScript(Quiet.HIDE)
        assertTrue(script.contains("Symbol.for('raygun.quiet')"))
        assertTrue(script.contains("h.hide()"))
        assertTrue(script.contains("querySelectorAll('video,audio,embed,object')"))
        // Frames of the same site are reached too.
        assertTrue(script.contains("q(f.contentWindow)"))
    }

    @Test
    fun showingNeverStartsMedia() {
        val script = quietScript(Quiet.SHOW)
        assertTrue(script.contains("h.show()"))
        assertFalse(script.contains("play"))
        assertFalse(script.contains("pause"))
    }

    @Test
    fun scriptsAreBalanced() {
        for (quiet in Quiet.values()) {
            val script = quietScript(quiet)
            assertTrue(script.count { it == '(' } == script.count { it == ')' })
            assertTrue(script.count { it == '{' } == script.count { it == '}' })
        }
    }
}
