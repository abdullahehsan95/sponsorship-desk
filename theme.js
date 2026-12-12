// Dark and light mode, plus small motion helpers.
// Loaded in <head> on every page so the right theme is set before the page paints.
(function () {
  var KEY = "sd-theme";
  var root = document.documentElement;
  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function system() { return window.matchMedia && matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"; }
  function apply(t) {
    root.setAttribute("data-theme", t);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute("content", t === "dark" ? "#0e0f12" : "#f8f7f4");
  }
  apply(saved() || system());

  // Follow the device setting until the person picks one themselves.
  if (window.matchMedia) {
    var mq = matchMedia("(prefers-color-scheme: light)");
    var onChange = function () { if (!saved()) apply(system()); };
    if (mq.addEventListener) mq.addEventListener("change", onChange); else if (mq.addListener) mq.addListener(onChange);
  }

  // A page-change animation is skipped (and the browser logs "Transition was aborted") when the
  // person clicks again before it finishes. That is harmless; swallow it so it isn't an uncaught error.
  function quiet(vt) {
    if (!vt) return;
    ["ready", "finished", "updateCallbackDone"].forEach(function (k) { if (vt[k] && vt[k].catch) vt[k].catch(function () {}); });
  }
  window.addEventListener("pageswap", function (e) { quiet(e.viewTransition); });
  window.addEventListener("pagereveal", function (e) { quiet(e.viewTransition); });

  function setTheme(t) {
    root.classList.add("theme-anim");
    var go = function () { apply(t); };
    if (document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) quiet(document.startViewTransition(go)); else go();
    try { localStorage.setItem(KEY, t); } catch (e) {}
    setTimeout(function () { root.classList.remove("theme-anim"); }, 450);
    document.querySelectorAll(".theme-toggle").forEach(label);
  }
  function label(btn) {
    var dark = root.getAttribute("data-theme") === "dark";
    btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
    btn.title = dark ? "Light mode" : "Dark mode";
  }

  var ICONS =
    '<svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>' +
    '<svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7z"/></svg>';

  // Puts a toggle in the page's top bar. Safe to call more than once.
  function addThemeToggle(container) {
    container = container || document.querySelector(".top .bar-right") || document.querySelector(".top .nav");
    if (!container || container.querySelector(".theme-toggle")) return;
    var b = document.createElement("button");
    b.type = "button"; b.className = "theme-toggle"; b.innerHTML = ICONS;
    label(b);
    b.addEventListener("click", function () { setTheme(root.getAttribute("data-theme") === "dark" ? "light" : "dark"); });
    container.insertBefore(b, container.firstChild);
  }
  window.addThemeToggle = addThemeToggle;
  window.setTheme = setTheme;

  // Fade sections in as they scroll into view, and a soft spotlight on feature cards.
  function motion() {
    var els = document.querySelectorAll(".reveal");
    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
      }, { threshold: 0.12, rootMargin: "0px 0px -40px 0px" });
      els.forEach(function (el) { io.observe(el); });
    } else els.forEach(function (el) { el.classList.add("in"); });

    document.querySelectorAll(".bento .card").forEach(function (c) {
      c.addEventListener("pointermove", function (ev) {
        var r = c.getBoundingClientRect();
        c.style.setProperty("--mx", (ev.clientX - r.left) + "px");
        c.style.setProperty("--my", (ev.clientY - r.top) + "px");
      });
    });

    // Numbers that count up when they come into view: <b data-count="3">3</b>
    var nums = document.querySelectorAll("[data-count]");
    var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduce && "IntersectionObserver" in window) {
      var no = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (!e.isIntersecting) return;
          no.unobserve(e.target);
          var el = e.target, end = parseFloat(el.getAttribute("data-count")), suffix = el.getAttribute("data-suffix") || "";
          var t0 = performance.now(), dur = 1100;
          (function step(now) {
            var p = Math.min(1, (now - t0) / dur), v = Math.round(end * (1 - Math.pow(1 - p, 3)));
            el.textContent = v + suffix;
            if (p < 1) requestAnimationFrame(step);
          })(t0);
        });
      }, { threshold: 0.4 });
      nums.forEach(function (n) { no.observe(n); });
    }
  }

  document.addEventListener("DOMContentLoaded", function () { addThemeToggle(); motion(); });
})();
