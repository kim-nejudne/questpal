'use client';
// ① The landing hero (DESIGN.md "/ Landing (v2)", mocks landing-v2-*): the active skin's painted art
// layers under the scrims, the nav, the copy and the world picker. The skin lasts for the visit only.
import type { SkinId } from '@questpal/shared';
import { useEffect, useRef, useState } from 'react';
import { Ornament } from '../components/panel';
import { useSkin } from './demo/skin';
import { hasArt, WorldPicker } from './world-picker';

const GITHUB = 'https://github.com/kim-nejudne/questpal';
const LAYERS = ['plate', 'creature', 'characters'] as const;

/** The files a skin's hero shows: its three painted layers, or the blurred plate. */
export const artFiles = (s: SkinId): string[] =>
  hasArt(s) ? LAYERS.map((l) => `/landing/${s}/${l}.webp`) : ['/landing/plate-blur.webp'];

// Fixed per index, so the server and the client render the same particles.
const PARTICLES = Array.from({ length: 32 }, (_, i) => ({
  left: `${(i * 37) % 100}%`,
  top: `${(i * 53) % 100}%`,
  '--d': `${12 + ((i * 7) % 9)}s`, // 12–20 s loops
  '--delay': `-${(i * 1.7) % 16}s`,
  '--size': `${2 + (i % 3)}px`,
}));

const fetched = new Set<string>();
function prefetch(s: SkinId) {
  for (const href of artFiles(s)) {
    if (fetched.has(href) || document.querySelector(`img[src="${href}"]`)) continue;
    fetched.add(href);
    const link = Object.assign(document.createElement('link'), { rel: 'prefetch', href });
    link.setAttribute('as', 'image');
    document.head.append(link);
  }
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// `fading`: the outgoing set, without particles, so at most 32 are ever on screen.
function Art({ skin, onShown, fading }: { skin: SkinId; onShown?: () => void; fading?: boolean }) {
  const [plate, ...rest] = artFiles(skin);
  return (
    <div
      className="hero-art-set"
      data-art={hasArt(skin) ? skin : 'none'}
      data-entering={onShown ? true : undefined}
      onAnimationEnd={(e) => e.target === e.currentTarget && onShown?.()}
    >
      {/* Decorative art, one file per layer and no srcset (DESIGN.md "Performance"). */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="hero-plate" src={plate} alt="" fetchPriority="high" />
      {rest.map((src, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={src} className={`hero-${LAYERS[i + 1]}`} src={src} alt="" />
      ))}
      {hasArt(skin) && !fading && (
        <div className="hero-particles">
          {PARTICLES.map((style, i) => (
            <span key={i} style={style} />
          ))}
        </div>
      )}
    </div>
  );
}

export function Hero() {
  const [skin, setSkin] = useState<SkinId>('fantasy');
  // The outgoing skin's art stays under the incoming one until its crossfade ends.
  const [prev, setPrev] = useState<SkinId | null>(null);
  const hero = useRef<HTMLElement>(null);
  useSkin(skin);

  // Parallax (transform only, one rAF per frame) while the hero is on screen; particles pause while
  // the tab is hidden. Reduced motion: neither (landing.css also turns them off).
  useEffect(() => {
    const el = hero.current!;
    let frame = 0;
    let visible = true;
    const update = () => {
      frame = 0;
      el.style.setProperty('--parallax', reduced() ? '0px' : `${window.scrollY}px`);
    };
    const onScroll = () => {
      if (visible && !frame) frame = requestAnimationFrame(update);
    };
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      onScroll();
    });
    const onVisibility = () => el.toggleAttribute('data-hidden', document.hidden);
    onVisibility(); // a page opened in a background tab starts paused
    io.observe(el);
    addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      io.disconnect();
      removeEventListener('scroll', onScroll);
      document.removeEventListener('visibilitychange', onVisibility);
      cancelAnimationFrame(frame);
    };
  }, []);

  const pick = (s: SkinId) => {
    if (s === skin) return;
    setPrev(reduced() ? null : skin);
    setSkin(s);
  };

  return (
    <section className="hero" ref={hero} aria-labelledby="hero-title">
      <div className="hero-art" aria-hidden="true">
        {prev && <Art skin={prev} fading />}
        <Art key={skin} skin={skin} onShown={prev ? () => setPrev(null) : undefined} />
        <div className="hero-scrim hero-scrim-x" />
        <div className="hero-scrim hero-scrim-top" />
        <div className="hero-scrim hero-scrim-bottom" />
      </div>
      <nav className="hero-nav" aria-label="Main">
        <span className="landing-logo">QuestPal</span>
        <a href="#under-the-hood" className="hero-link">
          How it works
        </a>
        <a href={GITHUB} className="hero-link">
          GitHub
        </a>
        <a href="/lab" className="hero-link">
          /lab
        </a>
        <a href="/login" className="hero-login hero-wide">
          Family login
        </a>
        <a href="/login" className="hero-login hero-narrow" aria-label="Family log in">
          Log in
        </a>
      </nav>
      <div className="hero-copy">
        <Ornament className="hero-ornament" />
        <h1 id="hero-title">
          {/* The mocks break after "the" in every skin. */}
          <span>Claude is the</span> <span>Dungeon Master.</span>
        </h1>
        <p className="hero-pitch">
          Claude tells the story. A pure, seeded rules engine owns every hit point, coin and roll,
          and changes them only through typed tools.
        </p>
        <div className="hero-actions">
          {/* /demo sends a visitor on to /demo/paused when the demo is off (F26, DECISIONS 48). */}
          <a href="/demo" className="btn btn-primary btn-xl">
            <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M4 2.5v13l11-6.5z" />
            </svg>
            Play the demo
          </a>
          <a href="#under-the-hood" className="btn btn-xl hero-how hero-wide">
            How it works ↓
          </a>
        </div>
        <p className="hero-meta">~8 min · no sign-up · made for your phone</p>
        <WorldPicker skin={skin} onPick={pick} onPeek={prefetch} />
      </div>
    </section>
  );
}
