# Year Game

Scan a Hitster card (US deck `aaaa0023`) to hear a song from that card's year. Players guess the year. Runs in the phone's browser.

## Put it online (GitHub Pages, one time)

Do this on a computer. Uploading folders is hard from a phone.

1. On github.com, click **New repository**, name it `year-game`, make it **Public**, and click **Create**.
2. On the new repo page, click **uploading an existing file**. Select **all the files inside** the `year-game` folder and drag them in. There are no sub-folders. Then click **Commit changes**. If you uploaded an older version that had `data` and `vendor` folders, upload these files over it; the old folders can stay.
3. Go to **Settings → Pages**. Under *Build and deployment*, set Source to **Deploy from a branch**, Branch to **main**, folder **/ (root)**, then click **Save**.
4. After about a minute the game is live at `https://YOUR-USERNAME.github.io/year-game/`.
5. On the iPhone, open that address in Safari, tap **Share → Add to Home Screen**, and allow camera access the first time.

## Turn on full Apple Music songs

Until this is done, the game plays **30-second previews** from Apple's public catalog. Everything else works the same.

1. On a computer, open `https://YOUR-USERNAME.github.io/year-game/token.html`.
2. Enter your **Team ID** and **Key ID**, choose the **.p8** file, and leave the web address as `https://YOUR-USERNAME.github.io`. Click **Make token**. The key stays on your computer.
3. Copy the token. In the game, go to **Settings → Apple Music**, paste it, and tap **Save token**, then **Sign in to Apple Music**.
4. Tokens last up to 180 days. Settings shows how many days are left, so make a new token before it runs out.

## How songs are picked

- **Song mix sliders** (Settings) set how often each source is used: original card songs, Billboard Year-End Hot 100 (1959–2025), friends' playlists and genre packs. The pick is a plain weighted random draw, with no AI involved.
- If no other song is found within about 12 seconds, the card's **original song** plays, even when its slider is at 0%. Only a missing card or one with no song name can come up empty.
- **Playlists** are checked once when you add them: the original release year is looked up, explicit songs are swapped for the clean edit (or skipped if there isn't one), and everything needed to play them is saved, so they start instantly in the game.
- **Explicit songs never play.** A song is skipped if Apple marks it explicit, if its title is censored (`F**k`), or if *any* version of it is marked explicit and Apple has no version marked clean. When a clean edit exists, the clean edit plays. The **Problem with this song? → Block it** button permanently removes anything that slips through.
- **Years:** for Billboard songs, the app uses the earliest release year Apple has, kept within 3 years before the chart year. For example, "Careless Whisper" charted in 1985 but counts as 1984. Playlist songs use the earliest release year Apple has. You can correct any song's year on the reveal screen.
- **No repeats:** each game never repeats a song. Settings → No repeats lets you also remember songs across game nights, and has a reset button.
- **Clip:** a random length between the two numbers in Settings (default 10–20 seconds). The start point can be the beginning, just past the intro, or random. **Replay** and **+10 sec** are on the play screen.

## Apple Music library (built in)

After you sign in to Apple Music, the game loads Apple Music's own editorial playlists one time, which takes a few minutes. It looks for **year hits** playlists for every year from 1950 on (like "Pop Hits 1986"), which feed the **Apple Music year hits** slider, and decade **Essentials** playlists for about 20 genres (like "'80s Country Essentials"), which become **genre packs** you can switch on. Only playlists made by Apple Music are used. You can refresh the library any time under Settings → Apple Music library.

## If songs won't play

Open Settings → **Diagnostics** and tap **Test a song lookup**. It shows whether the card list loaded, which music source is active, and why the last song was skipped.

## Cards

- `cards.json` holds every card number with its year and, where known, the original artist and title.
- Cards **23** and **285** are missing. Scanning one, or any unknown code, shows **"Card missing — add card"** and lets you type the year.
- 29 cards don't have their original song name yet. Their years still work. Add the names to `cards.json` (`"artist"` and `"title"`) when you have them.

## Backup

Settings → Backup exports your playlists, packs, settings, blocked songs and history to a file, and imports that file on another phone.
