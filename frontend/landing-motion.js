// Landing page motion (GSAP + ScrollTrigger). Loaded with defer, after gsap.min.js and ScrollTrigger.min.js.
//
// The page tells Paviq's setup as you scroll:
//   - Hero: the headline rises word by word; then, once the stage is in view, a passage of the
//     policy is highlighted, a wire runs from it to the widget, and the answer arrives with its citation.
//   - Stacks: two rows of platform names drift sideways, faster while you scroll, and turn round
//     when you scroll back up.
//   - Statement: its words fill in as you scroll through it; the wrong answer gets struck out.
//   - How it works: on wide screens the section pins and the three steps slide past sideways.
//     Each scene acts out its step as it arrives (files drop in and index; the Playground answers
//     and the settings move; the stack switches and acme.com is typed into the allowed list).
//     On narrow or short screens the scenes stack and play as each one scrolls in.
//   - The lock: a copied script tag travels from acme.com to someone-else.example, where the
//     request is refused (pinned and scrubbed on wide screens, played once on narrow ones).
//   - RAG Studio flips from Defaults to Yours once; Metrics fills its heatmap; the closing lines
//     slide in from either side.
//   - Motion that answers a click: FAQ answers, demo chat messages, code and use-case panels.
//
// Every element's resting state in the HTML is its final state, so nothing is lost without
// JavaScript or with reduced motion. With reduced motion nothing pins, travels or scrubs; clicks
// are still answered with short fades. The inline script in <head> hides the hero until this
// file takes over, and shows it again at DOMContentLoaded whatever happens here.
//
// Startup cost: the hero intro only writes. Everything scroll-driven is set up when the browser
// is idle, since creating triggers measures the page.
(function () {
  const root = document.documentElement;
  const gsap = window.gsap;
  if (!gsap) {
    root.classList.remove("js-motion");
    return;
  }
  const ST = window.ScrollTrigger;
  if (ST) gsap.registerPlugin(ST);

  const mm = gsap.matchMedia();
  mm.add(
    {
      motion: "(prefers-reduced-motion: no-preference)",
      still: "(prefers-reduced-motion: reduce)",
      // Pinning a sideways track needs room for a two-column scene beside the left nav. Short
      // windows get the compact layout in landing.css (max-height: 760px), so 580px tall still fits.
      wide: "(min-width: 1100px) and (min-height: 580px)",
      lockWide: "(min-width: 960px) and (min-height: 700px)",
    },
    (context) => {
      const { motion, wide, lockWide } = context.conditions;
      const listeners = new AbortController();
      const observers = [];
      const cleanups = [];
      let later = null;
      let unhide = null;

      if (motion) {
        unhide = heroIntro();
        faqAnswers(listeners.signal);
        observers.push(demoMessages(false), codePanels(), useCasePanels(false));
        if (ST) {
          later = whenIdle(context.add("scroll", () => {
            // Created in page order, so each pin's spacing is counted in the triggers below it
            heroScene();
            stacksMarquee(cleanups);
            statement();
            headingWords("#how-title");
            howItWorks(wide, cleanups);
            headingWords("#lock-title");
            lockScene(lockWide);
            tuneFlip();
            metrics();
            closing();
            ST.sort();
            ST.refresh();
            if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => ST.refresh());
          }));
        }
      } else {
        faqFades(listeners.signal);
        observers.push(demoMessages(true), codePanels(), useCasePanels(true));
      }

      return () => {
        if (later) later.cancel();
        listeners.abort();
        observers.forEach((o) => o && o.disconnect());
        cleanups.forEach((fn) => fn());
        if (unhide) unhide(); // after GSAP has reverted the intro's tweens
      };
    }
  );
  // Reduced motion (or a switch to it while the page is open): make sure the hero shows
  root.classList.remove("js-motion");

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  // Run fn when the browser is idle (or after a moment where there's no idle callback)
  function whenIdle(fn) {
    if (window.requestIdleCallback) {
      const id = requestIdleCallback(fn, { timeout: 1200 });
      return { cancel: () => cancelIdleCallback(id) };
    }
    const id = setTimeout(fn, 300);
    return { cancel: () => clearTimeout(id) };
  }

  // Wrap each word of a heading in a mask (.w) and an inner span (.wi), once. Screen readers
  // get the sentence whole from a visually hidden copy; the split copy is hidden from them.
  function splitWords(el) {
    if (!el) return [];
    if (el.querySelector(".w")) return Array.from(el.querySelectorAll(".wi"));
    const text = el.textContent.trim().replace(/[ \t\r\n]+/g, " "); // keeps no-break spaces, which hold words together
    const said = document.createElement("span");
    said.className = "sr-only";
    said.textContent = text;
    const seen = document.createElement("span");
    seen.setAttribute("aria-hidden", "true");
    text.split(" ").forEach((word, i) => {
      if (i) seen.appendChild(document.createTextNode(" "));
      const w = document.createElement("span");
      w.className = "w";
      const wi = document.createElement("span");
      wi.className = "wi";
      wi.textContent = word;
      w.appendChild(wi);
      seen.appendChild(w);
    });
    el.textContent = "";
    el.append(said, seen);
    return Array.from(seen.querySelectorAll(".wi"));
  }

  const rise = (el, y, vars) => gsap.fromTo(el, { opacity: 0, y }, { opacity: 1, y: 0, ease: "expo.out", clearProps: "opacity,transform", ...vars });

  // ---------------------------------------------------------------------------
  // Hero
  // ---------------------------------------------------------------------------

  // Plays once, on load. Returns a function that shows again whatever it hid, for a switch to
  // reduced motion.
  function heroIntro() {
    const copy = document.querySelector(".hero-copy");
    const stage = document.getElementById("hero-stage");
    if (!copy || !root.classList.contains("js-motion")) return null;
    const h1 = copy.querySelector("h1");
    const words = splitWords(h1);
    const others = Array.from(copy.children).filter((el) => el !== h1);
    const faded = others.concat(stage ? [stage] : []);
    // The stage's own story waits for heroScene (only where ScrollTrigger can start it)
    const parts = stage && ST ? sceneParts(stage) : null;
    const waiting = parts ? [parts.q, parts.a, parts.src, parts.tag, parts.dot, parts.path].filter(Boolean) : [];

    // Writes only: hidden before the class that hid the hero goes
    faded.concat(waiting).forEach((el) => { el.style.opacity = "0"; });
    words.forEach((el) => { el.style.transform = "translateY(105%)"; });
    if (parts && parts.mark) parts.mark.style.backgroundSize = "0% 100%";
    if (parts) stage.dataset.pending = "";
    root.classList.remove("js-motion");
    const unhide = () => {
      faded.concat(waiting).forEach((el) => el.style.removeProperty("opacity"));
      words.forEach((el) => el.style.removeProperty("transform"));
      if (parts && parts.mark) parts.mark.style.removeProperty("background-size");
      if (stage) delete stage.dataset.pending;
    };

    const tl = gsap.timeline({ defaults: { ease: "expo.out", immediateRender: false } });
    tl.fromTo(words, { yPercent: 105 }, { yPercent: 0, duration: 1.1, stagger: 0.05, clearProps: "transform" }, 0.05)
      .fromTo(others, { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.8, stagger: 0.08, clearProps: "opacity,transform" }, 0.45);
    if (stage) {
      tl.fromTo(stage, { opacity: 0, clipPath: "inset(12% 5% 0% 5%)" }, { opacity: 1, clipPath: "inset(0% 0% 0% 0%)", duration: 1.4, clearProps: "opacity,clipPath" }, 0.55);
    }
    return unhide;
  }

  // The stage's own story, when most of it is on screen: the passage is highlighted, the wire
  // runs to the widget, and the answer arrives with its citation.
  function sceneParts(stage) {
    return {
      q: stage.querySelector(".hs-q"),
      a: stage.querySelector(".hs-a"),
      src: stage.querySelector(".hs-src"),
      tag: stage.querySelector(".hs-tag"),
      cite: stage.querySelector("#hs-cite"),
      mark: stage.querySelector(".hs-mark"),
      path: stage.querySelector(".hs-wire path"),
      dot: stage.querySelector(".hs-wire circle"),
    };
  }

  function heroScene() {
    const stage = document.getElementById("hero-stage");
    if (!stage || !stage.hasAttribute("data-pending")) return;
    const { q, a, src, tag, cite, mark, path, dot } = sceneParts(stage);

    const play = () => {
      delete stage.dataset.pending;
      const len = path && path.getAttribute("d") ? path.getTotalLength() : 0;
      const tl = gsap.timeline({ defaults: { ease: "expo.out" } });
      tl.add(rise(q, 10, { duration: 0.6 }), 0)
        .fromTo(mark, { backgroundSize: "0% 100%" }, { backgroundSize: "100% 100%", duration: 1.0, ease: "power2.inOut", clearProps: "backgroundSize" }, 0.35)
        .fromTo(tag, { opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1, duration: 0.45, clearProps: "opacity,transform" }, 1.2);
      if (len) {
        tl.fromTo(path, { opacity: 1, strokeDasharray: len, strokeDashoffset: len }, { strokeDashoffset: 0, duration: 0.8, ease: "power2.inOut", clearProps: "opacity,strokeDasharray,strokeDashoffset" }, 1.3);
      } else {
        tl.fromTo(path, { opacity: 0 }, { opacity: 1, duration: 0.3, clearProps: "opacity" }, 1.3);
      }
      tl.fromTo(dot, { opacity: 0, scale: 0 }, { opacity: 1, scale: 1, transformOrigin: "50% 50%", duration: 0.35, clearProps: "opacity,transform" }, 2.0)
        .add(rise(a, 12, { duration: 0.7 }), 1.95)
        .fromTo(cite, { scale: 0.3 }, { scale: 1, duration: 0.5, clearProps: "transform" }, 2.45)
        .add(rise(src, 8, { duration: 0.5 }), 2.55);
    };
    ST.create({ trigger: stage, start: "top 62%", once: true, onEnter: play });
  }

  // ---------------------------------------------------------------------------
  // Stacks marquee
  // ---------------------------------------------------------------------------
  function stacksMarquee(cleanups) {
    const band = document.querySelector(".stacks");
    if (!band) return;
    const rows = Array.from(band.querySelectorAll(".marquee-row"));
    const clones = [];
    rows.forEach((row) => {
      Array.from(row.children).forEach((li) => {
        const copy = li.cloneNode(true);
        copy.setAttribute("aria-hidden", "true");
        row.appendChild(copy);
        clones.push(copy);
      });
    });
    band.classList.add("is-running");
    cleanups.push(() => {
      band.classList.remove("is-running");
      clones.forEach((c) => c.remove());
    });

    const loops = rows.map((row, i) => {
      const dir = Number(row.parentElement.dataset.dir) || 1;
      return gsap.fromTo(row, { xPercent: dir > 0 ? 0 : -50 }, { xPercent: dir > 0 ? -50 : 0, duration: 46 + i * 8, ease: "none", repeat: -1 });
    });
    // Scrolling speeds the rows up and its direction sets theirs; they settle back to a drift
    const speed = { v: 1 };
    let heading = 1;
    let surge = null;
    const apply = () => loops.forEach((t) => t.timeScale(speed.v * heading));
    ST.create({
      trigger: band,
      start: "top bottom",
      end: "bottom top",
      onToggle: (self) => loops.forEach((t) => (self.isActive ? t.resume() : t.pause())),
      onUpdate: (self) => {
        heading = self.direction;
        const boost = 1 + Math.min(Math.abs(self.getVelocity()) / 250, 6);
        if (surge) surge.kill();
        surge = gsap.timeline()
          .to(speed, { v: boost, duration: 0.15, ease: "power1.out", onUpdate: apply })
          .to(speed, { v: 1, duration: 1.4, ease: "power2.out", onUpdate: apply });
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Statement and comparison
  // ---------------------------------------------------------------------------
  function statement() {
    const h2 = document.querySelector("[data-fill]");
    if (h2) {
      const words = splitWords(h2);
      gsap.fromTo(words, { opacity: 0.14 }, {
        opacity: 1, ease: "none", stagger: 0.15,
        scrollTrigger: { trigger: h2, start: "top 82%", end: "bottom 42%", scrub: 0.6 },
      });
    }
    const compare = document.querySelector(".compare");
    if (!compare) return;
    const strike = compare.querySelector(".strike");
    const cards = compare.querySelectorAll(".compare-card");
    const good = compare.querySelector(".compare-good .cite");
    gsap.set(strike, { "--strike": 0 });
    gsap.set(cards, { opacity: 0, y: 24 });
    const tl = gsap.timeline({ paused: true, defaults: { ease: "expo.out" } });
    tl.to(cards, { opacity: 1, y: 0, duration: 0.9, stagger: 0.15, clearProps: "opacity,transform" })
      .to(strike, { "--strike": 1, duration: 0.55, ease: "power2.inOut" }, 0.7)
      .fromTo(good, { scale: 0.3 }, { scale: 1, duration: 0.5, clearProps: "transform" }, 0.85);
    ST.create({ trigger: compare, start: "top 72%", once: true, onEnter: () => tl.play() });
  }

  // A section heading rises word by word as it arrives
  function headingWords(selector) {
    const h = document.querySelector(selector);
    if (!h) return;
    gsap.fromTo(splitWords(h), { yPercent: 105 }, {
      yPercent: 0, duration: 1.0, ease: "expo.out", stagger: 0.045, clearProps: "transform",
      scrollTrigger: { trigger: h, start: "top 86%", once: true },
    });
  }

  // ---------------------------------------------------------------------------
  // How it works
  // ---------------------------------------------------------------------------
  function howItWorks(wide, cleanups) {
    const section = document.getElementById("how-it-works");
    if (!section) return;
    const pin = section.querySelector(".how-pin");
    const track = section.querySelector(".how-track");
    const panels = Array.from(track.children);
    const plays = panels.map((panel, i) => {
      const scene = panel.querySelector(".scene");
      return scene ? [uploadScene, testScene, embedScene][i](scene) : null;
    });

    if (!wide) {
      panels.forEach((panel, i) => {
        if (plays[i]) ST.create({ trigger: panel.querySelector(".scene"), start: "top 72%", once: true, onEnter: () => plays[i].play() });
      });
      return;
    }

    section.classList.add("is-horizontal");
    cleanups.push(() => section.classList.remove("is-horizontal"));
    const fill = section.querySelector(".how-rail-fill");
    const distance = () => Math.max(0, track.scrollWidth - pin.clientWidth);
    const slide = gsap.to(track, {
      x: () => -distance(),
      ease: "none",
      scrollTrigger: {
        trigger: pin,
        start: "top top",
        end: () => "+=" + distance(),
        pin: true,
        scrub: 0.8,
        anticipatePin: 1,
        invalidateOnRefresh: true,
        onUpdate: (self) => gsap.set(fill, { scaleX: self.progress }),
      },
    });
    // The first scene is on screen before the pin starts; the others arrive sideways
    if (plays[0]) ST.create({ trigger: panels[0], start: "top 60%", once: true, onEnter: () => plays[0].play() });
    panels.slice(1).forEach((panel, i) => {
      const tl = plays[i + 1];
      if (tl) ST.create({ trigger: panel, containerAnimation: slide, start: "left 62%", once: true, onEnter: () => tl.play() });
    });
  }

  // Each builder sets its scene's starting state now (the scene is off screen) and returns a
  // paused timeline that ends on the HTML's own resting state.
  function uploadScene(scene) {
    const files = scene.querySelectorAll(".ftile");
    const rows = scene.querySelectorAll(".up-tree li");
    const bar = scene.querySelector(".bar b");
    const pills = scene.querySelectorAll(".up-tree .pill");
    const tilt = [-9, 7, -5, 10, -7, 5];
    const tl = gsap.timeline({ paused: true, defaults: { ease: "expo.out" } });
    tl.fromTo(files, { opacity: 0, y: -150, rotation: (i) => tilt[i % tilt.length] }, { opacity: 1, y: 0, rotation: 0, duration: 1.0, stagger: 0.09, clearProps: "opacity,transform" })
      .fromTo(rows, { opacity: 0, x: -12 }, { opacity: 1, x: 0, duration: 0.6, stagger: 0.07, clearProps: "opacity,transform" }, 0.55)
      .fromTo(bar, { scaleX: 0 }, { scaleX: 1, duration: 1.3, ease: "power2.inOut", clearProps: "transform" }, 0.75)
      .fromTo(pills, { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 0.45, stagger: 0.14, clearProps: "opacity,transform" }, 1.3);
    return tl;
  }

  function testScene(scene) {
    const items = scene.querySelectorAll(".pg-chat > :not(.pg-input)");
    const knobs = Array.from(scene.querySelectorAll(".knob-slide"));
    const tl = gsap.timeline({ paused: true, defaults: { ease: "expo.out" } });
    tl.fromTo(items, { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.6, stagger: 0.32, clearProps: "opacity,transform" });
    knobs.forEach((knob, i) => {
      const val = knob.querySelector(".knob-val");
      const from = parseFloat(val.dataset.from);
      const to = parseFloat(val.dataset.to);
      const dec = Number(val.dataset.dec) || 0;
      const scale = parseFloat(knob.style.getPropertyValue("--p")) / to;
      const show = (v) => {
        val.textContent = v.toFixed(dec);
        knob.style.setProperty("--p", (v * scale).toFixed(1));
      };
      const proxy = { v: from };
      show(from);
      tl.to(proxy, { v: to, duration: 1.2, ease: "power2.inOut", onUpdate: () => show(proxy.v), onComplete: () => show(to) }, 0.5 + i * 0.45);
    });
    return tl;
  }

  function embedScene(scene) {
    const chips = Array.from(scene.querySelectorAll(".em-chip[data-snip]"));
    const snips = Array.from(scene.querySelectorAll(".em-snip"));
    const input = scene.querySelector(".em-input");
    const typed = scene.querySelector(".em-typed");
    const add = scene.querySelector(".em-add");
    const site = scene.querySelector(".em-site");
    const live = scene.querySelector(".em-live");
    const show = (id) => {
      chips.forEach((c) => c.classList.toggle("is-on", c.dataset.snip === id));
      snips.forEach((s) => s.classList.toggle("is-on", s.dataset.snip === id));
    };
    const word = "acme.com";
    const typing = { n: 0 };
    show("next");
    gsap.set([site, live], { opacity: 0 });

    const tl = gsap.timeline({ paused: true, defaults: { ease: "expo.out" } });
    tl.call(() => show("wp"), null, 0.9)
      .call(() => show("html"), null, 1.8)
      .call(() => input.classList.add("is-typing"), null, 2.3)
      .to(typing, { n: word.length, duration: 0.9, ease: "none", onUpdate: () => { typed.textContent = word.slice(0, Math.round(typing.n)); } }, 2.3)
      .fromTo(add, { backgroundColor: "rgba(0, 212, 177, 0)" }, { backgroundColor: "rgba(0, 212, 177, 0.28)", duration: 0.14, yoyo: true, repeat: 1, ease: "power1.inOut", clearProps: "backgroundColor" }, 3.35)
      .call(() => { input.classList.remove("is-typing"); typed.textContent = ""; }, null, 3.6)
      .fromTo(site, { opacity: 0, y: -10 }, { opacity: 1, y: 0, duration: 0.6, clearProps: "opacity,transform" }, 3.6)
      .fromTo(live, { opacity: 0, scale: 0.7 }, { opacity: 1, scale: 1, duration: 0.5, clearProps: "opacity,transform" }, 4.0);
    return tl;
  }

  // ---------------------------------------------------------------------------
  // The lock: a copied script tag, refused on someone else's site
  // ---------------------------------------------------------------------------
  function lockScene(lockWide) {
    const stage = document.querySelector(".lock-stage");
    if (!stage) return;
    const chip = stage.querySelector(".lock-chip");
    const from = stage.querySelector(".b-ok .src-tag");
    const to = stage.querySelector(".b-no .src-tag");
    const pasted = to;
    const consoleLines = stage.querySelectorAll(".br-console > *");
    const refused = stage.querySelector(".b-no .pill");
    const empty = stage.querySelector(".launcher-none");
    const arrow = stage.querySelector(".lock-arrow");
    if (!chip || !from || !to) return;

    // Where the chip starts and lands, relative to the stage; measured again on every refresh
    let pts = null;
    const measure = () => {
      const box = stage.getBoundingClientRect();
      const a = from.getBoundingClientRect();
      const b = to.getBoundingClientRect();
      pts = { x0: a.left - box.left, y0: a.top - box.top - 6, x1: b.left - box.left, y1: b.top - box.top - 6 };
    };
    const place = (t) => {
      if (!pts) measure();
      // A shallow arc between the two page sources
      const cx = (pts.x0 + pts.x1) / 2;
      const cy = Math.min(pts.y0, pts.y1) - 90;
      const u = 1 - t;
      gsap.set(chip, { x: u * u * pts.x0 + 2 * u * t * cx + t * t * pts.x1, y: u * u * pts.y0 + 2 * u * t * cy + t * t * pts.y1 });
    };

    gsap.set([pasted, refused, empty], { opacity: 0 });
    gsap.set(consoleLines, { opacity: 0, y: 6 });
    if (arrow) gsap.set(arrow, { opacity: 0.25 });
    const travel = { t: 0 };
    const tl = gsap.timeline({ paused: true, defaults: { ease: "expo.out" } });
    tl.call(() => place(0), null, 0)
      .fromTo(chip, { opacity: 0, scale: 0.8 }, { opacity: 1, scale: 1, duration: 0.4 }, 0)
      .to(arrow, { opacity: 1, duration: 0.4 }, 0.2)
      .fromTo(travel, { t: 0 }, { t: 1, duration: 1.1, ease: "power2.inOut", onUpdate: () => place(travel.t) }, 0.35)
      .to(chip, { opacity: 0, scale: 0.9, duration: 0.3, ease: "power2.in" }, 1.45)
      .to(pasted, { opacity: 1, duration: 0.3, clearProps: "opacity" }, 1.5)
      .to(consoleLines, { opacity: 1, y: 0, duration: 0.5, stagger: 0.25, clearProps: "opacity,transform" }, 1.8)
      .fromTo(refused, { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 0.5, clearProps: "opacity,transform" }, 2.3)
      .fromTo(empty, { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 0.5, clearProps: "opacity,transform" }, 2.4);

    if (lockWide) {
      ST.create({
        animation: tl,
        trigger: stage.closest(".lock-pin"),
        start: "center center",
        end: "+=900",
        pin: true,
        scrub: 0.8,
        anticipatePin: 1,
        onRefresh: measure,
      });
    } else {
      ST.create({ trigger: stage, start: "top 62%", once: true, onEnter: () => { measure(); tl.play(); } });
    }
  }

  // ---------------------------------------------------------------------------
  // RAG Studio, Metrics, closing band
  // ---------------------------------------------------------------------------
  function tuneFlip() {
    const tune = document.getElementById("tune");
    if (!tune || !tune.setState) return;
    ST.create({
      trigger: tune, start: "top 58%", once: true,
      onEnter: () => gsap.delayedCall(0.5, () => { if (!("touched" in tune.dataset)) tune.setState("yours"); }),
    });
  }

  function metrics() {
    const board = document.querySelector(".mx");
    if (!board) return;
    const cells = board.querySelectorAll(".heat i");
    const gaps = board.querySelectorAll(".gap");
    const adds = board.querySelectorAll(".gap-add");
    gsap.set(cells, { opacity: 0, scale: 0.3 });
    gsap.set(gaps, { opacity: 0, x: 16 });
    const tl = gsap.timeline({ paused: true, defaults: { ease: "expo.out" } });
    tl.to(cells, { opacity: 1, scale: 1, duration: 0.5, stagger: { grid: [7, 24], from: "start", amount: 1.1 }, clearProps: "opacity,transform" })
      .to(gaps, { opacity: 1, x: 0, duration: 0.7, stagger: 0.15, clearProps: "opacity,transform" }, 0.4)
      .fromTo(adds, { scale: 0.85 }, { scale: 1, duration: 0.4, stagger: 0.15, clearProps: "transform" }, 0.8);
    ST.create({ trigger: board, start: "top 70%", once: true, onEnter: () => tl.play() });
  }

  function closing() {
    const band = document.querySelector(".closing .band");
    if (!band) return;
    const lines = band.querySelectorAll(".closing-line");
    lines.forEach((line, i) => {
      gsap.fromTo(line, { xPercent: i ? 18 : -18, opacity: 0.15 }, {
        xPercent: 0, opacity: 1, ease: "none",
        scrollTrigger: { trigger: band, start: "top bottom", end: "top 25%", scrub: 0.6 },
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Motion that answers a click
  // ---------------------------------------------------------------------------

  // <details> opens and closes at once; this animates the answer's height instead.
  // Enter and Space on a summary fire the same click, so keyboards get it too.
  function faqAnswers(signal) {
    document.querySelectorAll(".faq-item").forEach((item) => {
      const summary = item.querySelector("summary");
      const body = item.querySelector(".faq-body");
      if (!summary || !body) return;
      let pad = null; // the answer's own bottom padding, read on the first click (not at load)
      const settle = "height,opacity,paddingBottom,overflow";
      summary.addEventListener("click", (e) => {
        e.preventDefault();
        if (pad === null) pad = getComputedStyle(body).paddingBottom;
        gsap.killTweensOf(body);
        const opening = !item.open || item.classList.contains("is-closing");
        if (opening) {
          if (!item.open) {
            gsap.set(body, { height: 0, opacity: 0, paddingBottom: 0, overflow: "hidden" });
            item.open = true;
          }
          item.classList.remove("is-closing");
          gsap.to(body, {
            height: "auto", opacity: 1, paddingBottom: pad, overflow: "hidden", duration: 0.32, ease: "power2.out",
            onComplete: () => gsap.set(body, { clearProps: settle }),
          });
        } else {
          item.classList.add("is-closing"); // turns the sign back straight away
          gsap.to(body, {
            height: 0, opacity: 0, paddingBottom: 0, overflow: "hidden", duration: 0.24, ease: "power2.in",
            onComplete: () => {
              item.open = false;
              item.classList.remove("is-closing");
              gsap.set(body, { clearProps: settle });
            },
          });
        }
      }, { signal });
    });
  }

  // Reduced motion: an FAQ answer fades in as it opens, without the height animation
  function faqFades(signal) {
    document.querySelectorAll(".faq-item").forEach((item) => {
      const body = item.querySelector(".faq-body");
      if (!body) return;
      item.addEventListener("toggle", () => {
        if (item.open) gsap.fromTo(body, { opacity: 0 }, { opacity: 1, duration: 0.16, ease: "none", clearProps: "opacity" });
      }, { signal });
    });
  }

  // New messages in the demo chat settle in (a reset, which adds them all back, doesn't animate).
  // With reduced motion they only fade.
  function demoMessages(still) {
    const box = document.getElementById("chat-messages");
    if (!box) return null;
    const observer = new MutationObserver((records) => {
      const added = records.flatMap((r) => Array.from(r.addedNodes)).filter((n) => n.nodeType === 1);
      if (added.length !== 1) return;
      gsap.fromTo(added[0], { opacity: 0, y: still ? 0 : 8 }, { opacity: 1, y: 0, duration: still ? 0.16 : 0.3, ease: "power2.out", clearProps: "opacity,transform" });
    });
    observer.observe(box, { childList: true });
    return observer;
  }

  // The snippet of the platform tab just picked fades in
  function codePanels() {
    const panels = document.querySelectorAll(".code-panel");
    if (!panels.length) return null;
    const observer = new MutationObserver((records) => {
      records.forEach(({ target }) => {
        if (!target.hidden) gsap.fromTo(target, { opacity: 0 }, { opacity: 1, duration: 0.22, ease: "power1.out", clearProps: "opacity" });
      });
    });
    panels.forEach((p) => observer.observe(p, { attributes: true, attributeFilter: ["hidden"] }));
    return observer;
  }

  // A use case just picked: its conversation settles in (fades only, with reduced motion)
  function useCasePanels(still) {
    const panels = document.querySelectorAll(".uc-panel");
    if (!panels.length) return null;
    const observer = new MutationObserver((records) => {
      records.forEach(({ target }) => {
        if (target.hidden) return;
        const parts = target.querySelectorAll(".uc-chat > *, .uc-docs");
        gsap.fromTo(parts, { opacity: 0, y: still ? 0 : 10 }, { opacity: 1, y: 0, duration: still ? 0.16 : 0.45, stagger: still ? 0 : 0.08, ease: "expo.out", clearProps: "opacity,transform" });
      });
    });
    panels.forEach((p) => observer.observe(p, { attributes: true, attributeFilter: ["hidden"] }));
    return observer;
  }
})();
