// Travel, discovery, chapters, level-up and memory notes (spec §7.5, §4.6; Binder "Leveling up").
// DECISIONS 35.
import type { Stat } from '@questpal/shared';
import type { GameEvent, RejectionCode } from './apply.js';
import type { Discoverable, GameState } from './state.js';

export type MemoryKind = 'npc_fact' | 'promise' | 'unfinished' | 'item_note';
export const MEMORY_KINDS: readonly MemoryKind[] = [
  'npc_fact',
  'promise',
  'unfinished',
  'item_note',
];
export const MEMORY_TEXT_MAX = 200; // characters (spec §7.5)

export type LevelUpChoice = { kind: 'stat'; stat: Stat } | { kind: 'move'; moveId: string };

export type ProgressCommand =
  | { type: 'move_party'; locationId: string }
  | { type: 'reveal'; kind: Discoverable; id: string }
  | { type: 'complete_chapter'; chapterId: string }
  // A device action: each hero picks once per level gained.
  | { type: 'choose_level_up'; heroId: string; choice: LevelUpChoice }
  | { type: 'remember'; kind: MemoryKind; text: string; entityIds: string[] };

export type ProgressEvent =
  | { type: 'party_moved'; from: string; locationId: string }
  | { type: 'revealed'; kind: Discoverable; id: string }
  // nextChapterId is null when the last chapter ends the adventure.
  | { type: 'chapter_completed'; chapterId: string; nextChapterId: string | null }
  | { type: 'leveled_up'; heroId: string; level: number; hpMax: number; hp: number }
  | { type: 'level_up_chosen'; heroId: string; choice: LevelUpChoice }
  // The API writes it to memory_facts; the text is DM free text (DECISIONS 35).
  | { type: 'remembered'; kind: MemoryKind; text: string; entityIds: string[] };

// Own keys only, so a stray runtime kind like `toString` is rejected, not looked up.
function listOf(s: GameState, kind: Discoverable): { id: string }[] | undefined {
  const lists = { location: s.campaign.locations, clue: s.campaign.clues, npc: s.campaign.npcs, item: s.campaign.items }; // prettier-ignore
  return Object.hasOwn(lists, kind) ? lists[kind] : undefined;
}

function discover(s: GameState, kind: Discoverable, id: string, events: GameEvent[]) {
  if (s.discovered[kind].includes(id)) return;
  s.discovered[kind].push(id);
  events.push({ type: 'revealed', kind, id });
}

export function applyProgress(
  s: GameState,
  cmd: ProgressCommand,
  events: GameEvent[],
): RejectionCode | null {
  switch (cmd.type) {
    case 'move_party': {
      if (s.combat) return 'no_travel_in_combat';
      const to = s.campaign.locations.find((l) => l.id === cmd.locationId);
      if (!to) return 'unknown_location';
      const here = s.campaign.locations.find((l) => l.id === s.locationId)!;
      // Connections count both ways, as the campaign validator reads them (DECISIONS 35).
      if (!here.connections.includes(to.id) && !to.connections.includes(here.id))
        return 'not_connected';
      const from = s.locationId;
      s.locationId = to.id;
      events.push({ type: 'party_moved', from, locationId: to.id });
      discover(s, 'location', to.id, events);
      return null;
    }

    case 'reveal': {
      if (!listOf(s, cmd.kind)?.some((x) => x.id === cmd.id)) return 'nothing_to_reveal';
      discover(s, cmd.kind, cmd.id, events); // revealing it again changes nothing
      return null;
    }

    case 'complete_chapter': {
      if (s.finished) return 'adventure_over';
      if (cmd.chapterId !== s.chapterId) return 'not_this_chapter';
      if (s.combat) return 'in_combat';
      const chapters = [...s.campaign.chapters].sort((a, b) => a.number - b.number);
      const next = chapters[chapters.findIndex((c) => c.id === s.chapterId) + 1];
      // Every chapter ends with a level-up: +2 max HP now, one choice owed (Binder "Leveling up").
      for (const h of s.heroes) {
        h.level++;
        h.hpMax += 2;
        if (h.hp > 0) h.hp += 2; // a knocked-out hero still needs help up
        h.levelUps++;
      }
      events.push({
        type: 'chapter_completed',
        chapterId: s.chapterId,
        nextChapterId: next?.id ?? null,
      });
      for (const h of s.heroes)
        events.push({ type: 'leveled_up', heroId: h.id, level: h.level, hpMax: h.hpMax, hp: h.hp });
      if (!next) {
        s.finished = true;
        return null;
      }
      // Leftover loot stays in the old chapter; the new chapter brings its own budget.
      s.chapterId = next.id;
      s.loot = { gold: next.lootBudget.gold, itemIds: [...next.lootBudget.itemIds] };
      return null;
    }

    case 'choose_level_up': {
      const h = s.heroes.find((x) => x.id === cmd.heroId);
      if (!h) return 'unknown_hero';
      if (h.levelUps < 1) return 'no_level_up';
      const { choice } = cmd;
      if (choice.kind === 'stat') {
        if (!Object.hasOwn(h.stats, choice.stat)) return 'bad_choice'; // not `in`: `toString` would pass
        h.stats[choice.stat]++;
      } else if (choice.kind === 'move') {
        const m = h.moves.find((x) => x.id === choice.moveId);
        if (!m) return 'unknown_move';
        if (m.usage !== 'per-rest') return 'not_a_rest_move'; // "one extra use of a once-per-rest move"
        m.max++;
      } else return 'bad_choice';
      h.levelUps--;
      events.push({ type: 'level_up_chosen', heroId: h.id, choice });
      return null;
    }

    case 'remember': {
      if (!MEMORY_KINDS.includes(cmd.kind)) return 'bad_note';
      const text = cmd.text.trim();
      if (text.length === 0 || text.length > MEMORY_TEXT_MAX) return 'bad_note';
      const c = s.campaign;
      const known = new Set(
        [s.heroes, c.locations, c.npcs, c.items, c.clues, c.monsters].flatMap((l) =>
          l.map((x) => x.id),
        ),
      );
      if (!cmd.entityIds.every((id) => known.has(id))) return 'unknown_entity';
      events.push({
        type: 'remembered',
        kind: cmd.kind,
        text,
        entityIds: [...new Set(cmd.entityIds)],
      });
      return null;
    }
  }
}
