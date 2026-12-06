# Landing art (Landing v2)

Painted hero layers and step spots for `/` (docs/design/DESIGN.md, "`/` Landing (v2)").
Generated in Figma (Figma AI) during the 2026-12-07 design pass and approved by Kim;
characters and creatures were chroma-keyed to transparency, and the pirate ship and the
phones spot have soft edges baked into their alpha. WebP, one file per layer.

- `<skin>/plate.webp`: background, 1536×864, cover-fit.
- `<skin>/creature.webp`, `<skin>/characters.webp`: transparent layers over the plate.
- `plate-blur.webp`: the fantasy plate blurred, 384×216, for skins without art.
- `steps/{tv,phones,engine}.webp`: the three "How a session works" spots, 560 wide.

Known: a faint magenta fringe on the fantasy staff and the pirate lantern (from keying), and
the sci-fi crew is less painterly than the other layers. Replace a file in place to fix it.
