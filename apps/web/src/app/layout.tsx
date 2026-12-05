import type { Metadata, Viewport } from 'next';
import {
  Atkinson_Hyperlegible_Next,
  Audiowide,
  Bangers,
  Bungee,
  Chewy,
  Exo_2,
  Fraunces,
  Fredoka,
  JetBrains_Mono,
  Mystery_Quest,
  Oxanium,
  Pirata_One,
} from 'next/font/google';
import type { ReactNode } from 'react';
import { TEXT_SCALE_SCRIPT } from '../lib/text-scale';
import './globals.css';

const body = Atkinson_Hyperlegible_Next({
  subsets: ['latin'],
  weight: ['400', '700'],
  display: 'swap',
  variable: '--font-next-body',
  adjustFontFallback: false, // next/font has no metrics for this face yet
});
const fraunces = Fraunces({
  subsets: ['latin'],
  weight: ['600'],
  display: 'swap',
  variable: '--font-next-fraunces',
});
// Pirates skin only: not preloaded, and only [data-skin='pirates'] uses it (globals.css).
const pirata = Pirata_One({
  subsets: ['latin'],
  weight: '400',
  display: 'swap',
  variable: '--font-next-pirata',
  preload: false,
});
// Sci-fi skin only, like Pirata One: only [data-skin='scifi'] uses it.
const oxanium = Oxanium({
  subsets: ['latin'],
  weight: ['600'],
  display: 'swap',
  variable: '--font-next-oxanium',
  preload: false,
});
// The F74 theme skins' display faces, each used only under its own [data-skin] (globals.css).
const bungee = Bungee({
  subsets: ['latin'],
  weight: '400',
  display: 'swap',
  variable: '--font-next-bungee',
  preload: false,
});
const audiowide = Audiowide({
  subsets: ['latin'],
  weight: '400',
  display: 'swap',
  variable: '--font-next-audiowide',
  preload: false,
});
const chewy = Chewy({
  subsets: ['latin'],
  weight: '400',
  display: 'swap',
  variable: '--font-next-chewy',
  preload: false,
});
const bangers = Bangers({
  subsets: ['latin'],
  weight: '400',
  display: 'swap',
  variable: '--font-next-bangers',
  preload: false,
});
const fredoka = Fredoka({
  subsets: ['latin'],
  weight: ['600'],
  display: 'swap',
  variable: '--font-next-fredoka',
  preload: false,
});
const exo = Exo_2({
  subsets: ['latin'],
  weight: ['600'],
  display: 'swap',
  variable: '--font-next-exo',
  preload: false,
});
const mystery = Mystery_Quest({
  subsets: ['latin'],
  weight: '400',
  display: 'swap',
  variable: '--font-next-mystery',
  preload: false,
});
// Inspector only, so it is not preloaded.
const mono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '700'],
  display: 'swap',
  variable: '--font-next-mono',
  preload: false,
});

export const metadata: Metadata = {
  title: 'QuestPal',
  description: 'Kid-friendly tabletop adventures with an AI Dungeon Master.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      data-skin="fantasy"
      className={`${body.variable} ${fraunces.variable} ${pirata.variable} ${oxanium.variable} ${bungee.variable} ${audiowide.variable} ${chewy.variable} ${bangers.variable} ${fredoka.variable} ${exo.variable} ${mystery.variable} ${mono.variable}`}
      // The head script below sets --text-scale on <html> before React hydrates.
      suppressHydrationWarning
    >
      <head>
        {/* The one allowed use: a constant with no input (lib/text-scale.ts), not model text. */}
        {/* eslint-disable-next-line no-restricted-syntax */}
        <script dangerouslySetInnerHTML={{ __html: TEXT_SCALE_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
