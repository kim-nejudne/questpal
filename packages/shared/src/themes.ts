// The launch themes, spec §10.1 and §5.1: static data in code (spec §6). A theme renames the four
// fixed archetypes and carries its own safety rules on top of the hard rules every theme follows.
// SPEC-QUESTION: DECISIONS 29 (names beyond fantasy and pirates, skin mapping, custom matching).
import { z } from 'zod';
import type { ArchetypeId } from './campaign.js';

export const ThemeId = z.enum([
  'fantasy',
  'scifi',
  'pirates',
  'post-apocalyptic',
  'cyberpunk',
  'dinosaurs',
  'superheroes',
  'underwater',
  'space-station',
  'haunted-house',
  'other',
]);
export type ThemeId = z.infer<typeof ThemeId>;

// Fallback first: a custom theme with no keyword match, or a tie, takes the earliest skin.
export const SKIN_IDS = [
  'fantasy',
  'pirates',
  'scifi',
  'post-apocalyptic',
  'cyberpunk',
  'dinosaurs',
  'superheroes',
  'underwater',
  'space-station',
  'haunted-house',
] as const;
export type SkinId = (typeof SKIN_IDS)[number];

export type Theme = {
  id: ThemeId;
  name: string;
  framing: string; // the kid-appropriate framing, spec §10.1
  safetyRules: string[];
  archetypeNames: Record<ArchetypeId, string>;
  monsterStyle: string;
  skin: SkinId; // the theme's own skin; Other… starts at fantasy (skinFor matches its text)
  keywords: string[]; // whole words (plural ok), or a stem ending in *, that pull a custom theme toward this theme's skin
};

export const THEMES: Record<ThemeId, Theme> = {
  fantasy: {
    id: 'fantasy',
    name: 'Fantasy',
    framing: 'Binder tone: dragons, castles, goofy goblins',
    safetyRules: ['Monsters are goofy or grumpy, never gruesome'],
    archetypeNames: {
      protector: 'Knight',
      sharpshooter: 'Ranger',
      trickster: 'Rogue',
      brain: 'Wizard',
    },
    monsterStyle:
      'Goofy goblins, grumpy trolls and proud dragons who can be tricked, bargained with or befriended',
    skin: 'fantasy',
    keywords: [
      'dragon',
      'castle',
      'knight',
      'wizard',
      'witch',
      'magic',
      'unicorn',
      'kingdom',
      'elf',
      'elves',
      'fairy',
      'fairies',
      'goblin',
      'princ*',
    ],
  },
  scifi: {
    id: 'scifi',
    name: 'Sci-fi',
    framing: 'Curious aliens and shiny starships',
    safetyRules: ['No abduction terror: aliens are curious, never kidnappers'],
    archetypeNames: {
      protector: 'Star Guard',
      sharpshooter: 'Laser Scout',
      trickster: 'Stowaway',
      brain: 'Astro-Scientist',
    },
    monsterStyle:
      'Curious aliens and malfunctioning robots who want something understandable, like a lost pet or a quiet nap',
    skin: 'scifi',
    keywords: [
      'alien',
      'space',
      'star',
      'planet',
      'galax*',
      'rocket',
      'laser',
      'moon',
      'robot',
      'future',
    ],
  },
  pirates: {
    id: 'pirates',
    name: 'Pirates',
    framing: 'Treasure maps and splash-planks',
    safetyRules: ['No rum or any drinking', 'Walking the plank means a splash, never a drowning'],
    archetypeNames: {
      protector: 'Swashbuckler',
      sharpshooter: 'Lookout',
      trickster: 'Scallywag',
      brain: 'Sea Witch',
    },
    monsterStyle:
      'Blustery rival captains, cheeky parrots and giant crabs who get outwitted, soaked or sent sailing',
    skin: 'pirates',
    keywords: ['pirate', 'ship', 'treasure', 'island', 'captain', 'parrot', 'sail*'],
  },
  'post-apocalyptic': {
    id: 'post-apocalyptic',
    name: 'Post-apocalyptic',
    framing: 'Rebuilding the world with robot friends',
    safetyRules: [
      'No famine, disease or nukes: the story is about rebuilding, not what went wrong',
    ],
    archetypeNames: {
      protector: 'Guardian',
      sharpshooter: 'Scout',
      trickster: 'Scavenger',
      brain: 'Tinkerer',
    },
    monsterStyle:
      'Rusty robots stuck on old orders and overgrown critters who just want their patch of garden back',
    skin: 'post-apocalyptic',
    keywords: ['wasteland', 'ruin', 'rebuild*', 'scrap', 'junk', 'apocalyp*'],
  },
  cyberpunk: {
    id: 'cyberpunk',
    name: 'Cyberpunk',
    framing: 'A neon city full of hacking puzzles',
    safetyRules: [
      'No body horror',
      'No corporate violence: rivals cheat at games, they do not hurt people',
    ],
    archetypeNames: {
      protector: 'Street Guardian',
      sharpshooter: 'Drone Pilot',
      trickster: 'Glitch Runner',
      brain: 'Hacker',
    },
    monsterStyle:
      'Glitchy security bots and show-off rival hackers who get out-puzzled, rebooted or won over',
    skin: 'cyberpunk',
    keywords: ['neon', 'hack*', 'cyber*', 'computer', 'drone', 'virtual'],
  },
  dinosaurs: {
    id: 'dinosaurs',
    name: 'Dinosaurs',
    framing: 'Stomping, roaring dinosaurs in a jungle valley',
    safetyRules: ['Nobody gets eaten: hungry dinosaurs chase snacks, not heroes'],
    archetypeNames: {
      protector: 'Dino Rider',
      sharpshooter: 'Tracker',
      trickster: 'Jungle Sneak',
      brain: 'Fossil Expert',
    },
    monsterStyle:
      'Grumpy, hungry or protective dinosaurs who can be calmed, distracted or led home',
    skin: 'dinosaurs',
    keywords: ['dino*', 'rex', 'fossil', 'prehistor*', 'jungle', 'volcano'],
  },
  superheroes: {
    id: 'superheroes',
    name: 'Superheroes',
    framing: 'Caped heroes saving the city',
    safetyRules: ['No casualties: nobody in the city is ever hurt, only bothered'],
    archetypeNames: {
      protector: 'Powerhouse',
      sharpshooter: 'Speedster',
      trickster: 'Shadow',
      brain: 'Mastermind',
    },
    monsterStyle:
      'Silly supervillains with over-the-top plans who end up caught, redeemed or embarrassed',
    skin: 'superheroes',
    keywords: ['hero', 'superhero', 'superpower', 'cape', 'villain'],
  },
  underwater: {
    id: 'underwater',
    name: 'Underwater',
    framing: 'Bubble helmets and coral cities',
    safetyRules: ['No drowning peril: bubble helmets always work'],
    archetypeNames: {
      protector: 'Reef Guardian',
      sharpshooter: 'Sonar Scout',
      trickster: 'Kelp Sneak',
      brain: 'Tide Mage',
    },
    monsterStyle:
      'Grouchy eels, lost sea serpents and pufferfish bullies who can be soothed, outswum or befriended',
    skin: 'underwater',
    keywords: [
      'ocean',
      'sea',
      'underwater',
      'mermaid',
      'reef',
      'coral',
      'fish',
      'starfish',
      'whale',
      'sunken',
      'submarine',
    ],
  },
  'space-station': {
    id: 'space-station',
    name: 'Space station',
    framing: 'Teamwork and fixing things aboard a busy station',
    safetyRules: ['No airlock peril: doors and hulls keep everyone safe'],
    archetypeNames: {
      protector: 'Security Chief',
      sharpshooter: 'Pilot',
      trickster: 'Vent Crawler',
      brain: 'Engineer',
    },
    monsterStyle:
      'Mischievous maintenance bots and escaped lab critters who cause chaos but mean no harm',
    skin: 'space-station',
    keywords: ['station', 'orbit', 'astronaut', 'spaceship'],
  },
  'haunted-house': {
    id: 'haunted-house',
    name: 'Haunted house',
    framing: 'Friendly or goofy ghosts in a creaky old house',
    safetyRules: ['No possession', 'Ghosts are friendly or goofy, and every scare ends in a laugh'],
    archetypeNames: {
      protector: 'Night Guard',
      sharpshooter: 'Lantern Keeper',
      trickster: 'Shadow Sneak',
      brain: 'Ghost Whisperer',
    },
    monsterStyle:
      'Goofy ghosts, sulky portraits and dancing skeletons who want help with unfinished chores',
    skin: 'haunted-house',
    keywords: ['ghost', 'haunt*', 'spook*', 'mansion', 'halloween', 'pumpkin', 'skeleton'],
  },
  other: {
    id: 'other',
    name: 'Other…',
    framing: "The family's own idea, after the input classifier and safety review",
    safetyRules: [
      'Swap any part of the idea that breaks a hard rule for a gentle one, keeping its fun',
    ],
    archetypeNames: {
      protector: 'Protector',
      sharpshooter: 'Sharpshooter',
      trickster: 'Trickster',
      brain: 'Brain',
    },
    monsterStyle:
      'Silly or misunderstood troublemakers who fit the idea and can be outwitted or befriended',
    skin: 'fantasy',
    keywords: [],
  },
};

// shortcut: keyword tally, until the custom-theme classifier picks the base theme itself.
export function skinFor(themeId: ThemeId, customText = ''): SkinId {
  if (themeId !== 'other') return THEMES[themeId].skin;
  const text = customText.toLowerCase();
  const hits = Object.fromEntries(SKIN_IDS.map((s) => [s, 0])) as Record<SkinId, number>;
  for (const theme of Object.values(THEMES))
    for (const kw of theme.keywords) {
      const word = kw.endsWith('*') ? `\\b${kw.slice(0, -1)}` : `\\b${kw}(e?s)?\\b`;
      if (new RegExp(word).test(text)) hits[theme.skin]++;
    }
  return SKIN_IDS.reduce((best, s) => (hits[s] > hits[best] ? s : best));
}
