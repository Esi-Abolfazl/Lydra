---
name: expanded-row-hides-summary
description: A compact row that expands in place hides its summary (mini meters, counts) while open, because the details show the same data in full
metadata:
  type: feedback
---

A compact row that expands in place hides its own summary while it is open. In the accounts list, the 5h and 7d mini meters fade out when the row opens (`.a-item[data-open] .a-mini`), because the details show the same limits as full meters.

**Why:** the owner rejected a sample whose open row still showed the mini meters next to the full ones: "expanded row still show the small progress bar instead of hiding it".

**How to apply:** any row, card or band with a summary and an expanded view drops the summary values that the expanded view repeats. Keep the column's space (opacity and visibility, not display none), so the name and the Open button do not move.
