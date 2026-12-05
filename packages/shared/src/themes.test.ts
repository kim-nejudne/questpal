import { describe, expect, it } from 'vitest';
import { ArchetypeId } from './campaign.js';
import { SKIN_IDS, THEMES, ThemeId, skinFor } from './themes.js';

describe('THEMES', () => {
  it('defines the 10 launch themes plus Other…', () => {
    expect(Object.keys(THEMES)).toEqual(ThemeId.options);
    expect(ThemeId.options).toHaveLength(11);
    expect(THEMES.other.name).toBe('Other…');
  });

  it.each(ThemeId.options)('%s has every field filled', (id) => {
    const t = THEMES[id];
    expect(t.id).toBe(id);
    expect(Object.keys(t.archetypeNames).sort()).toEqual([...ArchetypeId.options].sort());
    for (const name of Object.values(t.archetypeNames)) expect(name.trim()).not.toBe('');
    expect(new Set(Object.values(t.archetypeNames)).size).toBe(4);
    expect(t.safetyRules.length).toBeGreaterThanOrEqual(1);
    expect(t.framing.trim()).not.toBe('');
    expect(t.monsterStyle.trim()).not.toBe('');
    expect(SKIN_IDS).toContain(t.skin);
  });

  it('keeps the spec §5.1 fantasy and pirates names', () => {
    expect(THEMES.fantasy.archetypeNames).toEqual({
      protector: 'Knight',
      sharpshooter: 'Ranger',
      trickster: 'Rogue',
      brain: 'Wizard',
    });
    expect(THEMES.pirates.archetypeNames).toEqual({
      protector: 'Swashbuckler',
      sharpshooter: 'Lookout',
      trickster: 'Scallywag',
      brain: 'Sea Witch',
    });
  });

  it.each([
    ['scifi', /abduction/],
    ['pirates', /rum/],
    ['post-apocalyptic', /famine.*disease.*nukes/],
    ['cyberpunk', /body horror.*corporate violence/],
    ['dinosaurs', /eaten/],
    ['superheroes', /casualties/],
    ['underwater', /drowning/],
    ['space-station', /airlock/],
    ['haunted-house', /possession/],
  ] as const)('%s carries its spec §10.1 rule', (id, rule) => {
    expect(THEMES[id].safetyRules.join(' ')).toMatch(rule);
  });
});

describe('skinFor', () => {
  it('gives the three base themes their own skin', () => {
    expect(skinFor('fantasy')).toBe('fantasy');
    expect(skinFor('pirates')).toBe('pirates');
    expect(skinFor('scifi')).toBe('scifi');
  });

  it('gives every launch theme its own skin, and lists no skin without a theme', () => {
    const launch = ThemeId.options.filter((id) => id !== 'other');
    for (const id of launch) expect(skinFor(id)).toBe(id);
    expect([...SKIN_IDS].sort()).toEqual([...launch].sort());
  });

  it.each([
    ['A ship of mermaids hunting sunken treasure', 'pirates'],
    ['Robots on a moon base with lasers', 'scifi'],
    ['A unicorn kingdom with a friendly dragon', 'fantasy'],
    ['MAGIC SCHOOL for young witches', 'fantasy'],
    ['Spooky ghosts in a haunted mansion', 'haunted-house'],
    ['A dinosaur egg near the volcano', 'dinosaurs'],
    ['Hackers in a neon city', 'cyberpunk'],
  ] as const)('maps the custom theme "%s" to %s', (text, skin) => {
    expect(skinFor('other', text)).toBe(skin);
  });

  it.each([
    ['Start a bakery this season', 'fantasy'],
    ['A treasure search', 'pirates'],
    ['Seasons of starfish', 'underwater'],
    ['A supermarket spaceship', 'space-station'],
  ] as const)('matches whole words, not word starts, in "%s"', (text, skin) => {
    expect(skinFor('other', text)).toBe(skin);
  });

  it('falls back to fantasy for a custom theme with no match or no text', () => {
    expect(skinFor('other', 'a bakery contest')).toBe('fantasy');
    expect(skinFor('other')).toBe('fantasy');
  });

  it('ignores custom text for a launch theme', () => {
    expect(skinFor('scifi', 'pirate ship')).toBe('scifi');
  });
});
