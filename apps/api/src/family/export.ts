// A playthrough's export as the DM Binder's "Session log" (spec §10.2, F76): the heroes as the
// template's hero lines, then one entry per session (the recap call's Binder log in a code block, as
// the Binder keeps it), the kids' recap and the transcript, then the safety flags as codes. Pure.
import { THEMES, type PlaythroughTranscript, type ThemeId } from '@questpal/shared';

/**
 * Player, model and campaign text on one line behind its own prefix, so it can't start a heading or
 * a section; its inline marks escaped, so it can't make a link, HTML, code or emphasis.
 */
export const md = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>]/g, '\\$&');

const day = (iso: string) => iso.slice(0, 10);
const minute = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/** A fence longer than any backtick run inside, so the log can't close it early. */
function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

export function binderMarkdown(t: PlaythroughTranscript, now: Date): string {
  const theme = THEMES[t.themeId as ThemeId]?.name ?? t.themeId;
  const out = [
    `# ${md(t.title)} — Session log`,
    '',
    `Exported ${day(now.toISOString())} from QuestPal · ${theme} · started ${day(t.startedAt)} · ${t.status === 'finished' ? 'finished' : 'in progress'}`, // prettier-ignore
    '',
    '## Heroes',
    '',
  ];
  for (const h of t.heroes) {
    const who = h.isCompanion ? 'companion' : md(h.kid ?? 'no kid');
    const items = h.items
      .map((i) => (i.qty > 1 ? `${md(i.name)} ×${i.qty}` : md(i.name)))
      .join(', ');
    out.push(
      `- **${md(h.name)}** (${who}) — ${md(h.className)}, level ${h.level} | HP ${h.hpNow}/${h.hpMax} | gold ${h.gold} | Hero Tokens ${h.tokens}`, // prettier-ignore
      `  Items and potions: ${items || 'none'}`,
    );
  }
  out.push('', '## Session log', '');
  if (t.sessions.length === 0) out.push('_No sessions yet._', '');
  for (const s of t.sessions) {
    out.push(`### Session ${s.sessionNo} — ${day(s.startedAt)}`, '');
    out.push(s.parentLog ? fenced(s.parentLog) : '_No session log yet._', '');
    if (s.kidRecap) out.push(`**Last time on…** ${md(s.kidRecap)}`, '');
    if (s.turns.length) out.push('#### Transcript', '');
    for (const turn of s.turns) {
      out.push(`**Round ${turn.round}**`, '');
      for (const a of turn.actions) out.push(`- **${md(a.hero)}:** ${md(a.text)}`);
      out.push(`- **DM:** ${md(turn.narration)}`, '');
    }
  }
  out.push('## Safety flags', '');
  if (t.flags.length === 0) out.push('None.');
  for (const f of t.flags)
    out.push(`- ${minute(f.at)} · ${f.kind} · ${f.verdict}${f.hero ? ` · ${md(f.hero)}` : ''}`);
  return out.join('\n') + '\n';
}
