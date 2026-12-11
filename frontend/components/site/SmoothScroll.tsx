'use client';

import Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import { useEffect } from 'react';

let current: Lenis | null = null;

/**
 * Jump the page instantly (a page change, back to a card): no easing, and
 * Lenis is told before and after, so it doesn't carry on towards the place
 * it was heading on the previous page.
 */
export function jumpTo(top: number) {
  current?.reset();
  window.scrollTo({ top, behavior: 'instant' });
  current?.reset();
}

/**
 * Smooth, eased wheel scrolling for the whole site (Lenis). It still moves the
 * real window scroll, so sticky elements, CSS scroll-driven animations and
 * IntersectionObservers keep working unchanged.
 *
 * Left alone: the 3D hall (its wheel zooms the camera) and dropdown lists
 * (their own scroll). Touch keeps the device's native scrolling. Off entirely
 * when the visitor asks for reduced motion.
 */
export function SmoothScroll() {
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let lenis: Lenis | null = null;
    const start = () => {
      lenis = new Lenis({
        autoRaf: true,
        lerp: 0.1,
        anchors: true,
        allowNestedScroll: true,
        stopInertiaOnNavigate: true,
        prevent: (node) => !!node.closest?.('.hall3d, .location-options, [data-lenis-prevent]'),
      });
      current = lenis;
    };
    const stop = () => { lenis?.destroy(); lenis = null; current = null; };
    const apply = () => { if (reduced.matches) stop(); else if (!lenis) start(); };
    apply();
    reduced.addEventListener('change', apply);
    return () => { reduced.removeEventListener('change', apply); stop(); };
  }, []);
  return null;
}
