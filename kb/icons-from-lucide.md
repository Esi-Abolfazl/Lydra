---
name: icons-from-lucide
description: Every icon comes from Lucide, in sketches and mockups too; a hand-drawn gear read as a light/dark switch twice
metadata:
  type: feedback
---

Every icon comes from `lucide-react` through `src/components/icons.tsx`. This also covers sketches, mockups and previews. No hand-drawn `<path>`, and no text character such as `›` in place of an icon.

**Why:** a circle with loose rays reads as a sun, so the settings icon looked like a light/dark switch. The owner reported it twice: in the app (fixed in `1bd3b09`, 2026-12-19) and in a redesign sketch (2026-12-24). The first fix left no rule behind.

**How to apply:** add a new icon in `icons.tsx` from the package. One icon has one meaning: check the list there before you reuse one. Look at it at 16 px next to its label before you show it.
