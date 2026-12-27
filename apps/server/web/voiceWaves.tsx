import { useEffect, useRef, useState } from 'react';
import type { Levels } from './dictation.ts';

// What the microphone hears while you dictate, drawn as the app draws it (DictationCard.swift's
// WaveTape and VoiceBlobHalo): a tape of lines across the box's foot, the newest at the trailing
// edge, each as tall as that moment was loud; and a halo breathing behind ✓. Straight from the
// loudness to a canvas, about thirty readings a second: never a React render. Reduce Motion: the
// tape steps instead of gliding, and the halo is a still disc.

const KEPT = 120;
const PITCH = 4;
const LINE = 2.2;
const TALL = 24;
const STEP = 1 / 30;
let motion: MediaQueryList | null = null;
const reduced = () => (motion ??= matchMedia('(prefers-reduced-motion: reduce)')).matches;

/** A canvas the size it's drawn, in device pixels; its CSS color is the ink. */
function fit(canvas: HTMLCanvasElement) {
  const r = canvas.getBoundingClientRect();
  const dpr = devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * dpr));
  const h = Math.max(1, Math.round(r.height * dpr));
  if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
  const g = canvas.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w: r.width, h: r.height, ink: getComputedStyle(canvas).color };
}

/** A moment's loudness as a line's height (0…1): quiet stays flat, speech stands up. */
const height = (level: number) => Math.pow(Math.max(0, (level - 0.18) / 0.82), 1.3);

/** How long you've been speaking. */
function Spoken() {
  const [s, set] = useState(0);
  useEffect(() => {
    const from = Date.now();
    const t = setInterval(() => set(Math.floor((Date.now() - from) / 1000)), 250);
    return () => clearInterval(t);
  }, []);
  return <time className="dictation-time" dir="ltr" dateTime={`PT${s}S`}>{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</time>;
}

/** The tape, and the time beside it. */
export function Waves({ levels }: { levels: Levels }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current!;
    const lines: number[] = [];
    let shown = 0;
    let target = 0;
    let fresh = false;
    let last = performance.now();
    const off = levels.subscribe((l) => {
      target = height(l);
      fresh = true;
    });
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const still = reduced();
      // A line a reading; a gap longer than half a second is one step, not a burst.
      const gap = (now - last) / 1000;
      if (gap >= STEP) {
        if (!fresh) target = shown * 0.8;
        shown += (target - shown) * (target > shown ? 0.65 : 0.3);
        lines.push(shown);
        if (lines.length > KEPT) lines.shift();
        fresh = false;
        last = gap > 0.5 ? now : last + STEP * 1000;
      }
      const glide = still ? 0 : Math.min(1, (now - last) / 1000 / STEP) * PITCH;
      const { g, w, h, ink } = fit(el);
      g.clearRect(0, 0, w, h);
      g.strokeStyle = ink;
      g.lineCap = 'round';
      g.lineWidth = LINE;
      for (let i = lines.length - 1, x = w - LINE / 2 - glide; i >= 0 && x > 0; i--, x -= PITCH) {
        const tall = Math.max(0, lines[i] * (Math.min(TALL, h) - LINE));
        g.globalAlpha = 0.25 + 0.75 * (x / w);
        g.beginPath();
        g.moveTo(x, h / 2 - tall / 2);
        g.lineTo(x, h / 2 + tall / 2);
        g.stroke();
      }
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      off();
    };
  }, [levels]);
  return (
    <>
      <canvas ref={canvas} className="dictation-waves" aria-hidden="true" />
      <Spoken />
    </>
  );
}

export function Halo({ levels }: { levels: Levels }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current!;
    let level = 0;
    let smoothed = 0;
    const off = levels.subscribe((l) => (level = l));
    let frame = 0;
    const start = performance.now();
    /** A soft blob, as the app's blobPath: eight points round a circle, each pushed out by two waves, joined by curves through their midpoints. */
    const blob = (g: CanvasRenderingContext2D, cx: number, cy: number, r: number, wobble: number, phase: number, seed: number) => {
      const pts = Array.from({ length: 8 }, (_, i) => {
        const a = (i / 8) * Math.PI * 2;
        const rr = r + wobble * (Math.sin(a * 2 + phase + seed) * 0.55 + Math.cos(a * 3 - phase * 1.3 + seed) * 0.45);
        return [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr];
      });
      const mid = (p: number[], q: number[]) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      g.beginPath();
      const m0 = mid(pts[7], pts[0]);
      g.moveTo(m0[0], m0[1]);
      for (let i = 0; i < 8; i++) {
        const m = mid(pts[i], pts[(i + 1) % 8]);
        g.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
      }
      g.fill();
    };
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const { g, w, h, ink } = fit(el);
      g.clearRect(0, 0, w, h);
      g.fillStyle = ink;
      // Its loudest stays inside the canvas (the app's: base × 1.44 and the wobble).
      const r = 0.3 * Math.min(w, h);
      if (reduced()) {
        g.globalAlpha = 0.24;
        g.beginPath();
        g.arc(w / 2, h / 2, r * 1.25, 0, Math.PI * 2);
        g.fill();
        return;
      }
      const norm = Math.max(0, Math.min(1, (level - 0.16) / 0.65));
      smoothed = smoothed * 0.78 + norm * 0.22;
      const amp = Math.max(0.08, smoothed * 0.65 + norm * 0.35);
      const t = (now - start) / 1000;
      g.globalAlpha = 0.18;
      blob(g, w / 2, h / 2, r * (1.06 + amp * 0.38), r * (0.06 + amp * 0.12), t * 2.1, 0.7);
      g.globalAlpha = 0.28;
      blob(g, w / 2, h / 2, r * (1.02 + amp * 0.24), r * (0.04 + amp * 0.08), -t * 2.7, 2.3);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      off();
    };
  }, [levels]);
  return <canvas ref={canvas} className="dictation-halo" aria-hidden="true" />;
}
