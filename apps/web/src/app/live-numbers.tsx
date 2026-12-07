// ⑤ Live numbers (DESIGN.md "/ Landing (v2)" ⑤ and "Stat tiles (landing live numbers)", spec §13).
// Rendered on the server from `GET /api/lab` (cached 60 s); when it doesn't answer, the offline panel
// with the caps from `CAPS` (mock `landing-v2-states` A).
import type { LabData } from '@questpal/shared';
import {
  cents,
  liveNumbers,
  loadLab,
  money,
  offlineCaps,
  type LiveNumbers as View,
} from '../lib/live-numbers';

const GITHUB = 'https://github.com/kim-nejudne/questpal';

export async function LiveNumbers() {
  const data = await loadLab(process.env.NEXT_PUBLIC_API_ORIGIN ?? '');
  return <LiveNumbersView data={data} now={new Date()} />;
}

/** A malformed answer renders the offline panel too, never a broken page. */
function viewOf(data: LabData | null): View | null {
  try {
    return data && liveNumbers(data);
  } catch {
    return null;
  }
}

export function LiveNumbersView({ data, now }: { data: LabData | null; now: Date }) {
  const view = viewOf(data);
  return (
    <section className="lsec live" aria-labelledby="live-title">
      <div className="live-head">
        <div>
          <p className="eyebrow">
            Live from GET <span className="live-path">/api/lab</span>
          </p>
          <h2 id="live-title">Numbers, not adjectives.</h2>
          <p className="lede">
            Straight from GET /api/lab, the endpoint behind /lab: the newest eval run, the hard caps
            and what has been spent against them.
          </p>
        </div>
        {view && (
          <div className="live-side">
            <p className="live-updated">
              updated {now.toISOString().slice(11, 16)} UTC · cached 60 s
            </p>
            <a className="live-all live-all-wide" href="/lab">
              Every suite on /lab →
            </a>
          </div>
        )}
      </div>
      {view ? <Tiles view={view} /> : <Offline />}
      {view && (
        <a className="live-all live-all-narrow" href="/lab">
          Every suite on /lab →
        </a>
      )}
    </section>
  );
}

function Tiles({ view }: { view: View }) {
  const { evals, caps, testing, perPlay } = view;
  return (
    <div className="live-grid">
      <div className="insp live-tile live-evals">
        <h3 className="label">Latest DM eval run · smoke</h3>
        {evals ? (
          <>
            <p className="live-meta">{evals.meta}</p>
            <ul className="live-rows" role="list">
              {evals.rows.map((r) => (
                <li key={r.metric} data-ok={r.ok}>
                  <span className="live-status">{r.ok ? '✓ pass' : '✗ miss'}</span>
                  <span className="live-name">
                    {r.label}
                    <small>{r.gate}</small>
                  </span>
                  <span className="live-frac">
                    {r.k}/{r.n}
                  </span>
                </li>
              ))}
            </ul>
            <p className="live-note">
              A smoke run is 1–4 cases per gate, so one miss is a big share. A hard-gate miss fails
              the run in CI; the full suites and their history are on /lab.
            </p>
          </>
        ) : (
          <p className="live-note">No smoke run yet. The suites and their history are on /lab.</p>
        )}
      </div>
      <div className="insp live-tile live-caps">
        <h3 className="label">Hard caps · checked before every call</h3>
        <ul className="live-rows" role="list">
          {caps.map((c) => (
            <li key={c.category}>
              <span className="live-cap">
                <b>{c.category}</b>
                <span>{c.caps}</span>
              </span>
              <span className="live-bar" aria-hidden="true">
                <span style={{ width: `${c.share * 100}%` }} />
              </span>
              <small>spent {cents(c.spentUsd)}</small>
            </li>
          ))}
        </ul>
      </div>
      <div className="insp live-tile live-small">
        <h3 className="label">
          Testing budget<span className="live-wide"> used</span>
        </h3>
        <p className="live-big">{cents(testing?.spentUsd ?? 0)}</p>
        <p className="live-note">
          of {money(testing?.capUsd ?? 0)}
          <span className="live-wide"> lifetime</span>, every eval run so far
        </p>
      </div>
      <div className="insp live-tile live-small">
        <h3 className="label">
          Cost per <span className="live-wide">demo </span>play
        </h3>
        {perPlay ? (
          <>
            <p className="live-big">{cents(perPlay.after)}</p>
            <p className="live-note">
              {perPlay.before !== null && `was ${cents(perPlay.before)} before prompt caching · `}
              {perPlay.n} {perPlay.n === 1 ? 'session' : 'sessions'}
            </p>
          </>
        ) : (
          <>
            <p className="live-empty">
              Not <span className="live-wide">measured </span>yet
            </p>
            <p className="live-note">
              Measured after prompt caching (§8).
              <span className="live-wide">
                {' '}
                Until then this tile shows how it will be measured, not a number.
              </span>
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Offline() {
  return (
    <div className="live-offline insp">
      <p className="label">Live numbers are offline</p>
      <p className="live-offline-title">
        The numbers service didn’t answer, so here is what doesn’t need it.
      </p>
      <p className="live-offline-sub">Hard caps (constants in packages/shared/src/caps.ts)</p>
      <ul className="live-offline-caps" role="list">
        {offlineCaps().map((c) => (
          <li key={c.category}>
            <b>{c.category}</b> {c.text}
          </li>
        ))}
      </ul>
      <p className="live-offline-links">
        <a href="/lab">Try /lab →</a>
        <a href={`${GITHUB}/tree/main/evals`}>Eval suites on GitHub →</a>
      </p>
    </div>
  );
}
