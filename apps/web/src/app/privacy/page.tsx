// `/privacy` (spec §9.6, §10.4): what QuestPal stores, for how long, and who processes it. Static.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Ornament } from '../../components/panel';
import '../login/login.css';
import './privacy.css';

export const metadata: Metadata = { title: 'Privacy · QuestPal' };

const GITHUB = 'https://github.com/kim-nejudne/questpal';

export default function PrivacyPage() {
  return (
    <main className="account-page privacy-page">
      <Ornament />
      <h1>Privacy</h1>
      <p>
        QuestPal is a small hobby project. It keeps as little as it can, for as short as it can.
      </p>

      <section aria-labelledby="demo">
        <h2 id="demo">The public demo</h2>
        <p>There is no sign-up. When you play, we store:</p>
        <ul>
          <li>the adventure and hero you picked, and the hero&apos;s name;</li>
          <li>what you typed or tapped, and what the Dungeon Master wrote back;</li>
          <li>the game&apos;s tool calls, token counts, cost, speed and safety checks;</li>
          <li>whether you played on a phone or a computer (nothing more about the device).</li>
        </ul>
        <p>
          Your internet address (IP) is never stored. We keep only a scrambled code made from it
          with a secret that changes every day, and use it only to limit how many games one place
          can start. Shortly after midnight (UTC) that day&apos;s secret is deleted, so the code
          can&apos;t be traced back to an address.
        </p>
        <p>
          <strong>Everything you wrote and read is deleted after 30 days.</strong> We keep only
          daily totals with no text: how many games, how many finished, how many safety flags, and
          what they cost. Our nightly backup copies, and the database host&apos;s short restore
          history, are gone within 7 days after that.
        </p>
        <p>
          The demo uses two cookies: one keeps your game going for a day, the other counts
          today&apos;s games. There are no ads, no analytics and no third-party tracking cookies.
          Cloudflare&apos;s Turnstile checks that you are not a bot when a game starts. Your text
          size and read-aloud choices are saved in your own browser, not sent to us.
        </p>
      </section>

      <section aria-labelledby="families">
        <h2 id="families">Families</h2>
        <p>
          Family accounts are invite-only. A family&apos;s stories, heroes and kids&apos; profiles
          stay until a parent deletes them. Backups are deleted after 7 days.
        </p>
      </section>

      <section aria-labelledby="processors">
        <h2 id="processors">Who else handles the data</h2>
        <ul>
          <li>
            <strong>Anthropic</strong> runs Claude, the Dungeon Master. Your words and the story so
            far go to its API to write each reply.
          </li>
          <li>
            <strong>Voyage AI</strong> turns short story facts from family games into search
            vectors, so the Dungeon Master remembers them. In long campaigns, each round&apos;s
            actions go to it too, to find the facts that matter.
          </li>
          <li>
            <strong>Neon</strong> hosts the database. <strong>Vercel</strong> serves the web pages,
            and <strong>DigitalOcean</strong> runs the game server and keeps the backups.
          </li>
          <li>
            <strong>Backblaze B2</strong> stores an encrypted copy of the same nightly backups, in
            case the server is lost. It holds the same 7 days of copies, no more.
          </li>
        </ul>
      </section>

      <section aria-labelledby="voice">
        <h2 id="voice">Talking and listening</h2>
        <p>
          Reading aloud uses your browser&apos;s own voice. Speaking to the game (family games only,
          off for each kid until a parent turns it on) uses your browser&apos;s speech recognition,
          which may send the audio to the browser&apos;s maker: Google for Chrome, Apple for Safari.
          Where the browser can recognize speech on the device, we ask it to.
        </p>
      </section>

      <section aria-labelledby="credits">
        <h2 id="credits">Credits and licenses</h2>
        <ul>
          <li>Code: MIT. Dragonfall Keep and hand-written adventures: CC BY-NC 4.0, by Kim.</li>
          <li>Icons: Noto Emoji by Google, Apache License 2.0.</li>
        </ul>
        <a href={GITHUB}>QuestPal on GitHub</a>
        <a href="https://github.com/googlefonts/noto-emoji">Noto Emoji on GitHub</a>
      </section>

      <Link href="/">Back to QuestPal</Link>
    </main>
  );
}
