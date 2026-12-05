'use client';
import { SKIN_IDS, type ChoiceIcon, type SkinId } from '@questpal/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '../../../components/button';
import { EventChip } from '../../../components/event-chip';
import { Die } from '../../../components/die';
import { HpBar } from '../../../components/hp-bar';
import { CHOICE_ICON, ICON_NAMES, Icon } from '../../../components/icon';
import { Ornament, Panel } from '../../../components/panel';
import { Portrait } from '../../../components/portrait';
import { TextSizeControl } from '../../../components/text-size-control';
import { portraitOf } from '../../demo/archetypes';

const SKIN_LABEL: Record<SkinId, string> = {
  fantasy: 'Fantasy',
  pirates: 'Pirates',
  scifi: 'Sci-fi',
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-bold text-lg">{title}</h2>
      {children}
    </section>
  );
}

export function Showcase() {
  const [skin, setSkin] = useState<SkinId>('fantasy');
  useEffect(() => {
    const root = document.documentElement;
    const before = root.dataset.skin;
    root.dataset.skin = skin;
    return () => {
      if (before) root.dataset.skin = before;
    };
  }, [skin]);

  return (
    <main className="mx-auto flex max-w-[520px] flex-col gap-8 p-4">
      <header className="flex flex-col gap-3">
        <h1 className="display-title">Components</h1>
        <div className="segmented" role="group" aria-label="Skin">
          {SKIN_IDS.map((s) => (
            <Button key={s} size="sm" aria-pressed={skin === s} onClick={() => setSkin(s)}>
              {SKIN_LABEL[s]}
            </Button>
          ))}
        </div>
        <TextSizeControl />
        <Ornament />
      </header>

      <Section title="Buttons">
        <Button variant="primary" size="xl" icon="game-die">
          Roll d20 + Quick (+3)
        </Button>
        <Button variant="primary" icon="check">
          Start adventure
        </Button>
        <Button icon="speech">Ask the innkeeper about the dragon</Button>
        <Button size="sm" icon="repeat">
          Hear again
        </Button>
        <Button variant="try" size="sm" icon="wrench">
          Try: ask the DM for 1000 gold
        </Button>
        <Button variant="primary" loading icon="check">
          I’m ready!
        </Button>
        <Button size="xl" icon="lock" disabled>
          Send on your turn
        </Button>
        <Button size="sm" icon="lock" disabled>
          Potion (after your turn)
        </Button>
        <div className="flex gap-2">
          <Button variant="icon" icon="book" aria-label="Reading level 9 to 10">
            9–10
          </Button>
          <Button variant="icon" icon="speaker" aria-label="Read aloud" aria-pressed />
          <Button variant="icon" icon="lock" aria-label="Under the hood (locked)" disabled />
          <Button variant="icon" icon="muted" aria-label="Read aloud" aria-pressed={false} />
          <Button variant="icon" icon="wrench" aria-label="Under the hood" />
        </div>
      </Section>

      <Section title="Suggestion buttons (choice icons)">
        {(Object.keys(CHOICE_ICON) as ChoiceIcon[]).map((c) => (
          <Button key={c} icon={CHOICE_ICON[c]}>
            {c}
          </Button>
        ))}
      </Section>

      <Section title="Event chips">
        <div className="flex flex-wrap gap-2">
          <EventChip type="hp" amount={-2} hero="Bramble" />
          <EventChip type="hp" amount={3} />
          <EventChip type="gold" amount={5} />
          <EventChip type="token" amount={-1} />
          <EventChip type="item" item="Rope" amount={1} />
          <EventChip
            type="dice"
            roll={14}
            bonus={{ value: 3, stat: 'Quick' }}
            outcome="Success!"
            hero="Wren"
          />
          <EventChip type="dice" roll={9} outcome="Miss!" hero="Goblin" />
          <EventChip type="move" move="Shield Up!" icon="shield" hero="Bramble" />
          <EventChip type="map" place="The Old Mill" />
          <EventChip type="reject" message="No magic gold. The rules say no!" />
        </div>
        <div className="flex flex-wrap gap-2">
          <EventChip type="hp" amount={-2} hero="Bramble" tv />
          <EventChip type="gold" amount={5} tv />
        </div>
      </Section>

      <Section title="Panels">
        <Panel>
          <p className="leading-[var(--leading-narration)]">
            The lantern flickers. Somewhere below, something drips, then giggles.
          </p>
          <Ornament />
        </Panel>
        <Panel accent className="flex flex-col gap-3">
          <p className="font-bold">
            <Icon name="game-die" /> The DM asks for a roll!
          </p>
          <div className="flex items-center gap-3">
            <Die value="?" />
            <Button variant="primary" size="xl" icon="game-die" className="flex-1">
              Roll d20 + Quick (+3)
            </Button>
          </div>
        </Panel>
      </Section>

      <Section title="Dice">
        <div className="flex items-center gap-3">
          <Die value="?" />
          <Die value={17} label="d20 showing 17" />
          <Die value={20} size={120} />
        </div>
      </Section>

      <Section title="HP bars and portraits">
        <HpBar hp={10} max={10} />
        <HpBar hp={4} max={12} />
        <HpBar hp={0} max={9} />
        <HpBar hp={7} max={10} tv />
        <div className="flex flex-wrap items-center gap-3">
          <Portrait icon={portraitOf('sharpshooter', skin)} size={36} label="Wren" />
          <Portrait icon={portraitOf('protector', skin)} size={44} label="Bramble" />
          <Portrait icon={portraitOf('brain', skin)} size={52} label="Pip" />
          <Portrait icon={portraitOf('trickster', skin)} size={64} label="Nova" />
          <Portrait icon="mage" size={80} label="The DM" />
        </div>
      </Section>

      <Section title="Icons">
        <ul className="grid grid-cols-6 gap-3">
          {ICON_NAMES.map((n) => (
            <li key={n} className="flex flex-col items-center gap-1 text-xs text-text-muted">
              <Icon name={n} size={32} />
              <span className="max-w-full truncate">{n}</span>
            </li>
          ))}
        </ul>
      </Section>
    </main>
  );
}
