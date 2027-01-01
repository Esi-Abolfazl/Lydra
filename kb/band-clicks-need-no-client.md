---
name: band-clicks-need-no-client
description: Three causes of text over the desktop band - a Client that misses its deadline, an Svg's alt while its picture loads, and a Button's label put into an empty alt
metadata:
  type: project
---

The desktop band draws its click areas as plain `Button`s that wrap an invisible `Svg`. It uses no `Client` there, and it never retries a surface whose Client failed.

**Why:** a `Client` runs in its own frame with a deadline. On a busy Mac the frame misses it, and the Claude app prints the reason over the cards until the next redraw. The owner saw this twice: as text that stayed (fixed in 0.2.2 by dropping the layer), then as a flash every 30 seconds, because that fix tried again (2026-12-29, fixed in 0.16.4).

**How to apply:** add no `Client` to the desktop band. Lay the Buttons over the cards on `desktop` only: VS Code and the mobile apps draw a Button's label in place of its picture, which puts text over the cards again. The details pane and the terminal band still have one, and it can flash once per window. In the engine a `Box` width is a number or a whole percent: `33.3%` is refused and the whole band disappears.

**The second cause, found the same day:** the owner still saw the flash with 0.16.4. The Claude app draws an `Svg` as a new `<img>` on each drawing, sometimes sets its `src` later, and the browser shows the `alt` as text until then. So the desktop band's `Svg`s have an empty `alt` (0.16.5), and the Buttons' labels carry the words for a screen reader. Elsewhere the `alt` stays. The app's code can be read in `/Applications/Claude.app/Contents/Resources/ion-dist.asar`.

**The third cause (2027-01-01, Claude app 20.12914.0):** the labels lay over the cards with 0.16.5. When every picture in a `Button` has an empty `alt`, the Claude app writes the Button's label into the first one, and shows it while the picture is not in. So the click areas' `Svg`s have a braille blank (U+2800) as `alt` (0.16.6): the app does not count it as empty, and it draws nothing. Do not swap the `Svg` for a `Box`: the areas then shrink to one text line (20 px, not 39) and the lower row's area lies between the rows. The owner's recording showed it; a test page with copied CSS did not.

**Lesson:** the log showed the Client failures, so I called them the cause before I asked what the text said. A log that explains the complaint is not proof that nothing else causes it.
