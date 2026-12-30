# Final Cut for Crunchyroll

A browser extension that plays anime episodes back to back like one long film.
It cuts out recaps, openings, endings and previews and switches to the next
episode without a visible break.

## What it does

- **Seamless cuts:** the next entry point is loaded in a second, hidden player
  and swapped in within one frame. No black screen, no loading spinner. If
  preloading is not possible, it falls back to a short fade.
- **Plays the first episode in full**, up to its ending. From the second episode
  on, everything repetitive is skipped.
- **Keeps the story:** longer scenes after the ending are still shown.
- **Detects times automatically** from Crunchyroll's own data. It also recognises
  a fixed prologue that plays before the opening in many episodes of a series.
- **Times can be edited** for one episode or for a whole anime in advance.
- **Shared times:** corrections made by others are loaded automatically.
- **Highest quality:** pins the best available resolution instead of "auto".
- **Sharpening filter** from 0 to 300 %, with a before/after preview.

## Installation

1. Download this repository (Code → Download ZIP) and extract it
2. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`) and
   enable developer mode
3. Click "Load unpacked" and select the extracted folder
4. Reload open Crunchyroll tabs

You need a Crunchyroll account that can play the episodes. Turn off other
auto-skip extensions, they get in each other's way.

## Set all episodes in advance

Open the series page on Crunchyroll, wait a few seconds, then click the extension
icon and choose "All episodes of this anime". For more seasons, select them on
the series page first.

![Table with all episodes of a series](docs/episodes.png)

Enter times as `0:46-1:27`. Leave a field empty for automatic, or enter `off` to
never skip that part. The first row fills all ticked episodes at once.

## Shared times

The times live in [`data/series`](data/series), one file per anime. The extension
loads the file for the anime you are watching. Times you set yourself always win,
and shared times can be turned off in the menu.

To contribute, click "Share my times" in the episode table. This opens a prefilled
GitHub issue, so you need a GitHub account. Nothing is sent before you submit it.
Submissions are checked automatically and added once they are accepted.

## Sharpness preview

![Before and after comparison](docs/preview.png)

Open it from the extension menu ("Compare before and after"), or open
`preview/index.html` directly. Drag the line, change the strength, and add your
own screenshots. They stay on your computer.

The filter emphasises edges. It is not AI upscaling and does not add new detail.

## Keys in the video

| Key | Action |
| --- | --- |
| Alt+Shift+E | Edit the times of this episode |
| Alt+Shift+O | The opening starts here: skip it |
| Alt+Shift+N | Cut to the next episode here |
| Alt+Shift+S | Sharpness: off, 50, 100, 200 % |
| Alt+Shift+↑ / ↓ | Sharpness in steps of 10 % |

## Good to know

- Preloading briefly opens a second stream. If your plan does not allow that, the
  extension switches with a short fade instead.
- After a cut, the title and episode list below the player stay on the episode you
  started with. Reloading the page returns to that episode.
- Tested in Chrome on Linux. Firefox is untested.
- The interface is available in English and German.

## Privacy

No tracking and no own server. Settings and times are stored in your browser. The
extension requests skip times from Crunchyroll and shared times from GitHub, so
GitHub sees which anime's file is requested.

## Development

There is no build step. Run the tests with `node --test tests/test.mjs`. If
Crunchyroll changes its page, the selectors at the top of `content.js` are the
first place to look.

Unofficial project, not affiliated with Crunchyroll. It does not bypass copy
protection, subscriptions or regional limits.
