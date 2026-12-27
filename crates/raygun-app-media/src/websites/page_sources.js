// Only remember addresses the player actually used. We never replay the site's
// API calls, keep response bodies or read a stream ahead of the player.
function playerSources(note, changed) {
  var objects = new Map();
  var media = new WeakMap();
  var buffers = new WeakMap();
  var parts = new WeakMap();
  var pending = false;
  function refresh() {
    if (pending) return;
    pending = true;
    setTimeout(function () {
      pending = false;
      changed();
    }, 150);
  }

  function playlist(text, url) {
    if (typeof text !== 'string') return;
    if (/^\s*(#EXTM3U|(?:<\?xml[^>]*>\s*)?<MPD[\s>])/i.test(text.slice(0, 512))) note(url);
  }

  // Remember an ArrayBuffer by identity only. It has to reach this particular
  // video's SourceBuffer before an address can become a download candidate.
  function remember(bytes, url, status, range, mime) {
    if (!bytes || !bytes.byteLength || !/^https?:\/\//i.test(url) || url.length > 4096) return;
    var head = new Uint8Array(bytes, 0, Math.min(512, bytes.byteLength));
    playlist(String.fromCharCode.apply(null, head), url);
    if (status !== 200 && status !== 206) return;
    var total = bytes.byteLength;
    var start = 0;
    if (status === 206) {
      var match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(range || '');
      if (!match) return;
      start = Number(match[1]);
      total = Number(match[3]);
      if (Number(match[2]) + 1 !== start + bytes.byteLength || total < start + bytes.byteLength)
        return;
    }
    if (!Number.isSafeInteger(total) || total < 512) return;
    // Reject detached initialization files and URL-selected fragments. Only a
    // complete resource or byte ranges of that same resource are candidates.
    if (/\.(?:m4s|cmf[av]|ts)(?:[?#]|$)|[?&](?:range|bytestart|byteend)=/i.test(url)) return;
    var header = String.fromCharCode.apply(null, head.subarray(4, 8));
    var webm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    if (!start && !webm && header !== 'ftyp') return;
    parts.set(bytes, {
      url: url,
      bytes: total,
      start: start,
      ranged: status === 206,
      mime: !start ? (webm ? 'video/webm' : 'video/mp4') : mime,
    });
  }

  // Also find playlists returned with no extension and an incorrect MIME.
  // Observe only the response formats the page already asked for.
  try {
    ['text', 'arrayBuffer'].forEach(function (method) {
      var original = Response.prototype[method];
      if (typeof original !== 'function') return;
      Response.prototype[method] = function () {
        var response = this;
        var result = original.apply(this, arguments);
        result.then(
          function (value) {
            try {
              if (method === 'text') playlist(value, response.url);
              else
                remember(
                  value,
                  response.url,
                  response.status,
                  response.headers.get('content-range'),
                  response.headers.get('content-type'),
                );
            } catch (error) {
              /* not a video */
            }
          },
          function () {},
        );
        return result;
      };
    });
  } catch (error) {
    /* unavailable in this frame */
  }

  function xhr(request) {
    if (request.responseType === 'arraybuffer') {
      remember(
        request.response,
        request.responseURL,
        request.status,
        request.getResponseHeader('content-range'),
        request.getResponseHeader('content-type'),
      );
    } else if (!request.responseType || request.responseType === 'text') {
      playlist(request.responseText, request.responseURL);
    }
  }

  try {
    var create = URL.createObjectURL;
    if (typeof create === 'function' && typeof MediaSource === 'function') {
      URL.createObjectURL = function (object) {
        var url = create.apply(this, arguments);
        if (object instanceof MediaSource) {
          var info = { tracks: [], ended: false };
          media.set(object, info);
          objects.set(url, info);
          if (objects.size > 128) objects.delete(objects.keys().next().value);
          object.addEventListener('sourceended', function () {
            info.ended = true;
            refresh();
          });
          object.addEventListener('sourceopen', function () {
            info.ended = false;
          });
        }
        return url;
      };
      var add = MediaSource.prototype.addSourceBuffer;
      MediaSource.prototype.addSourceBuffer = function (mime) {
        var buffer = add.apply(this, arguments);
        var info = media.get(this);
        if (info && info.tracks.length < 3) {
          var track = { sound: /^audio\//i.test(mime), first: null, invalid: false };
          info.tracks.push(track);
          buffers.set(buffer, track);
        }
        return buffer;
      };
      var append = SourceBuffer.prototype.appendBuffer;
      SourceBuffer.prototype.appendBuffer = function (data) {
        var result = append.apply(this, arguments);
        var track = buffers.get(this);
        if (!track || track.invalid) return result;
        var part = parts.get(data) || (data && parts.get(data.buffer));
        if (
          !part ||
          (!track.first && part.start) ||
          (track.first && (part.url !== track.first.url || part.bytes !== track.first.bytes))
        ) {
          track.invalid = true;
          refresh();
        } else if (!track.first) {
          track.first = part;
          refresh();
        }
        return result;
      };
    }
  } catch (error) {
    /* the normal file and playlist paths stay available */
  }

  function tracks(url) {
    var info = objects.get(url);
    if (
      !info ||
      info.tracks.length > 2 ||
      info.tracks.some(function (track) {
        return track.invalid || !track.first || (!track.first.ranged && !info.ended);
      })
    )
      return [];
    var video = info.tracks.filter(function (track) {
      return !track.sound;
    });
    var sound = info.tracks.filter(function (track) {
      return track.sound;
    });
    if (video.length !== 1 || sound.length > 1) return [];
    return video.concat(sound).map(function (track) {
      var file = track.first;
      return { url: file.url, bytes: file.bytes, mime: file.mime };
    });
  }
  return { xhr: xhr, tracks: tracks };
}
