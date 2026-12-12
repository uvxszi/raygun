package app.raygun.audio

/** What a tab's frames are told when it leaves the screen, or comes back (M46.59). */
internal enum class Quiet(val call: String) {
    /** Media, Web Audio and animations stop; pictures freeze when the page still counts as shown. */
    HIDE("hide"),

    /** Animations and pictures come back; sound never starts again by itself. */
    SHOW("show"),
}

/**
 * The script run in a tab's main frame for [quiet]: it reaches that frame and every frame of the
 * same site in it and calls the page bridge's hook there (`Symbol.for('raygun.quiet')`). Frames
 * of other sites hear the bridge's own message. A frame without the bridge only gets its media
 * elements paused (on hide).
 */
internal fun quietScript(quiet: Quiet): String {
    val fallback = if (quiet == Quiet.HIDE) {
        "else{w.document.querySelectorAll('video,audio,embed,object').forEach(function(m){try{if(m.pause)m.pause()}catch(e){}})}"
    } else {
        ""
    }
    return "(function(){function q(w){try{var h=w[Symbol.for('raygun.quiet')];" +
        "if(h){h.${quiet.call}()}$fallback" +
        "w.document.querySelectorAll('iframe').forEach(function(f){try{if(f.contentWindow&&f.contentDocument)q(f.contentWindow)}catch(e){}})" +
        "}catch(e){}}q(window)})()"
}
