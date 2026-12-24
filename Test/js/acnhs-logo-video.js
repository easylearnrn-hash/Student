/* acnhs-logo-video.js — plays the animated logo even where the browser blocks video autoplay
   (Safari "Never Auto-Play", iPhone Low Power Mode). Used by test.html and student-portal.html.

   <video data-logo-video data-src="clip.mp4" data-anim="clip.webp" poster="first-frame.jpg"
          [data-still="still.jpg"] [data-still-style="css for the built-in seal"] [data-play-in-view] muted playsinline preload="none">

   Order: video -> animated WebP of the same clip -> still logo
   (data-still if given, otherwise the built-in seal, window.ACNHS_LOGO_DATA_URL).
   "Reduce motion" goes straight to the still logo. */
(function () {
  var WAIT_SECONDS = 5;

  function setup(v) {
    var finished = false;   // the video has played, or has been replaced
    var started = false;
    var inView = !v.hasAttribute('data-play-in-view');
    var waited = 0;
    var watchdog = null;

    function replaceWithImage(img, css) {
      ['id', 'class', 'role', 'tabindex', 'onclick', 'onkeydown'].forEach(function (a) {
        if (v.hasAttribute(a)) img.setAttribute(a, v.getAttribute(a));
      });
      img.alt = v.getAttribute('aria-label') || '';
      img.style.cssText = css;
      v.replaceWith(img);
      v.removeAttribute('src');
      v.load(); // stops any download still running
    }

    function stopWatching() {
      finished = true;
      clearInterval(watchdog);
    }

    function setStill(img) {
      function builtInSeal() {
        img.onerror = null;
        img.src = window.ACNHS_LOGO_DATA_URL || v.poster;
        img.style.cssText = v.getAttribute('data-still-style') || v.style.cssText;
      }
      if (!v.hasAttribute('data-still')) return builtInSeal();
      img.onerror = builtInSeal;
      img.src = v.getAttribute('data-still');
    }

    function showStill() {
      stopWatching();
      var img = new Image();
      replaceWithImage(img, v.style.cssText);
      setStill(img);
    }

    function showAnimatedImage() {
      if (finished) return;
      stopWatching();
      var url = v.getAttribute('data-anim');
      // The first frame takes over at once, so iPhones don't show their play button over the blocked video.
      var img = new Image();
      img.src = v.poster;
      replaceWithImage(img, v.style.cssText);

      function swap(src) {
        var anim = new Image();
        anim.onload = function () { img.src = src; };
        anim.onerror = function () { setStill(img); };
        anim.src = src;
      }
      // A fresh blob URL makes the image start from its first frame on every visit, only once fully downloaded.
      fetch(url)
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.blob(); })
        .then(function (b) { swap(URL.createObjectURL(b)); })
        .catch(function () { swap(url); }); // e.g. a page opened from disk, where fetch is not allowed
    }

    function tryPlay() {
      if (finished || !inView || document.hidden || v.ended) return;
      if (!started) {
        started = true;
        v.src = v.getAttribute('data-src');
        watchdog = setInterval(checkProgress, 1000);
      }
      var p = v.play();
      if (p && p.catch) p.catch(function (e) {
        // Other rejections are a pause (AbortError) or a broken file, which the error event handles.
        if (e && e.name === 'NotAllowedError') showAnimatedImage();
      });
    }

    function checkProgress() {
      if (finished) return clearInterval(watchdog);
      if (v.currentTime > 0) return clearInterval(watchdog); // it is playing
      if (document.hidden || !inView) { waited = 0; return; }
      if (++waited >= WAIT_SECONDS) showAnimatedImage();
    }

    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return showStill();

    v.muted = true;
    v.addEventListener('error', showAnimatedImage);
    v.addEventListener('progress', function () { if (v.readyState < 3) waited = 0; }); // still downloading
    document.addEventListener('visibilitychange', function () {
      if (finished) return;
      if (document.hidden) { if (started && !v.paused) v.pause(); } else tryPlay();
    });

    if (!inView && 'IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        inView = entries[entries.length - 1].isIntersecting;
        if (finished) return;
        if (inView) tryPlay(); else if (started && !v.paused) v.pause();
      }, { threshold: 0.6 }).observe(v);
    } else {
      inView = true;
      tryPlay();
    }
  }

  document.querySelectorAll('video[data-logo-video]').forEach(setup);
})();
