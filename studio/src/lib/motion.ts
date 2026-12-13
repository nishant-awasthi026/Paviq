import gsap from "gsap"
import { useGSAP } from "@gsap/react"

gsap.registerPlugin(useGSAP)
gsap.defaults({ ease: "power2.out", duration: 0.2 })
// An empty selection is normal here (a step without arrows, a list without rows): no warning
gsap.config({ nullTargetWarn: false })

/* Operate motion: state changes only, 150–250 ms, power2.out.
   Reduced motion keeps the cue that something changed: a short fade that doesn't move. */

const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)")
export const prefersReducedMotion = () => reducedQuery.matches

type Targets = gsap.TweenTarget

/** A screen that has just opened settles in: a 6px rise and a fade, short stagger */
export function settle(targets: Targets) {
  if (!targets || (targets instanceof NodeList && !targets.length)) return
  gsap.killTweensOf(targets)
  if (prefersReducedMotion()) {
    gsap.fromTo(targets, { opacity: 0 }, { opacity: 1, duration: 0.15, ease: "none", clearProps: "opacity" })
    return
  }
  gsap.fromTo(
    targets,
    { opacity: 0, y: 6 },
    { opacity: 1, y: 0, duration: 0.22, stagger: { amount: 0.12 }, clearProps: "opacity,transform" }
  )
}

/** A figure counts up once, from zero to its value */
export function countUp(el: HTMLElement | null, to: number, format: (n: number) => string) {
  if (!el) return
  if (prefersReducedMotion() || !Number.isFinite(to) || to <= 0) {
    el.textContent = format(to)
    return
  }
  const state = { v: 0 }
  gsap.to(state, {
    v: to,
    duration: 0.25,
    onUpdate: () => {
      el.textContent = format(Number.isInteger(to) ? Math.round(state.v) : state.v)
    },
    onComplete: () => {
      el.textContent = format(to)
    },
  })
}

/** Composition dispensing: bands draw down and relevance bars fill to their scores, top first */
export function dispense(root: HTMLElement | null) {
  if (!root) return
  const bands = root.querySelectorAll<HTMLElement>("[data-band]")
  const bars = root.querySelectorAll<HTMLElement>("[data-bar]")
  const rows = root.querySelectorAll<HTMLElement>("[data-row]")
  if (prefersReducedMotion()) {
    gsap.fromTo(rows, { opacity: 0 }, { opacity: 1, duration: 0.15, ease: "none", clearProps: "opacity" })
    return
  }
  const tl = gsap.timeline({ defaults: { ease: "power2.out" } })
  tl.fromTo(rows, { opacity: 0 }, { opacity: 1, duration: 0.15, stagger: 0.05, clearProps: "opacity" }, 0)
    .fromTo(bands, { scaleY: 0 }, { scaleY: 1, duration: 0.2, stagger: 0.05, clearProps: "transform" }, 0)
    .fromTo(bars, { scaleX: 0 }, { scaleX: 1, duration: 0.25, stagger: 0.05, transformOrigin: "left center", clearProps: "transform" }, 0.05)
}

/** Removed or refused: strike in place, then collapse. Resolves when it's gone. */
export function strikeAndCollapse(el: HTMLElement | null): Promise<void> {
  return new Promise((resolve) => {
    if (!el) return resolve()
    el.classList.add("struck")
    if (prefersReducedMotion()) {
      gsap.to(el, { opacity: 0, duration: 0.15, delay: 0.15, ease: "none", onComplete: () => resolve() })
      return
    }
    gsap
      .timeline({ onComplete: () => resolve() })
      .to(el, { opacity: 0.55, duration: 0.15 }, 0.1)
      .to(el, { height: 0, paddingTop: 0, paddingBottom: 0, marginTop: 0, marginBottom: 0, opacity: 0, duration: 0.2, ease: "power2.in" }, 0.3)
  })
}

export { gsap, useGSAP }
