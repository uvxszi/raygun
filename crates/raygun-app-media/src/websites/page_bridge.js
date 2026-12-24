// Raygun's page bridge for its websites browser, injected into every frame before the page's
// own scripts (Android: `WebViewCompat.addDocumentStartJavaScript`; desktop: an initialization
// script). It carries data only, both ways:
// - what plays in the frame (its media elements and `navigator.mediaSession`), so the browser
//   can show media controls and keep a playing page going while it's off screen;
// - the browser's state (off screen, a call on) and its media controls, back to the page;
// - site scripts' offers (`raygunPage`, composed by `raygun_ext_host::site`), which go through
//   `post` here.
// The page can see and call all of it, as it could do the same itself: nothing here reaches
// Raygun beyond the messages, which the browser and Raygun check.
(function () {
  var HUB = Symbol.for('raygun.page');
  if (window[HUB]) return;
  var top = false;
  try {
    top = window === window.top;
  } catch (error) {
    top = false;
  }
  var android = !!(window.raygunBridge && typeof window.raygunBridge.postMessage === 'function');
  var desktop =
    !android &&
    top &&
    !!(
      window.chrome &&
      window.chrome.webview &&
      typeof window.chrome.webview.postMessage === 'function'
    );

  /**
   * WebView2 asks the window library's own handler first, and stops there when it fails, as it
   * does on anything but text in its own shape: so the message goes inside one of those, without
   * the key that would make it a command.
   */
  function asText(message) {
    return JSON.stringify({
      cmd: 'raygun_page',
      callback: 0,
      error: 0,
      payload: null,
      __TAURI_INVOKE_KEY__: '',
      raygunBridge: message,
    });
  }

  function post(message) {
    try {
      if (android) window.raygunBridge.postMessage(JSON.stringify(message));
      else if (desktop) window.chrome.webview.postMessage(asText(message));
    } catch (error) {
      /* the browser isn't listening */
    }
  }

  var state = Object.freeze({ background: false, call: false, audioActive: false });
  var listeners = [];
  function setState(next) {
    var fresh = Object.freeze({
      background: !!next.background,
      call: !!next.call,
      audioActive: !!next.audioActive,
    });
    var changed =
      fresh.background !== state.background ||
      fresh.call !== state.call ||
      fresh.audioActive !== state.audioActive;
    state = fresh;
    if (!changed) return;
    listeners.slice().forEach(function (listener) {
      try {
        listener(state);
      } catch (error) {
        console.error('[raygun] state listener', error);
      }
    });
  }

  var hub = Object.freeze({
    get state() {
      return state;
    },
    post: post,
    on: function (listener) {
      listeners.push(listener);
      return function () {
        var at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
  });
  try {
    Object.defineProperty(window, HUB, { value: hub });
  } catch (error) {
    return;
  }

  // ---- What plays ----

  var handlers = {};
  var session = navigator.mediaSession;
  if (session && typeof session.setActionHandler === 'function') {
    var setAction = session.setActionHandler;
    try {
      // The handlers the page sets are kept, so the browser's controls reach them as the
      // system's would.
      session.setActionHandler = function (action, handler) {
        handlers[action] = typeof handler === 'function' ? handler : null;
        schedule();
        return setAction.call(session, action, handler);
      };
    } catch (error) {
      /* left alone */
    }
    try {
      var described = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(session), 'metadata');
      if (described && described.get && described.set) {
        Object.defineProperty(session, 'metadata', {
          configurable: true,
          enumerable: true,
          get: function () {
            return described.get.call(session);
          },
          set: function (value) {
            described.set.call(session, value);
            schedule();
          },
        });
      }
    } catch (error) {
      /* metadata is read when reporting */
    }
  }

  var current = null;
  var last = '';
  var ticking = 0;
  var pending = false;

  function audible(media) {
    return !media.muted && media.volume > 0;
  }

  function artwork(metadata) {
    var list = (metadata && metadata.artwork) || [];
    var best = null;
    var bestSize = -1;
    for (var index = 0; index < list.length; index += 1) {
      var item = list[index] || {};
      var size = parseInt(String(item.sizes || '0').split('x')[0], 10) || 0;
      if (typeof item.src === 'string' && size > bestSize) {
        best = item.src;
        bestSize = size;
      }
    }
    if (!best) return null;
    try {
      var absolute = new URL(best, location.href).href;
      return /^https?:/.test(absolute) ? absolute : null;
    } catch (error) {
      return null;
    }
  }

  function report() {
    pending = false;
    var media = current;
    var playing = !!media && media.isConnected && !media.paused && !media.ended && audible(media);
    var paused =
      !!media &&
      media.isConnected &&
      media.paused &&
      !media.ended &&
      media.currentTime > 0 &&
      audible(media);
    var mode = playing ? 'playing' : paused ? 'paused' : 'none';
    var metadata = null;
    try {
      metadata = session && session.metadata;
    } catch (error) {
      metadata = null;
    }
    var actions = [];
    if (media) actions.push('play', 'pause', 'seekto');
    ['previoustrack', 'nexttrack'].forEach(function (action) {
      if (handlers[action]) actions.push(action);
    });
    var message = {
      type: 'media',
      state: mode,
      title: (metadata && metadata.title) || document.title || '',
      artist: (metadata && metadata.artist) || '',
      album: (metadata && metadata.album) || '',
      artwork: artwork(metadata),
      duration: media && isFinite(media.duration) ? media.duration : null,
      position: media ? media.currentTime : null,
      rate: media ? media.playbackRate : 1,
      actions: actions,
    };
    // Positions move on their own: they're sent with each change and every few seconds.
    var shape = JSON.stringify([
      mode,
      message.title,
      message.artist,
      message.album,
      message.artwork,
      message.duration,
      message.rate,
      actions,
    ]);
    if (shape !== last || mode === 'playing') {
      if (!(mode === 'none' && last === '')) post(message);
      last = mode === 'none' ? '' : shape;
    }
    if (mode === 'playing' && !ticking) {
      ticking = setInterval(report, 5000);
    } else if (mode !== 'playing' && ticking) {
      clearInterval(ticking);
      ticking = 0;
    }
  }

  function schedule() {
    if (pending) return;
    pending = true;
    setTimeout(report, 0);
  }

  [
    'play',
    'playing',
    'pause',
    'ended',
    'emptied',
    'durationchange',
    'ratechange',
    'seeked',
    'volumechange',
    'loadedmetadata',
  ].forEach(function (type) {
    document.addEventListener(
      type,
      function (event) {
        var media = event.target;
        if (!media || (media.tagName !== 'VIDEO' && media.tagName !== 'AUDIO')) return;
        if (type === 'play' || type === 'playing' || !current) current = media;
        if (media === current) schedule();
      },
      true,
    );
  });

  // ---- From the browser ----

  function control(message) {
    var action = message.action;
    var handler = handlers[action === 'stop' && !handlers.stop ? 'pause' : action];
    if (handler) {
      try {
        handler({ action: action, seekTime: message.seekTime });
        return;
      } catch (error) {
        console.error('[raygun] media session handler', error);
      }
    }
    var media = current;
    if (!media) return;
    if (action === 'play') {
      var started = media.play();
      if (started && typeof started.catch === 'function') started.catch(function () {});
    } else if (action === 'pause' || action === 'stop') {
      media.pause();
    } else if (action === 'seekto' && typeof message.seekTime === 'number') {
      media.currentTime = message.seekTime;
    }
  }

  // ---- Quiet while the tab is hidden (M46.59) ----
  // A tab leaving the screen (another tab shown) goes quiet in every frame: media elements and
  // plugin media pause, the page's Web Audio contexts are suspended, animations pause and, if the
  // page still counts as shown, animated pictures it may read are swapped for a still frame.
  // Shown again, animations and pictures come back; sound never starts again by itself.

  // Every audio context the page makes, from document start (the constructors wrapped).
  var contexts = [];
  ['AudioContext', 'webkitAudioContext', 'OfflineAudioContext'].forEach(function (name) {
    var Original = window[name];
    if (typeof Original !== 'function' || typeof Proxy !== 'function') return;
    try {
      var wrapped = new Proxy(Original, {
        construct: function (target, args, newTarget) {
          var made = Reflect.construct(target, args, newTarget);
          contexts.push(typeof WeakRef === 'function' ? new WeakRef(made) : made);
          return made;
        },
      });
      Object.defineProperty(window, name, {
        value: wrapped,
        configurable: true,
        writable: true,
      });
    } catch (error) {
      /* left alone */
    }
  });

  var hidden = false;
  var pausedAnimations = [];
  var stills = [];
  var STILL_TYPES = /\.(gif|webp|apng|png)([?#]|$)/i;
  var MOST_STILLS = 40;
  var MOST_PIXELS = 4000000;

  function suspendAudio() {
    var kept = [];
    contexts.forEach(function (entry) {
      var context = typeof entry.deref === 'function' ? entry.deref() : entry;
      if (!context || context.state === 'closed') return;
      kept.push(entry);
      // Offline contexts render to a buffer, never to the speakers.
      if (typeof context.startRendering === 'function') return;
      if (context.state === 'running' && typeof context.suspend === 'function') {
        try {
          var done = context.suspend();
          if (done && typeof done.catch === 'function') done.catch(function () {});
        } catch (error) {
          /* already going */
        }
      }
    });
    contexts = kept;
  }

  function pauseElements() {
    var all = document.querySelectorAll('video, audio, embed, object');
    for (var index = 0; index < all.length; index++) {
      try {
        if (typeof all[index].pause === 'function') all[index].pause();
      } catch (error) {
        /* a detached or odd element */
      }
    }
    if (current && !current.paused) {
      try {
        current.pause();
      } catch (error) {
        /* gone */
      }
    }
  }

  function pauseAnimations() {
    if (typeof document.getAnimations !== 'function') return;
    document.getAnimations().forEach(function (animation) {
      if (animation.playState !== 'running') return;
      try {
        animation.pause();
        pausedAnimations.push(animation);
      } catch (error) {
        /* finished meanwhile */
      }
    });
  }

  // Animated pictures stop on their own once the page is hidden; when it still counts as shown,
  // the ones it may read (not other sites' without CORS) become a still frame until it's back.
  function freezePictures() {
    if (!hidden || document.visibilityState === 'hidden') return;
    var pictures = document.querySelectorAll('img');
    for (var index = 0; index < pictures.length && stills.length < MOST_STILLS; index++) {
      var picture = pictures[index];
      var address = picture.currentSrc || picture.src || '';
      if (!STILL_TYPES.test(address) || !picture.complete || !picture.naturalWidth) continue;
      if (picture.naturalWidth * picture.naturalHeight > MOST_PIXELS) continue;
      try {
        var canvas = document.createElement('canvas');
        canvas.width = picture.naturalWidth;
        canvas.height = picture.naturalHeight;
        canvas.getContext('2d').drawImage(picture, 0, 0);
        var still = canvas.toDataURL('image/png');
        stills.push({
          picture: picture,
          src: picture.getAttribute('src'),
          srcset: picture.getAttribute('srcset'),
          still: still,
        });
        picture.removeAttribute('srcset');
        picture.src = still;
      } catch (error) {
        /* another site's picture: the canvas can't be read */
      }
    }
  }

  function thawPictures() {
    stills.forEach(function (kept) {
      // The page changed it meanwhile: its own wins.
      if (kept.picture.getAttribute('src') !== kept.still) return;
      if (kept.srcset !== null) kept.picture.setAttribute('srcset', kept.srcset);
      if (kept.src === null) kept.picture.removeAttribute('src');
      else kept.picture.setAttribute('src', kept.src);
    });
    stills = [];
  }

  function hide() {
    pauseElements();
    suspendAudio();
    if (hidden) return;
    hidden = true;
    pauseAnimations();
    setTimeout(freezePictures, 500);
  }

  function show() {
    if (!hidden) return;
    hidden = false;
    pausedAnimations.forEach(function (animation) {
      try {
        if (animation.playState === 'paused') animation.play();
      } catch (error) {
        /* gone */
      }
    });
    pausedAnimations = [];
    thawPictures();
  }

  // For the browser's own scripts in frames it reaches (no bridge message needed).
  try {
    Object.defineProperty(window, Symbol.for('raygun.quiet'), {
      value: Object.freeze({ hide: hide, show: show }),
    });
  } catch (error) {
    /* the bridge's messages still reach it */
  }

  function receive(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'state') setState(message);
    else if (message.type === 'control') control(message);
    else if (message.type === 'hide') hide();
    else if (message.type === 'show') show();
  }

  if (android) {
    window.raygunBridge.addEventListener('message', function (event) {
      try {
        receive(JSON.parse(event.data));
      } catch (error) {
        /* not one of the browser's */
      }
    });
  } else if (desktop) {
    try {
      Object.defineProperty(window, '__raygunPageReceive', { value: receive });
    } catch (error) {
      /* left out */
    }
  }
  post({ type: 'hello' });
})();
