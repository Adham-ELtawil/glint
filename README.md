<div align="center">

<img src="src-tauri/icons/source/glint.svg" width="96" height="96" alt="Glint logo" />

# Glint

**A fast, simple video player for Windows that looks and feels like the YouTube player.**

[![Latest release](https://img.shields.io/github/v/release/Adham-ELtawil/glint?label=release&color=ff4d6d)](https://github.com/Adham-ELtawil/glint/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Adham-ELtawil/glint/total?color=ff7f50)](https://github.com/Adham-ELtawil/glint/releases)
[![CI](https://github.com/Adham-ELtawil/glint/actions/workflows/ci.yml/badge.svg)](https://github.com/Adham-ELtawil/glint/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![Platform: Windows 10 | 11](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078d4)

<img src="docs/glint-promo.gif" width="720" alt="Glint playing a waterfall clip with subtitles and chapters: play and pause with K, change the volume with the arrow keys, and hold Space for 2x" />

[![Download for Windows](https://img.shields.io/badge/Download%20for%20Windows-ff4d6d?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Adham-ELtawil/glint/releases/latest)

<a href="https://apps.microsoft.com/detail/9NM597MGMVJD"><img src="docs/ms-store-badge-dark.svg" width="200" height="55" alt="Download from the Microsoft Store" /></a>

Free and open source · Windows 10 and 11 · about 5.6 MB

<a href="https://alternativeto.net/software/glint-video-player/about/?utm_source=badge&utm_medium=referral"><img src="docs/alternativeto-badge.svg" width="183" height="59" alt="Glint Video Player | AlternativeTo" /></a>

</div>

Open a video and the same control bar, shortcuts, and animations you already know from YouTube are there. Glint opens to your **Continue watching** list and your video folders, so the thing you were watching is one click away. No setup, no ads, no account, and no telemetry.

![Glint's home screen, with Continue watching and the Videos folder](docs/home.png)

## Contents

- [Features](#features)
- [Download and install](#download-and-install)
- [Using Glint](#using-glint)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Supported formats](#supported-formats)
- [FAQ and troubleshooting](#faq-and-troubleshooting)
- [Roadmap](#roadmap)
- [Development](#development)
- [Contributing](#contributing)
- [Privacy and code signing policy](#privacy-and-code-signing-policy)
- [License](#license)

## Features

- **Home screen.** Glint opens to **Continue watching**, with a thumbnail and progress bar for everything you were in the middle of, and a shelf for each of your video folders, starting with Windows' **Videos** folder. Hover a card to preview MP4 and WebM videos right on Home.
- **YouTube-style player.** Red progress bar with buffering, hover time, seek-bar thumbnail previews, and chapter segments. Play/pause, volume with a hover slider, time, chapter title, captions, settings, theater, and fullscreen. The controls fade while you watch.
- **YouTube keyboard shortcuts.** K, J, L, the arrow keys, 0–9, `<` and `>`, and the rest. See [Keyboard shortcuts](#keyboard-shortcuts).
- **Remembers where you stopped.** Position, volume, mute, speed (from 0.25× to 4×), equalizer, and audio track are saved for each file.
- **Subtitles.** A matching `.srt` or `.vtt` next to the video loads on its own, and text subtitles embedded inside MKV files (`SRT`, `ASS/SSA`, `WebVTT`) appear under **Settings → Subtitles**. You can also load one from **File → Open subtitle…**.
- **Chapters.** Reads chapters embedded in MKV files automatically, or add a `.chapters.json` / `.chapters.vtt` file next to the video and the progress bar splits into chapters.
- **Audio tracks & 10-band equalizer.** Switch between audio tracks in **Settings → Audio track** (with an option to remember your preferred language), and tune the sound with **Settings → Equalizer** (presets or custom 10-band ±15 dB).
- **Folder playlist.** The other videos in the same folder become a playlist. **Next** (Shift+N) plays the next one.
- **One window.** Opening another file from Explorer sends it to the Glint window that is already open.
- **Tags.** Tag your videos (Trip, Family, Snowboarding…) from the right-click menu, with suggestions from the file name, then filter Home by a tag or find videos by tag in search.
- **Private.** History, tags, thumbnails, and settings stay on your PC. **View → Clear watch history** removes the history.
- **Automatic updates.** From 0.1.6 on, Glint checks for a new version when it starts and offers to install it in one click. **Help → Check for updates…** checks right away.
- **Animations always on.** The play/pause animations still run when Windows **Animation effects** is turned off.

![Glint playing a video, with chapters, captions, and the control bar](docs/screenshot.png)

## Download and install

Install Glint from the [Microsoft Store](https://apps.microsoft.com/detail/9NM597MGMVJD), or download the installer from GitHub:

1. Go to the [latest release](https://github.com/Adham-ELtawil/glint/releases/latest) and download `Glint_<version>_x64-setup.exe` (about 5.6 MB). Glint runs on 64-bit Windows 10 and 11.
2. Run it. Glint installs for your user account only, so it doesn't ask for administrator rights.
3. Open Glint from the Start menu, or right-click a video and choose **Open with → Glint**.

> [!IMPORTANT]
> **"Windows protected your PC."** Glint's installer isn't code-signed yet, so the first time you run it Microsoft Defender SmartScreen shows this blue warning. That's expected for new, unsigned apps, not a sign that something is wrong. Click **More info**, then **Run anyway**.
>
> We are applying for free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org). Until a signed release is out, this warning can still appear. See the [code signing policy](CODE_SIGNING.md).
>
> To check the download first, compare it with the SHA-256 in the release notes (from 0.1.5 on there is also a `.sha256` file). In PowerShell: `Get-FileHash .\Glint_<version>_x64-setup.exe`. All of Glint's source code is in this repository, and releases are built from it by the [Release workflow](.github/workflows/release.yml).

**WebView2.** Glint draws its window with Microsoft Edge WebView2. It is already installed on Windows 11 and on most Windows 10 PCs. If it is missing, the installer downloads and installs it for you, which needs an internet connection.

**Updating.** From 0.1.6 on, Glint tells you when a new version is out: click **Update** and it downloads, installs, and restarts on its own. Updates are signed, and Glint refuses any download that wasn't signed with Glint's release key. To update from 0.1.5 or older, close Glint and run the new installer once. Your saved positions and settings are kept either way.

**Uninstalling.** Open **Settings → Apps → Installed apps**, find **Glint**, and choose **Uninstall**.

## Using Glint

**Open a video** in any of these ways:

- **File → Open…** or Ctrl+O
- Drag a video file onto the window
- Right-click a video in Explorer and choose **Open with → Glint**. The installer adds Glint to the **Open with** list for MP4, M4V, WebM, MKV, MOV, AVI, WMV, FLV, TS, MPEG, and the other formats below, without making it the default for any new format. To make it the default, choose **Open with → Choose another app**, select Glint, and tick **Always**.
- From a terminal: `glint "C:\Videos\movie.mp4"`

**Home screen.** Glint opens to its home screen unless you opened it with a file. Get back to it from the **Home** button at the top left, the Glint logo, **View → Home**, right-click → **Home** on the video, Backspace, or your mouse's back button. Playback pauses while you are there.

- **Continue watching** lists the videos you played most recently, newest first, with how far you got. Click a card to resume, or right-click it for **Play from the beginning**. Hover a card and click **×**, or select it and press Delete, to remove it (there is an **Undo**). A video that was moved or deleted shows as unavailable.
- **Folders.** Home shows first-level subfolders as separate shelves by default, with deeper videos on their first-level shelf and newest videos first. Turn off **View → Treat subfolders as separate playlists** to show one shelf per library folder ("From Videos"). Glint scans nested subfolders up to 32 levels deep, keeps up to 2,000 of the newest videos found per library folder, and spends at most about 6 seconds scanning a large tree. Hidden and system entries, symlinks, and junctions are skipped. Add more folders with **Add a folder** at the bottom of the home screen or **File → Add folder to Home…**, and remove one from the **⋮** menu on its shelf. Removing a folder from Home doesn't delete anything.
- **Thumbnails** are made from a frame about 10% into each video the first time it appears, then cached. Formats WebView2 can't decode (such as AVI or WMV) get their thumbnail from Glint's FFmpeg; a file that can't be read at all gets a plain tile with the file type.
- **Search.** The box at the top of Home finds videos by name or tag in Continue watching and your folders. Type one or more words; videos matching more of them come first. Ctrl+F or `/` jumps to it, and Esc clears it.
- **Tags.** Right-click a card (or the video while it plays) and choose **Add tags…** / **Edit tags…**. Type tags separated by commas and press Enter, or click a suggestion: Glint suggests words from the file name, leaving out the extension, numbers, years, and release junk such as `1080p`, `x264` or `WEBRip`, and also offers tags you already use. Click **×** on a tag to remove it, Backspace in the empty box removes the last one, Save (or Enter on an empty box) keeps your changes, and Esc cancels. A video's first few tags show on its card. Once anything is tagged, a row of chips under the search box filters Home by tag: click a tag to show only those videos, click it again or **All** to show everything. Filtering and search work together. Tags are kept when you clear watch history or remove a video from Continue watching; they are tied to the file's path, so a moved or renamed file starts untagged.
- Use the arrow keys to move between cards, Enter to play, and the Menu key or Shift+F10 for the card's menu.

**Playlist.** Glint lists the other videos in the same folder in natural order (`2.mp4` before `10.mp4`). At the end of a video, the end screen offers **Replay**, and **Up next** when there is another video in the folder.

**Resume.** Glint reopens a file where you left it. It starts from the beginning if you stopped in the first 5 seconds or the last 10. A file you have never opened uses your last volume and speed. Glint remembers the 200 most recent files.

**Subtitles.** For `movie.mp4`, Glint picks up `movie.srt`, `movie.vtt`, and language variants like `movie.en.srt`. For MKV files, embedded text subtitles (`SRT`, `ASS/SSA`, `WebVTT`) also appear under **Settings → Subtitles**. Press C or click **CC** to turn them on or off, and G / H to adjust subtitle delay.

**Chapters.** Embedded chapters inside MKV files load automatically, or you can put one of these next to the video:

- `movie.chapters.json`:

  ```json
  [
    { "start": 0, "title": "Intro" },
    { "start": "1:30", "title": "Main part" }
  ]
  ```

- `movie.chapters.vtt`: a WebVTT file where each cue's text is the chapter title.

**Speed.** **Settings → Playback speed**, or `<` and `>`, from 0.25× to 4× (holding Space or the left mouse button temporarily boosts to 2×).

**Theater mode** (T) maximizes the window and lets the video use all of it. The menu bar floats over the top of the video and fades with the controls; move the mouse to bring it back. **Fullscreen** is F, or double-click the video.

The **right-click menu** on the video has Open, Open subtitle, Play/Pause, and Fullscreen.

## Keyboard shortcuts

| Key                      | Action                            |
| ------------------------ | --------------------------------- |
| Space or K               | Play / pause                      |
| Hold Space               | Play at 2x while held             |
| Hold left mouse on video | Play at 2x while held             |
| J / L                    | Back / forward 10 seconds         |
| ← / →                    | Back / forward 5 seconds          |
| ↑ / ↓                    | Volume up / down 5%               |
| M                        | Mute / unmute                     |
| 0–9                      | Jump to 0%–90% of the video       |
| Home / End               | Jump to the start / end           |
| `<` / `>` (Shift+,/.)    | Slower / faster                   |
| C                        | Captions on / off                 |
| G / H                    | Subtitles 0.1 s earlier / later   |
| F or double-click        | Fullscreen                        |
| T                        | Theater mode                      |
| Shift+N                  | Next video in the folder          |
| Esc                      | Close a menu, or leave fullscreen |
| Backspace                | Go to the home screen             |
| Ctrl+F or `/`            | Search Home                       |
| Ctrl+O                   | Open a video                      |
| Ctrl+Q                   | Quit                              |

## Supported formats

MP4 and WebM play directly in the Windows WebView2 runtime. Everything else goes through a small build of [FFmpeg](https://ffmpeg.org) that comes with Glint: it converts only what WebView2 can't play (often just the audio), on the fly, while you watch. Nothing is written to disk, and a short **Converting…** note appears at the top left when it's in use. Seeking works anywhere in the file.

| Format                                      | How it plays                                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------- |
| **MP4 / M4V** (H.264, AAC or MP3)           | ✅ Directly                                                                      |
| **WebM** (VP8, VP9, AV1; Opus or Vorbis)    | ✅ Directly                                                                      |
| **MKV** (H.264, HEVC, VP9, AV1)             | ✅ Repackaged without re-encoding the video                                      |
| **MOV, iPhone videos**                      | ✅ Directly, or repackaged when WebView2 can't open them                         |
| **AC-3 / E-AC-3 (Dolby), DTS, TrueHD, PCM** | ✅ Audio converted to AAC, 5.1 kept as 5.1                                       |
| **AVI, WMV, FLV, MPEG, VOB, TS, M2TS**      | ✅ Video converted to H.264 with Windows' own encoder (Xvid/DivX, VC-1, MPEG-2)  |
| **HEVC (H.265)**                            | ✅ Directly with Microsoft's HEVC Video Extensions, otherwise converted to H.264 |
| **Subtitles inside MKV**                    | ✅ Text tracks (`SRT`, `ASS/SSA`, `WebVTT`); sidecar `.srt` and `.vtt` also work |
| **Chapters inside MKV**                     | ✅ Embedded MKV chapters and sidecar `.chapters.json` / `.chapters.vtt` files    |
| **Audio track switching**                   | ✅ Switch tracks in **Settings → Audio track** and set a preferred language      |

Converting video uses more CPU than playing directly; repackaging and audio conversion are light. If a file still can't be played, Glint says so instead of showing a black screen.

FFmpeg is licensed under the [LGPL 2.1](src-tauri/licenses/FFmpeg-LGPL-2.1.txt); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## FAQ and troubleshooting

**Windows says "Windows protected your PC".**
The installer isn't code-signed yet. Click **More info → Run anyway**. See [Download and install](#download-and-install) and the [code signing policy](CODE_SIGNING.md).

**"Another program is currently using this file" when I run the installer.**
Windows is still scanning or saving the download. Wait a few seconds and run it again. If you are updating, close Glint first.

**A video shows "This file can't be played".**
The file may be damaged, or it uses a codec Glint's FFmpeg doesn't include. See [Supported formats](#supported-formats). You can convert it to MP4 (H.264 + AAC) with a tool like [HandBrake](https://handbrake.fr).

**The play/pause animation doesn't show.**
Update to 0.1.2 or newer. Older versions turned off animations when Windows **Animation effects** was off, and 0.1.0 could leave the play/pause icon stuck on screen.

**My subtitles don't show up.**
The subtitle file must have the same name as the video (`movie.mp4` → `movie.srt` or `movie.en.srt`) and be in the same folder. Otherwise load it from **File → Open subtitle…**. Only `.srt` and `.vtt` are supported.

**Where are my settings and history stored?**
Only on your PC. Saved positions, settings, tags, and watch history are in Glint's WebView2 storage. The list of home-screen folders is in `library.json` in Glint's app data folder (`%APPDATA%\app.glint.player`), and thumbnails are cached in `%LOCALAPPDATA%\app.glint.player\thumbnails` (the newest 2,000 are kept). Glint has no accounts and no telemetry, and it doesn't upload your videos, history, or settings anywhere.

**How do I clear my watch history?**
**View → Clear watch history…**, or **Clear history** next to Continue watching. This removes the history and saved positions but keeps your volume and speed settings, your tags, the folder list, and your video files. To remove one video, use the **×** on its card.

**A folder I added says "Folder not found".**
The folder was moved or renamed, or it is on a drive that isn't connected. Its shelf comes back when the folder does. Use the **⋮** menu to remove it from Home.

## Roadmap

- **More subtitle support:** picture-based subtitles from Blu-ray/DVD (`PGS`, `VobSub`) and embedded text subtitles inside MP4 files.
- **Better playlists:** a visible queue, previous, and shuffle.
- **A signed installer**, so SmartScreen stops warning. We are applying to the [SignPath Foundation](https://signpath.org) for this.

Not planned for now: audio-only files, picture-in-picture, a playlist editor, and remembering the window size.

---

## Development

Glint is built with [Tauri 2](https://tauri.app) (Rust), vanilla TypeScript, and [Vite](https://vite.dev). There is no UI framework.

### Prerequisites

You only need these to work on the code. People who just use Glint don't.

- [Node.js](https://nodejs.org) 22 or newer (CI uses 22)
- [Rust](https://rustup.rs) stable. `rust-toolchain.toml` pins the channel plus `rustfmt` and `clippy`, and `rustup` installs them on first build.
- **Windows:** WebView2 (already on Windows 10/11) and the [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with "Desktop development with C++". See [Tauri's Windows prerequisites](https://v2.tauri.app/start/prerequisites/#windows).
- **Linux** (development and CI only, Glint is not released for Linux): GTK 3 and WebKitGTK 4.1.

  ```bash
  sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
    librsvg2-dev patchelf build-essential libssl-dev libxdo-dev
  ```

### Run it

```bash
git clone https://github.com/Adham-ELtawil/glint.git
cd glint
bash scripts/fetch-ffmpeg.sh   # the bundled FFmpeg (add --stub-host on Linux/macOS)
npm install
npm run tauri dev
```

`scripts/fetch-ffmpeg.sh` downloads Glint's FFmpeg build from the [`ffmpeg-9.0.2-glint2`](https://github.com/Adham-ELtawil/glint/releases/tag/ffmpeg-9.0.2-glint2) release, checks its SHA-256, and puts it in `src-tauri/binaries/` (not committed). That release also has the FFmpeg source and the build script.

`npm run tauri dev` starts Vite on `http://127.0.0.1:43123` and opens the Glint window with hot reload.

For layout work you can run only the UI in a browser:

```bash
npm run dev
```

Then open <http://127.0.0.1:43123/?sample=1> to play the bundled sample from `public/sample/` with captions and chapters. In the browser, files open through the file picker or drag-and-drop. Native dialogs, Explorer integration, and automatic subtitle lookup need the desktop app.

### Scripts

| Command                | What it does                                     |
| ---------------------- | ------------------------------------------------ |
| `npm run tauri dev`    | Run the desktop app in development               |
| `npm run dev`          | Run only the UI in a browser                     |
| `npm run build`        | Type-check (`tsc`) and build the UI into `dist/` |
| `npm test`             | TypeScript unit tests (Vitest)                   |
| `npm run test:rust`    | Rust unit tests (`cargo test`)                   |
| `npm run lint`         | ESLint                                           |
| `npm run format:check` | Check formatting with Prettier                   |
| `npm run format`       | Fix formatting with Prettier                     |
| `npm run tauri build`  | Build the release app and installers             |

Rust formatting and lints run from `src-tauri/`: `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings`.

### Build the Windows installer

**On Windows:**

```bash
npm install
npm run tauri build
```

`src-tauri/tauri.windows.conf.json` builds both installers:

- `src-tauri/target/release/bundle/nsis/Glint_<version>_x64-setup.exe` (the one we publish)
- `src-tauri/target/release/bundle/msi/Glint_<version>_x64_en-US.msi`

**From Linux (cross-compile, NSIS only):** this is how the published installers are built today. MSI can't be built on Linux.

```bash
sudo apt-get install -y nsis lld llvm clang
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin

npm run tauri build -- --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis
```

**Updater signature.** Builds also sign the installer for the in-app updater (`Glint_<version>_x64-setup.exe.sig`), so they need the signing key in `TAURI_SIGNING_PRIVATE_KEY` (the key itself or a path to it) and its password in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Without the key, add `--config '{"bundle":{"createUpdaterArtifacts":false}}'` to skip the `.sig`, as CI does for pull requests.

The installer is written to `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/Glint_<version>_x64-setup.exe`. See Tauri's [Windows cross-compilation guide](https://v2.tauri.app/distribute/windows-installer/#build-windows-apps-on-linux-and-macos) for details.

**Linux binary** (for testing, no installer): `npm run tauri build -- --no-bundle` writes `src-tauri/target/release/glint`.

### Project structure

```
src/
  main.ts, app.ts       Startup and wiring between the view, controller, and platform
  model/                Shared media types
  player/               Playback logic, no DOM
    backend.ts            PlaybackBackend interface (the engine seam)
    html5-backend.ts      Current engine: a <video> element in WebView2 + MseFeeder
    mse-feeder.ts         Feeds fragmented MP4 from FFmpeg into Media Source Extensions
    create-backend.ts     The one place an engine is chosen
    controller.ts         PlayerController: play, seek, volume, captions, chapters
    equalizer.ts          10-band Web Audio equalizer and presets
    seek-preview.ts       Seek-bar thumbnail preview capture and cache
    shortcuts.ts          YouTube key map
    resume-store.ts       Saved position, volume, and speed
    subtitles.ts          SRT → WebVTT
    chapters.ts, playlist.ts, rates.ts, time.ts, errors.ts, …
  home/                 Home screen data, no DOM
    history-store.ts      Watch history (Continue watching)
    tags.ts               Tags per file, and tag suggestions from file names
    search.ts             Home search and the tag filter
    library.ts            Folder and scan types, the LibraryApi bridge
    thumbnails.ts         Lazy thumbnail grabbing and caching
    model.ts, layout.ts, format.ts
  platform/
    tauri.ts              Desktop: Tauri commands, window, file drop
    browser.ts            Browser fallback: file picker and drag-and-drop
  ui/
    view.ts               PlayerView: the DOM for the YouTube-style controls
    home.ts               HomeView: the home screen's shelves, cards, and menus
    tag-dialog.ts         The Edit tags dialog
    icons.ts              SVG icons
  styles.css
src-tauri/
  src/lib.rs            App setup and the single-instance plugin
  src/commands.rs       Commands called from TypeScript
  src/library.rs        Folder playlist and subtitle/chapter lookup
  src/playback.rs       Probe analysis, playback plan selection, and track metadata
  src/ffmpeg/           ffprobe/ffmpeg planning, argument building, and subtitle extraction
  src/home/             Home folders (library.json), folder scan, thumbnail cache
  src/media_server.rs   Local video, FFmpeg stream, and preview server on 127.0.0.1
  src/range.rs          HTTP Range parsing
  src/paths.rs          Command-line file arguments
  tauri.conf.json       App, window, CSP, and installer settings
  icons/                App icons generated from icons/source/ (see below)
tests/                  Vitest tests
public/sample/          Sample video, subtitles, and chapters for the browser preview
docs/                   README images, the promo GIF, and the social preview
.github/                CI and release workflows, issue and PR templates
```

### How it works

```
File menu, drag-and-drop, Explorer / CLI
              │
              ▼
      Platform bridge ──► Rust: dialogs, folder scan, sidecar files,
              │                 ffprobe/ffmpeg plans, local media/stream server
              ▼
      PlayerController ──► resume store, shortcuts, chapters, subtitles, tracks
              │
              ▼
      PlaybackBackend (Html5Backend)
        ├─ Direct       MP4 / WebM via HTTP Range requests
        └─ MseFeeder    MKV / AVI / MOV / AC-3 via FFmpeg fMP4 + MSE
              │
              ▼
      PlayerView           the controls, equalizer, and seek previews
```

- **One engine seam.** The controller only talks to the `PlaybackBackend` interface in `src/player/backend.ts`, never to a `<video>` element. `Html5Backend` plays WebView2-supported files directly via HTTP Range requests and streams everything else through `MseFeeder` using fragmented MP4 piped from Glint's bundled FFmpeg (`src-tauri/src/ffmpeg/`).
- **Why videos are served from 127.0.0.1.** A small Rust server (`media_server.rs`) listens on a random local port and answers HTTP `Range` requests for direct playback (`/media/<token>`), on-the-fly FFmpeg fragmented MP4 streams (`/stream/<token>`), and seek-bar preview frames (`/frame/<token>`). Each opened file gets an unguessable token, CORS is restricted to Glint's own local origins, and the server stops with the app. Tauri's `asset://` protocol was not reliable for seeking large videos.
- **Single instance.** `tauri-plugin-single-instance` forwards files from a second launch to the open window.
- **Saved state.** `localStorage` key `glint.player.v1`, keyed by the file's full path. Data from the old `lumen.player.v1` key is migrated on startup. Watch history is `glint.history.v1`, and tags are `glint.tags.v1` (kept separate so clearing history leaves them alone).
- **Home screen.** Rust keeps the folder list in `library.json` in the app config folder and scans nested subfolders breadth-first on a background thread (up to 32 levels deep, up to 2,000 of the newest videos found per folder, about 6 seconds per large tree, skipping hidden and system entries, symlinks, and junctions). Thumbnails are grabbed in the webview by drawing a hidden `<video>` to a canvas, then saved by Rust as JPEGs in the app cache folder, keyed by the file's path, size, and modified time, so an edited file gets a new thumbnail.
- **Updates.** `tauri-plugin-updater`, driven from Rust (`updates.rs`). A few seconds after startup the app reads `latest.json` from the latest GitHub release. If it lists a newer version, a card offers it; **Update** downloads the installer, checks its signature against the public key in `tauri.conf.json`, and runs it in passive mode, which restarts Glint. Failed or offline checks show nothing. To test against another server, set `GLINT_UPDATE_ENDPOINT` to an `https` URL of a `latest.json`. The signature check still applies.
- **Autoplay.** WebView2 starts with `--autoplay-policy=no-user-gesture-required`, so a file opened from Explorer plays right away.

### Changing the app icon

The icon artwork lives in `src-tauri/icons/source/`: `glint.svg` is the master, and `glint-small.svg` is a chunkier variant that stays readable at 16 and 24 px. To regenerate the icons:

1. Run `npx tauri icon src-tauri/icons/source/glint.svg -o /tmp/glint-icons` and copy the desktop files (the ones already in `src-tauri/icons/`) over the old ones. Skip the `android/` and `ios/` folders.
2. Replace the 16 and 24 px frames in `icon.ico` with renders of `glint-small.svg`, so the taskbar and Explorer icons stay crisp.
3. If the artwork changes, update `brandMark()` in `src/ui/icons.ts` and `public/favicon.svg` too. A test checks that the header mark matches `glint-small.svg`.

### Releasing a new version

1. Bump the version in all six places:
   - `package.json`
   - `package-lock.json` (run `npm install` after editing `package.json`)
   - `src-tauri/tauri.conf.json`
   - `src-tauri/Cargo.toml`
   - `src-tauri/Cargo.lock` (run `cargo check --manifest-path src-tauri/Cargo.toml`)
   - Any version mentioned in this README
2. Add the changes to [`CHANGELOG.md`](CHANGELOG.md).
3. Make sure everything passes: `npm run lint`, `npm run format:check`, `npm test`, `npm run test:rust`.
4. Build the installer (see [Build the Windows installer](#build-the-windows-installer)) and try it on a real Windows PC.
5. Commit, tag (`git tag v<version>`), and push the tag.
6. The [Release workflow](.github/workflows/release.yml) builds the NSIS installer on Windows, checks that the tag matches the app version, signs it for the updater, and opens a **draft** GitHub release with `Glint_<version>_x64-setup.exe`, a `.sha256` file, the updater's `.sig` and `latest.json`, and the matching `CHANGELOG.md` section as the notes. It needs the `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repository secrets.
7. Check the draft on the [Releases](https://github.com/Adham-ELtawil/glint/releases) page, then publish it. Installed copies of Glint see the update as soon as it is published as the latest release.

## Contributing

Bug reports, ideas, and pull requests are welcome. Open an [issue](https://github.com/Adham-ELtawil/glint/issues/new/choose) for a bug or an idea, and see [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests, and commit style. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security problems privately as described in [SECURITY.md](SECURITY.md).

## Privacy and code signing policy

Glint has no accounts, ads, or telemetry. History and settings stay on your PC. The only network request it makes on its own is an update check against this project's GitHub Releases. Details are in the [privacy policy](PRIVACY.md).

**[Code signing policy](CODE_SIGNING.md).** We are applying to the SignPath Foundation so that future Windows installers can be Authenticode-signed. Current releases are not yet signed. Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## License

[MIT](LICENSE) © 2026 Adham Yasser. Glint also includes open-source software and the Roboto font under their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The footage in the screenshots and the animation comes from Wikimedia Commons: [_Delaneys Falls_](https://commons.wikimedia.org/wiki/File:Delaneys_Falls.webm) by Psypherium (CC0), [_Mazandaran Province 07_](https://commons.wikimedia.org/wiki/File:Mazandaran_Province_07.ogv) by Mostafameraji (CC0), [_Cosumnes River Preserve_](<https://commons.wikimedia.org/wiki/File:Cosumnes_River_Preserve_(38396309891).webm>) by the Bureau of Land Management (public domain), and [_Grand Canyon National Park: Timelapse Video - Summer Clouds_](<https://commons.wikimedia.org/wiki/File:Grand_Canyon_National_Park-_Timelapse_Video_-_Summer_Clouds_(7775362134).webm>) by the National Park Service (public domain). The home screen also shows the Blender open movie [_Spring_](https://studio.blender.org/films/spring/) (© Blender Foundation, CC BY 4.0).

Glint is an independent project. It is not affiliated with or endorsed by YouTube or Google.
