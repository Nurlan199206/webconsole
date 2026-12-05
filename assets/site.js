(function () {
  'use strict';
  var root = document.documentElement;
  root.classList.remove('no-js');
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Theme: the saved choice, else the system preference.
  var saved = null;
  try { saved = localStorage.getItem('site-theme'); } catch (e) { /* private mode */ }
  if (!saved && window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches) saved = 'light';
  if (saved) root.setAttribute('data-theme', saved);
  var themeBtn = document.getElementById('theme');
  if (themeBtn) themeBtn.addEventListener('click', function () {
    var next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('site-theme', next); } catch (e) { /* private mode */ }
  });

  // Menu of narrow screens.
  var menu = document.getElementById('menu'), links = document.getElementById('links');
  if (menu && links) menu.addEventListener('click', function () {
    var open = links.classList.toggle('open');
    menu.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  // Things rise into place when they come into view.
  var reveals = Array.prototype.slice.call(document.querySelectorAll('.reveal'));
  if (reveals.length) {
    if (!('IntersectionObserver' in window) || reduce) {
      reveals.forEach(function (el) { el.classList.add('in'); });
    } else {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
      reveals.forEach(function (el) { io.observe(el); });
    }
  }

  // The showcase: a click on a line shows its picture and its words; left alone it goes on by itself.
  var show = document.querySelector('.show');
  if (show) {
    var picks = Array.prototype.slice.call(show.querySelectorAll('.pick'));
    var slides = Array.prototype.slice.call(show.querySelectorAll('.slide'));
    var caption = show.querySelector('.caption');
    var current = -1;
    var select = function (i) {
      current = (i + picks.length) % picks.length;
      picks.forEach(function (p, j) {
        p.setAttribute('aria-expanded', j === current ? 'true' : 'false');
        var bar = p.querySelector('.bar i');
        if (bar && j === current) { bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = ''; }
      });
      slides.forEach(function (s, j) { s.classList.toggle('on', j === current); });
      if (caption) {
        caption.classList.remove('in'); void caption.offsetWidth;
        caption.innerHTML = picks[current].getAttribute('data-text') || '';
        caption.classList.add('in');
      }
    };
    picks.forEach(function (p, i) {
      p.addEventListener('click', function () { if (i !== current) select(i); });
      p.addEventListener('keydown', function (e) {
        var to = -1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = (i + 1) % picks.length;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = (i - 1 + picks.length) % picks.length;
        if (to >= 0) { e.preventDefault(); picks[to].focus(); }
      });
    });
    if (reduce) {
      show.classList.add('manual');   // no moving progress bars; the choice stays until clicked
    } else {
      // The bar of the open line fills, and its end opens the next line. Pointing at the block or being out of view pauses it.
      show.addEventListener('animationend', function (e) { if (e.animationName === 'fill') select(current + 1); });
      var pause = function (on) { show.classList.toggle('paused', on); };
      show.addEventListener('mouseenter', function () { pause(true); });
      show.addEventListener('mouseleave', function () { pause(false); });
      show.addEventListener('focusin', function () { pause(true); });
      show.addEventListener('focusout', function () { pause(false); });
      if ('IntersectionObserver' in window) {
        new IntersectionObserver(function (entries) {
          entries.forEach(function (e) { show.classList.toggle('paused', !e.isIntersecting); });
        }, { threshold: 0.25 }).observe(show);
      }
    }
    select(0);
  }

  // Copy buttons of code blocks.
  Array.prototype.forEach.call(document.querySelectorAll('.code button'), function (btn) {
    btn.addEventListener('click', function () {
      var pre = btn.parentNode.querySelector('pre');
      if (!pre || !navigator.clipboard) return;
      navigator.clipboard.writeText(pre.innerText).then(function () {
        btn.textContent = 'Copied';
        setTimeout(function () { btn.textContent = 'Copy'; }, 1500);
      });
    });
  });

  // Pictures open in a viewer with the whole screenshot; the arrows or the keys go through the ones of the page.
  var pics = Array.prototype.slice.call(document.querySelectorAll('[data-zoom]'));
  var dlg = document.getElementById('viewer');
  if (dlg && pics.length) {
    var title = dlg.querySelector('strong'), big = dlg.querySelector('img'), at = 0;
    var open = function (i) {
      at = (i + pics.length) % pics.length;
      var el = pics[at], img = el.tagName === 'IMG' ? el : el.querySelector('img');
      big.src = img.getAttribute('data-full') || img.src;
      big.alt = img.alt;
      title.textContent = el.getAttribute('data-title') || img.alt;
      if (!dlg.open && dlg.showModal) dlg.showModal();
    };
    pics.forEach(function (el, i) { el.addEventListener('click', function () { open(i); }); });
    dlg.querySelector('[data-prev]').addEventListener('click', function () { open(at - 1); });
    dlg.querySelector('[data-next]').addEventListener('click', function () { open(at + 1); });
    dlg.querySelector('[data-close]').addEventListener('click', function () { dlg.close(); });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') open(at - 1);
      if (e.key === 'ArrowRight') open(at + 1);
    });
  }

  // The table of contents of the docs follows the scrolling.
  var toc = Array.prototype.slice.call(document.querySelectorAll('.toc a'));
  if (toc.length && 'IntersectionObserver' in window) {
    var byId = {};
    toc.forEach(function (a) { byId[a.getAttribute('href').slice(1)] = a; });
    var seen = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          toc.forEach(function (a) { a.classList.remove('on'); });
          if (byId[e.target.id]) byId[e.target.id].classList.add('on');
        }
      });
    }, { rootMargin: '-80px 0px -70% 0px' });
    Object.keys(byId).forEach(function (id) { var h = document.getElementById(id); if (h) seen.observe(h); });
  }
})();
