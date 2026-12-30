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
- **Fills gaps** with times from the community databases AniSkip and Anime Skip.
- **Detects missing times** by comparing the sound of several episodes.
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

## AniSkip and Anime Skip

If Crunchyroll and the shared times lack the opening or the ending, the extension
asks two community databases and combines their answers:

- [AniSkip](https://github.com/aniskip) works right away.
- [Anime Skip](https://anime-skip.com) needs a free client ID. Create one in your
  account there and enter it in the extension menu.

**Choosing and comparing.** "All episodes of this anime" shows the times of
Crunchyroll, AniSkip and Anime Skip below each other. Click one to use it for that
episode, or pick a database for the whole anime at the top. A chosen database comes
before Crunchyroll's times; your own and shared times still come first.

**Automatic.** Crunchyroll's times are used and gaps are filled. If both databases
know a section, the one with more episodes of that anime wins. AniSkip has ratings:
its server returns the best rated entry first, but does not say how many votes it
has. Anime Skip has no ratings.

The right season and episode are found through the broadcast date and the schedule
on [AniList](https://anilist.co). Times are only used if they fit the video: they
are compared with Crunchyroll's own times where possible, and shifted if that
release was cut differently.
The databases often count the scene before the opening as part of it, so choosing one
may skip that scene as well.
**More sections.** The databases also know studio logos, title cards, transitions
around ad breaks, filler scenes, and openings or endings with story underneath.
Each can be switched on in the menu; only studio logos are on by default. Apart
from the mixed openings and endings they come from Anime Skip and need the client
ID. Sections marked "Must Watch", "Canon" or "Unknown" are never skipped.

Neither project states a licence for its data, so nothing is copied into this
repository. Please contribute times there, too.

If AniSkip does not answer, check whether a DNS blocker such as Pi-hole blocks
`api.aniskip.com`.

## Detecting missing times by sound

If nobody knows the opening or ending of an episode, "All episodes of this anime"
shows a button **Detect missing times**. A Crunchyroll tab then plays the start and
the end of those episodes at 8x speed, silently, and looks for the same song at
different positions in several episodes. Expect about two minutes per episode.

- Needs at least two episodes that use the same song. Films, one-off songs and
  recaps are not recognised.
- Times found are usually within one or two seconds. If a neighbouring episode's
  times are known, its exact edges are used.
- They only fill gaps: every other source comes first. "Detected by sound" shows up
  as the source, and you can overwrite or switch off each one.
- A song with story underneath sounds the same as one without. Check episodes where
  Crunchyroll offers no skip button on purpose.
- Only loudness per frequency band is compared, in memory. No sound is stored or
  sent, and the picture is not used. Your watch progress does not change.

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
GitHub sees which anime's file is requested. When times are missing, when you compare or choose a
database, or when Anime Skip looks for more sections, the extension also asks AniList, AniSkip and Anime Skip about that anime. You can turn both off.

## Development

There is no build step. Run the tests with `node --test tests/test.mjs`. If
Crunchyroll changes its page, the selectors at the top of `content.js` are the
first place to look.

Unofficial project, not affiliated with Crunchyroll. It does not bypass copy
protection, subscriptions or regional limits.
