// Installed in the video finder's closure, once per document. The page gets no
// filesystem access. It can only send bounded pieces to a transfer the native
// window has already approved for one frame, element and source.
function playerFiles(frame, post, find, entryOf, changed) {
  var port = window.raygunBridge || (window.chrome && window.chrome.webview);
  var current = null;
  var PIECE = 36 * 1024;
  // In the main WebView2 document, every postMessage also goes through
  // Tauri's command parser. Give the app one slot it can read directly
  // during an approved save. Iframes and Android have dedicated channels.
  var pending = null;
  var readable = false;
  if (!window.raygunBridge && window === window.top) {
    try {
      Object.defineProperty(window, Symbol.for('raygun.player.read'), {
        value: function () {
          var piece = pending;
          pending = null;
          return piece;
        },
      });
      readable = true;
    } catch (error) {
      /* the normal message channel still works */
    }
  }
  var limit = 16 * 1024 * 1024;
  var objects = new Map();
  var type = '';
  try {
    // Prefer a file that plays in the system player. The browser decides which
    // encoders are available. Never ask for the microphone or the screen.
    type =
      [
        'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
        'video/webm;codecs=vp8,opus',
        'video/webm;codecs=vp9,opus',
        'video/webm',
      ].find(function (mime) {
        return MediaRecorder.isTypeSupported(mime);
      }) || '';
  } catch (error) {
    // A whole Blob can still be saved on browsers without MediaRecorder.
  }

  // MediaSource and a complete file both get blob: URLs. Remember which ones
  // really were files, without keeping a site's video library alive ourselves.
  try {
    var create = URL.createObjectURL;
    if (typeof create === 'function') {
      URL.createObjectURL = function (object) {
        var url = create.apply(this, arguments);
        try {
          if (object instanceof Blob && object.size > 0) {
            objects.set(url, {
              size: object.size,
              type: object.type,
              ref: typeof WeakRef === 'function' ? new WeakRef(object) : null,
            });
            if (objects.size > 128) objects.delete(objects.keys().next().value);
          }
        } catch (error) {
          /* page's object remains usable */
        }
        return url;
      };
    }
  } catch (error) {
    /* the page owns the function */
  }

  function whole(url) {
    if (!url || !/^blob:/i.test(url)) return null;
    var known = objects.get(url);
    try {
      var blob =
        (window.__raygunFile && window.__raygunFile(url).blob) ||
        (known && known.ref && known.ref.deref());
      if (blob instanceof Blob) return { blob: blob, size: blob.size, type: blob.type };
    } catch (error) {
      /* can still try the original object URL */
    }
    return known || null;
  }

  function source(video) {
    if (video.tagName !== 'VIDEO') return imageAddress(video);
    return video.currentSrc || video.getAttribute('src') || '';
  }

  // A feed can reuse one element across many clips. Never start a save for a
  // different source while a menu or the folder picker was open.
  function describe(video) {
    var entry = entryOf(video);
    var url = source(video);
    if (entry.address !== url || entry.page !== location.href) {
      entry.address = url;
      entry.page = location.href;
      entry.version = (entry.version || 0) + 1;
      delete entry.preview;
    }
    var blocked = entry.encrypted || video.mediaKeys || video.srcObject || !url;
    var record =
      !blocked &&
      video.readyState >= 1 &&
      video.videoWidth > 0 &&
      typeof video.captureStream === 'function' &&
      type &&
      /^(blob:|https?:|data:video\/)/i.test(url);
    return {
      version: entry.version,
      file: !blocked && whole(url),
      record: record ? (type.startsWith('video/mp4') ? 'mp4' : 'webm') : '',
    };
  }

  function send(task, kind, more) {
    var packet = Object.assign({ type: 'playerFile', token: task.token, kind: kind }, more);
    if (!task.pull) post(packet);
    else if (!pending || kind !== 'ping') pending = packet;
  }

  function clean(task) {
    if (current !== task) return;
    current = null;
    clearInterval(task.timer);
    clearTimeout(task.timeout);
    task.events.forEach(function (pair) {
      task.video.removeEventListener(pair[0], pair[1], true);
    });
    if (task.fail) task.fail();
    if (task.recorder && task.recorder.state !== 'inactive') {
      try {
        task.recorder.stop();
      } catch (error) {
        /* already ended */
      }
    }
    if (task.stream)
      task.stream.getTracks().forEach(function (track) {
        track.stop();
      });
    if (task.audio) {
      task.audio.node.disconnect();
      task.audio.output.stream.getTracks().forEach(function (track) {
        track.stop();
      });
      task.audio.context.close().catch(function () {});
    }
    if (task.loop && task.url === source(task.video)) task.video.loop = true;
    if (task.restoreMute) task.video.muted = true;
    changed();
  }

  function abort(task, reason) {
    if (current !== task) return;
    clean(task);
    send(task, 'error', { reason: reason });
  }

  function valid(task) {
    if (current !== task) return false;
    var video = task.video;
    if (entryOf(video).encrypted || video.mediaKeys || video.srcObject) {
      abort(task, 'protected');
      return false;
    }
    return true;
  }

  // One outstanding piece per transfer. Even a multi-hour recording is never
  // collected into one Blob or sent as an unbounded web message.
  async function write(task, blob) {
    // WebView2's direct reader does not share Android's 64 KiB message ceiling.
    var step = task.pull ? 192 * 1024 : PIECE;
    for (var at = 0; at < blob.size; at += step) {
      if (!valid(task)) return;
      var bytes = new Uint8Array(await blob.slice(at, at + step).arrayBuffer());
      if (!valid(task)) return;
      var text = '';
      for (var i = 0; i < bytes.length; i += 8192) {
        text += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      }
      await new Promise(function (resolve, reject) {
        task.ack = resolve;
        task.fail = reject;
        task.timeout = setTimeout(function () {
          abort(task, 'slow');
        }, 15000);
        send(task, 'part', { offset: task.bytes, data: btoa(text) });
        task.bytes += bytes.length;
      });
    }
  }

  function complete(task) {
    if (!valid(task)) return;
    if (!task.bytes) return abort(task, 'empty');
    clean(task);
    send(task, 'end', { size: task.bytes });
  }

  async function copy(task, file) {
    var image = task.video.tagName !== 'VIDEO';
    if (!file && !(image && /^(blob:|data:image\/)/i.test(task.url))) return abort(task, 'changed');
    var blob =
      (file && file.blob) ||
      (await fetch(task.url).then(function (response) {
        return response.blob();
      }));
    if (file && blob.size !== file.size) return abort(task, 'changed');
    await write(task, blob);
    complete(task);
  }

  function listen(task, name, fn, once) {
    task.events.push([name, fn]);
    task.video.addEventListener(name, fn, {
      capture: true,
      once: !!once,
    });
  }

  function finish(task) {
    if (!valid(task) || task.finishing) return;
    task.finishing = true;
    if (!task.recorder) return abort(task, 'empty');
    if (task.recorder.state !== 'inactive') task.recorder.stop();
  }

  // A tap on a native Android sheet is not a tap inside the page. If the
  // WebView asks for one, wait with the recorder off until the player starts.
  async function playOnPage(task) {
    var video = task.video;
    try {
      await video.play();
      return true;
    } catch (error) {
      if (!valid(task)) return false;
      if (!error || error.name !== 'NotAllowedError') {
        abort(task, 'play');
        return false;
      }
    }
    if (!video.paused) return true;
    send(task, 'wait');
    await new Promise(function (resolve, reject) {
      task.fail = reject;
      task.timeout = setTimeout(function () {
        abort(task, 'play');
      }, 60000);
      listen(
        task,
        'playing',
        function () {
          clearTimeout(task.timeout);
          task.fail = null;
          resolve();
        },
        true,
      );
    });
    if (!valid(task)) return false;
    send(task, 'playing');
    return true;
  }

  async function record(task, fromStart, audio) {
    var video = task.video;
    if (!describe(video).record) return abort(task, 'unavailable');
    if (fromStart && !isFinite(video.duration)) return abort(task, 'changed');
    // Many short-form players loop instead of dispatching ended. Request one
    // pass, restore looping afterwards, and also watch for a scripted rewind.
    task.check = function () {
      if (task.url !== source(video) || task.page !== location.href || !video.isConnected) {
        abort(task, 'changed');
      }
    };
    task.loop = video.loop;
    if (task.loop) video.loop = false;
    if (fromStart || video.ended) {
      video.pause();
      video.currentTime = 0;
      if (video.seeking) {
        await new Promise(function (resolve, reject) {
          task.fail = reject;
          task.timeout = setTimeout(function () {
            abort(task, 'seek');
          }, 15000);
          listen(
            task,
            'seeked',
            function () {
              clearTimeout(task.timeout);
              task.fail = null;
              resolve();
            },
            true,
          );
        });
        if (!valid(task)) return;
        if (video.currentTime > 0.5) return abort(task, 'seek');
      }
    }
    if (source(video) !== task.url || location.href !== task.page) return abort(task, 'changed');
    // Android WebView can expose an audio track that supplies no samples while
    // muted. Only change this element on an explicit "Turn on player sound" tap.
    if (audio === 'unmute') {
      if (video.volume === 0) return abort(task, 'volume');
      if (video.muted) {
        task.restoreMute = true;
        video.muted = false;
      }
    }
    if (window.raygunBridge && video.paused) {
      if (!(await playOnPage(task)) || !valid(task)) return;
      task.check();
      if (current !== task) return;
    }
    var stream = (task.stream = video.captureStream());
    var picture = stream.getVideoTracks()[0];
    if (!picture || picture.readyState === 'ended') return abort(task, 'unavailable');
    if (audio === 'unmute' && video.muted) return abort(task, 'volume');
    var selected = audio === 'silent' ? new MediaStream([picture]) : stream;
    // Some WebViews deliver buffered audio in bursts or reset timestamps when
    // a stalled player resumes. Keep the captured audio on a real-time clock,
    // with no connection to speakers or microphone.
    if (selected.getAudioTracks().length && typeof AudioContext === 'function') {
      var context;
      try {
        context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
        if (context.state === 'running') {
          var node = context.createMediaStreamSource(selected);
          var output = context.createMediaStreamDestination();
          node.connect(output);
          selected = new MediaStream([picture, output.stream.getAudioTracks()[0]]);
          task.audio = { context: context, node: node, output: output };
        } else context.close().catch(function () {});
      } catch (error) {
        if (context) context.close().catch(function () {});
      }
    }
    var recorder = (task.recorder = new MediaRecorder(selected, {
      mimeType: type,
      videoBitsPerSecond: Math.min(
        12000000,
        Math.max(1800000, video.videoWidth * video.videoHeight * 4),
      ),
      audioBitsPerSecond: 160000,
    }));
    var writing = Promise.resolve();
    var queued = 0;
    var last = video.currentTime;
    var moved = Date.now();
    recorder.ondataavailable = function (event) {
      if (current !== task || !event.data.size) return;
      queued += event.data.size;
      if (queued > limit) return abort(task, 'slow');
      writing = writing
        .then(async function () {
          await write(task, event.data);
          queued -= event.data.size;
        })
        .catch(function () {
          abort(task, 'failed');
        });
    };
    recorder.onerror = function () {
      abort(task, 'failed');
    };
    recorder.onstop = function () {
      if (!task.finishing && !video.ended) return abort(task, 'changed');
      writing.then(function () {
        complete(task);
      });
    };
    // A player waiting for its next segment is still "playing" as far as
    // .paused is concerned. Stop the recorder clock during a buffer underrun.
    var buffering = false;
    task.check = function (event) {
      if (!valid(task) || task.finishing) return;
      if (task.url !== source(video) || task.page !== location.href || !video.isConnected) {
        return abort(task, 'changed');
      }
      if (video.ended || video.currentTime + 0.35 < last) return finish(task);
      var began = event && event.type === 'playing';
      if (event && event.type === 'waiting') buffering = true;
      else if (began || (video.readyState >= 3 && video.currentTime > last)) buffering = false;
      if (!video.paused && !buffering && (began || video.currentTime > last)) {
        moved = Date.now();
        if (recorder.state === 'paused') recorder.resume();
      } else if (
        (video.paused || buffering || Date.now() - moved > 1000) &&
        recorder.state === 'recording'
      ) {
        recorder.pause();
      }
      last = video.currentTime;
    };
    listen(task, 'ended', function () {
      finish(task);
    });
    listen(task, 'waiting', task.check);
    listen(task, 'playing', task.check);
    listen(task, 'pause', task.check);
    listen(task, 'timeupdate', task.check);
    listen(task, 'seeking', task.check);
    listen(task, 'error', function () {
      abort(task, 'failed');
    });
    listen(task, 'emptied', function () {
      if (!task.finishing) abort(task, 'changed');
    });
    recorder.start(750);
    if (video.paused) {
      try {
        await video.play();
      } catch (error) {
        if (!task.finishing) abort(task, 'play');
      }
    }
  }

  function receive(message) {
    if (!message || message.type !== 'playerCommand' || message.frame !== frame) return;
    var task = current;
    if (message.action !== 'begin') {
      if (!task || task.token !== message.token) return;
      if (message.action === 'ack' && task.ack && task.bytes === message.offset) {
        clearTimeout(task.timeout);
        task.ack();
        task.ack = task.fail = null;
      } else if (message.action === 'save') finish(task);
      else if (message.action === 'cancel') abort(task, 'cancel');
      return;
    }
    if (task || !message.token) return;
    var video = find(message.id);
    task = { token: message.token, video: video, bytes: 0, events: [] };
    if (message.pull && readable) {
      pending = null;
      send(task, 'ready');
      task.pull = true;
    }
    if (!video || !video.isConnected || describe(video).version !== message.version) {
      return send(task, 'error', { reason: 'changed' });
    }
    current = task;
    task.url = source(video);
    task.page = location.href;
    if (!valid(task)) return;
    listen(task, 'encrypted', function () {
      abort(task, 'protected');
    });
    var lastPing = 0;
    task.timer = setInterval(function () {
      if (!valid(task)) return;
      if (task.check) task.check();
      if (current === task && Date.now() - lastPing >= 4000) {
        send(task, 'ping');
        lastPing = Date.now();
      }
    }, 300);
    var job =
      message.mode === 'file' || message.mode === 'image'
        ? copy(task, whole(task.url))
        : record(task, message.mode === 'start', message.audio);
    job.catch(function () {
      abort(task, 'unavailable');
    });
  }

  if (port && typeof port.addEventListener === 'function') {
    port.addEventListener('message', function (event) {
      try {
        receive(typeof event.data === 'string' ? JSON.parse(event.data) : event.data);
      } catch (error) {
        /* unrelated page message */
      }
    });
  }
  window.addEventListener('pagehide', function () {
    if (current) abort(current, 'changed');
  });
  return describe;
}
