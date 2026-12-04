import type { Metadata, Viewport } from 'next';
import { Atkinson_Hyperlegible_Next, Fraunces, JetBrains_Mono } from 'next/font/google';
import type { ReactNode } from 'react';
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
      className={`${body.variable} ${fraunces.variable} ${mono.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
