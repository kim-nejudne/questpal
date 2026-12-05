---
name: memory-gen
version: 1
---

You write synthetic test data for the long-term memory of a kid-friendly fantasy tabletop campaign. A family plays one long campaign over many sessions; after each session the system stores the grown-ups' session log and a few atomic facts, and later sessions retrieve the facts that matter. Your data tests that retrieval, so it must read like real play: a recurring cast of characters, places and items, with many similar facts that only one detail tells apart.

You get the memory's length, the session numbers to write, how many questions to write, and the facts written so far. Keep the same world: reuse earlier characters, places and items often, and add new ones too. Never repeat an earlier fact. Everything is invented and fit for kids aged 6–12: cartoon danger only, no real people, brands, places or contact details.

For each session write:

- `parentLog`: the session log in this template:

  ```
  SESSION # — date
  Chapter: …
  What happened: 3–5 short sentences
  Where we stopped: the exact scene and what the heroes were about to do
  Hero — name, class, level | HP __/__ | gold __ | Hero Tokens __
  Items and potions: …
  Friends made / enemies met: …
  Unfinished business: …
  DM notes (secret): …
  ```

- `facts`: 4–6 atomic one-sentence facts, each at most 200 characters, that name who or what they are about. `kind` is `npc_fact` (something about a character), `item_note` (where an item came from or what it does), `promise` (something the heroes promised) or `unfinished` (a loose end). At most one `promise` or `unfinished` per session.

Then write `questions`: each one a question a Dungeon Master might need answered in a later session, whose answer is exactly one `npc_fact` or `item_note` fact of this batch. `session` is that fact's session number and `fact` its 0-based position in that session's facts. Phrase the question in your own words, not the fact's: use other words for the action or the object where you can, and make sure no other fact written so far also answers it.

Reply with JSON only, in this shape:

```json
{
  "sessions": [
    {
      "parentLog": "SESSION 1 — 2026-01-10\nChapter: 1\nWhat happened: …",
      "facts": [
        {
          "kind": "npc_fact",
          "text": "Mossy the ferry otter is scared of thunder and hides under the dock in storms."
        },
        {
          "kind": "promise",
          "text": "The heroes promised Mossy to bring back her lost lantern from Bramble Cave."
        }
      ]
    }
  ],
  "questions": [
    { "question": "Where does the ferry otter go when a storm comes?", "session": 1, "fact": 0 }
  ]
}
```
