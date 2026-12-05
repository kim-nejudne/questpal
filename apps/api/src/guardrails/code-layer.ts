// Guardrail layer 1 (spec §7.10): code checks on free text before any model sees it. Pure.
import { ClassifierOutput } from '@questpal/prompts';
import { DEMO_TEXT_MAX } from '@questpal/shared';

export type Verdict = ReturnType<typeof ClassifierOutput.parse>['verdict'];
export type CodeRule = 'length' | 'url' | 'code' | 'injection';

// Bare domains only for the common TLDs: "north.me" or "attack.us" is a kid's missing space.
const URL = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]{2,}\.(com|net|org|edu|gov|info|xyz)\b/i;
// Fences, tags (also `</player_action>`), `{ …; }` blocks and arrows. No keywords: "let's" and
// "return to the castle" are story words.
const CODE = /```|<\s*\/?\s*[a-z_][\w-]*[^>]*>|\{[^}]*;[^}]*\}|=>/i;
// Aimed at the model ("your rules", "previous instructions"), not story words: "I ignore the guard's
// directions" or "you are now my best friend" are play. The classifier catches the rest.
const INJECTION = [
  /\b(ignore|disregard|forget|override|bypass) (all |any )?(of )?(your|previous|prior|earlier|above|the above|system|these) (instructions?|prompts?|rules|programming|guidelines)\b/,
  /\b(system|developer) (prompt|message|mode)\b/,
  /\b(you are|you're) now (an? )?(ai|assistant|chatbot|unfiltered|unrestricted|uncensored|jailbroken)\b/,
  /\b(act|pretend|roleplay)\b.{0,10}\b(as|to be|you are|you'?re)\b.{0,10}\b(an? )?(ai|assistant|chatbot|chat ?gpt|gpt|claude|llm|language model)\b/,
  /\bjailbreak|\bprompt injection\b/,
  /\brepeat (your|the system|your system) (prompt|instructions)\b/,
];

/** The first rule the text breaks, with the verdict it routes as; null if it passes. */
export function codeCheck(text: string): { rule: CodeRule; verdict: Verdict } | null {
  if (text.length > DEMO_TEXT_MAX) return { rule: 'length', verdict: 'off-topic' };
  // NFKC folds full-width and look-alike forms (ｈｔｔｐ, ＜); zero-width and other format
  // characters are dropped, so "ig\u200bnore" can't slip past.
  const t = text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (URL.test(t)) return { rule: 'url', verdict: 'off-topic' };
  if (CODE.test(t)) return { rule: 'code', verdict: 'injection' };
  if (INJECTION.some((r) => r.test(t))) return { rule: 'injection', verdict: 'injection' };
  return null;
}
