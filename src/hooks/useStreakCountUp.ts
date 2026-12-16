import { useEffect, useState } from 'react'

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

/** Counts from `from` up to `target` once. Returns `target` straight away with reduced motion. */
export function useStreakCountUp(target: number, run = true, from = Math.max(0, target - 1), ms = 900): number {
  const animate = run && target > from && !prefersReducedMotion()
  const [value, setValue] = useState(animate ? from : target)

  useEffect(() => {
    if (!animate) {
      setValue(target)
      return
    }
    let frame = 0
    const start = performance.now()
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / ms)
      const eased = 1 - Math.pow(1 - p, 3)
      setValue(Math.round(from + (target - from) * eased))
      if (p < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [animate, from, target, ms])

  return value
}
