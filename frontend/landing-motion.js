// Landing page motion (GSAP). Loaded with defer, after gsap.min.js and ScrollTrigger.min.js.
//
//   - The hero plays in once: the words, then the product frame, where the example
//     conversation appears and the setup checklist ticks off down to "Live".
//   - "How it works": when the steps scroll into view, their numbers light up in order.
//   - Motion that answers a click: FAQ answers open and close, demo chat messages
//     settle in, and a code tab's snippet fades in when it's picked.
//
// For people who ask for reduced motion the hero and steps stay still, and a click is
// still answered, with a short fade that doesn't move. Without GSAP the page is static. The inline script in <head> hides the hero until this file has
// taken over, and shows it again at DOMContentLoaded whatever happens here.
//
// Startup cost: this runs while the page is still loading, so it only writes. No tween reads
// a style until its own start time (immediateRender: false, with explicit end values), and
// the steps and FAQ measure nothing until they're needed. Reading styles between writes
// forced dozens of style passes here and blocked a slow phone for over 100 ms.
(function () {
  const root = document.documentElement;
  const gsap = window.gsap;
  if (!gsap) {
    root.classList.remove("js-motion");
    return;
  }
  if (window.ScrollTrigger) gsap.registerPlugin(window.ScrollTrigger);

  const mm = gsap.matchMedia();
  mm.add("(prefers-reduced-motion: no-preference)", (context) => {
    const listeners = new AbortController();
    const observers = [];
    const unhide = heroIntro();
    faqAnswers(listeners.signal);
    observers.push(demoMessages(), codePanels());
    // The steps are far down the page: set their trigger up once the page is idle.
    // A named context.add wraps it (an unnamed one would run it now), so what it creates
    // still belongs to this media query and a switch to reduced motion undoes it.
    const later = whenIdle(context.add("stepNumbers", () => stepNumbers(context)));
    return () => {
      later.cancel();
      listeners.abort();
      observers.forEach((o) => o && o.disconnect());
      if (unhide) unhide(); // after GSAP has reverted the intro's tweens
    };
  });
  mm.add("(prefers-reduced-motion: reduce)", () => {
    const listeners = new AbortController();
    faqFades(listeners.signal);
    const observers = [demoMessages(true), codePanels()];
    return () => {
      listeners.abort();
      observers.forEach((o) => o && o.disconnect());
    };
  });
  // Reduced motion (or a switch to it while the page is open): make sure the hero shows
  root.classList.remove("js-motion");

  // Run fn when the browser is idle (or after a moment where there's no idle callback)
  function whenIdle(fn) {
    if (window.requestIdleCallback) {
      const id = requestIdleCallback(fn, { timeout: 1500 });
      return { cancel: () => cancelIdleCallback(id) };
    }
    const id = setTimeout(fn, 300);
    return { cancel: () => clearTimeout(id) };
  }

  // Returns a function that shows again whatever the intro hid, for a switch to reduced motion
  function heroIntro() {
    const wrap = document.querySelector('[aria-labelledby="hero-title"] .wrap');
    // Only when the hero is still waiting to be played in; never replay it
    if (!wrap || !root.classList.contains("js-motion")) return null;
    const parts = Array.from(wrap.children);
    const frame = wrap.querySelector(":scope > .frame");
    const words = parts.filter((el) => el !== frame);
    const inFrame = (selector) => (frame ? Array.from(frame.querySelectorAll(selector)) : []);
    const userMsgs = inFrame(".msg-user");
    const botMsgs = inFrame(".msg-bot");
    const wells = inFrame(".well");
    const checks = inFrame("ol > li > svg");
    const live = inFrame(".badge").slice(-1);

    // Writes only: everything the intro reveals starts hidden before the class that hid
    // the hero goes. Each tween's own start then takes over from these.
    const hidden = parts.concat(userMsgs, botMsgs, wells, checks, live);
    hidden.forEach((el) => { el.style.opacity = "0"; });
    root.classList.remove("js-motion");
    const unhide = () => hidden.forEach((el) => el.style.removeProperty("opacity"));

    const done = { clearProps: "opacity,transform" };
    const rise = (y) => [{ opacity: 0, y }, { opacity: 1, y: 0 }];
    const tween = ([from, to], vars) => [from, { ...to, ...vars, ...done }];
    const tl = gsap.timeline({ defaults: { ease: "power3.out", immediateRender: false } });
    tl.fromTo(words, ...tween(rise(14), { duration: 0.55, stagger: 0.07 }));
    if (!frame) return unhide;
    tl.fromTo(frame, ...tween(rise(28), { duration: 0.8 }), 0.3)
      .fromTo(userMsgs, ...tween(rise(8), { duration: 0.35 }), 0.75)
      .fromTo(botMsgs, ...tween(rise(8), { duration: 0.4 }), 1.0)
      .fromTo(wells, ...tween(rise(6), { duration: 0.3, stagger: 0.1 }), 1.2);

    // The example setup, one tick at a time, ending on "Live". It plays once the whole
    // list is on screen: right after the frame on tall screens, on scroll on shorter ones.
    const pop = (scale) => [{ opacity: 0, scale, transformOrigin: "50% 50%" }, { opacity: 1, scale: 1, transformOrigin: "50% 50%" }];
    const ticks = gsap.timeline({ paused: true, defaults: { ease: "back.out(3)", immediateRender: false } })
      .fromTo(checks, ...tween(pop(0.3), { duration: 0.35, stagger: 0.14 }))
      .fromTo(live, ...tween(pop(0.8), { duration: 0.35, ease: "back.out(2.5)" }), ">-0.05");
    // Starts when the "Live" line is on screen (so the list above it is too); measured
    // once the frame has landed, since its rise would shift every position in it
    const end = live[0] ? live[0].parentElement : frame.querySelector("ol");
    tl.add(() => {
      if (!end || !window.ScrollTrigger) ticks.play();
      else window.ScrollTrigger.create({ trigger: end, start: "center bottom", once: true, onEnter: () => ticks.play() });
    }, 1.1);
    return unhide;
  }

  function stepNumbers(context) {
    const list = document.querySelector("#how-it-works ol");
    if (!list || !window.ScrollTrigger) return;
    // Grey numbers turn full ink in turn (the page is monochrome, so no accent colour here).
    // Colours are read when the list arrives, not while the page loads.
    const light = context.add("lightSteps", () => {
      const ink = getComputedStyle(root).getPropertyValue("--color-ink").trim();
      if (!ink) return;
      const numbers = Array.from(list.querySelectorAll(":scope > li > :first-child"));
      const greys = numbers.map((n) => getComputedStyle(n).color);
      const tl = gsap.timeline();
      numbers.forEach((n, i) => {
        tl.to(n, { color: ink, duration: 0.2, ease: "power1.out" }, i * 0.24)
          .to(n, { color: greys[i], duration: 0.6, ease: "power1.inOut", clearProps: "color" }, i * 0.24 + 0.4);
      });
    });
    window.ScrollTrigger.create({ trigger: list, start: "top 78%", once: true, onEnter: light });
  }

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
          item.classList.add("is-closing"); // turns the chevron back straight away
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
})();
