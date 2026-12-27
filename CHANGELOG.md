# Changelog

All notable changes to Glint are listed here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Glint uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-27

### Added

- **Edit mode (Beta).** Press **E** or the Edit button while watching to trim a video, split it and delete parts on a filmstrip timeline, then **Export clip** to save a new file next to the original with an exact cut. The original is never changed. Edit is in Beta, so you may run into problems. Crop, rotate, audio and speed tools are coming later.
- **Embedded chapters in MKV files.** Glint now reads chapter information embedded in MKV files and displays the chapters in the player, so you don't need a separate `.chapters.json` file.
- **Playback speeds up to 4×.** **Settings → Playback speed** and `<` / `>` now step from `0.25×` up to `4×` (`2.5×`, `3×`, `3.5×`, `4×`), while holding Space or the mouse keeps the temporary `2×` boost.

### Fixed

- **Playback speed now persists across videos.** Opening a second file while a custom speed was active no longer resets the actual playback rate back to `1×`.

### Changed

- **Media server performance and CORS.** Reuses read buffers when streaming files and FFmpeg output, and restricts `Access-Control-Allow-Origin` on the local media server to Glint's own app origins.
- **Updated README.** Documented embedded MKV subtitles and chapters, audio track switching, the 10-band equalizer, seek-bar previews, hover previews, playback speeds up to `4×`, and the current FFmpeg/MSE architecture.

If Glint is useful to you, a star on GitHub helps. You can do that from **Help → Star Glint on GitHub**.

## [0.2.6] - 2026-12-10

### Added

- **Choose how Home groups subfolders.** **View → Treat subfolders as separate playlists** is on by default, so each first-level subfolder keeps its own shelf. Turn it off and Home shows one shelf per folder again, with every video under it (the subfolder name shows on each card). The choice is remembered and applies right away. Suggested by our community.

### Fixed

- **Deeply nested videos on Home.** Videos in folders nested more than one level deep now show up on Home.
- **No more spinner flash when you skip or seek.** Jumping around with the arrow keys or the seek bar used to flash a loading spinner for a split second every time, even for files on your own disk. The spinner now only appears if a video really stalls for more than about a third of a second.
- **Smoother seeking with hover previews.** The seek-bar preview now pauses for a moment right after you click or skip, so it doesn't compete with the video for the decoder.

## [0.2.5] - 2026-12-06

### Added

- **Refresh on Home.** Click the Refresh button or press **F5** to rescan your folders without waiting for the next automatic refresh.
- **Hover previews on Home.** Rest the pointer on a video card to watch a short, muted preview of MP4 and WebM files. MKV, AVI and HEVC keep the still thumbnail. Suggested by our community.
- **Home-screen playlist sections.** Videos in subfolders such as `videos/animations` and `videos/movies` now appear in separate sections. Deeper folders are grouped under their first-level parent. Contributed by our community.

### Changed

- **Faster automatic refresh.** Glint rescans when you return to Home or refocus its window if at least 3 seconds have passed since the last scan, down from 15 seconds.

## [0.2.4] - 2026-12-01

### Added

- **Audio equalizer.** Open **Settings → Equalizer** and pick **Bass Boost**, **Vocal**, **Movie** or **Treble**, or choose **Custom** and set ten bands yourself (32 Hz to 16 kHz, ±15 dB). Boosted bands really get louder, a limiter keeps loud scenes from distorting, 5.1 sound stays 5.1, and Glint remembers your equalizer for every video. **Off** plays the sound untouched. Suggested by our community.
- **Subtitles inside the video.** MKV files that carry their own subtitles now list them under **Settings → Subtitles**, next to subtitle files. Glint reads a track the first time you pick it and remembers it, so it opens instantly next time. Text subtitles (SRT, ASS/SSA, WebVTT) are supported; ASS styling such as colors and positions is shown as plain text. Picture-based subtitles from Blu-ray and DVD (PGS, VobSub) are listed but not supported yet. Text subtitles inside MP4 files will come in a later update. Forced tracks are never turned on by themselves.
- **Choose the audio track.** Videos with more than one audio track (another language, a commentary) show **Settings → Audio track**. Switching keeps your place, and Glint remembers the track for each video. **Prefer … in every video** picks that language automatically whenever a video has it.

### Changed

- Glint now checks for updates by itself at most once a day, on the first launch of the day, instead of on every launch. **Help → Check for updates…** still checks whenever you ask.

## [0.2.3] - 2026-11-21

### Added

- **Tags.** Right-click a video on Home, or the video that is playing, and choose **Edit tags…** to add tags such as Trip or Family. Glint suggests tags from the file name and offers the tags you already use. Tags show on each card, the tag chips under the search box filter Home, and search finds videos by tag. Tags stay on your PC, and clearing watch history keeps them. Suggested by our community ([#19](https://github.com/Adham-ELtawil/glint/issues/19)).
- **Hold the mouse for 2x.** Press and hold the left mouse button on the video to play at 2x speed, and let go to return to normal, just like holding Space. A quick click still pauses and plays.
- **Star Glint on GitHub.** A small card asks once if you would like to star the project (right after this update, or after a few days of use on a new install). It never appears during playback or in fullscreen, **Not now** waits at least 30 days before asking again, and **Don't show again** turns it off for good. It is also in **Help → Star Glint on GitHub**. Nothing is sent anywhere.

## [0.2.2] - 2026-11-17

### Added

- **Search your videos.** A search box at the top of Home finds videos by name across Continue watching and your folders. Type one or more words: videos that match more of them come first. Press **Ctrl+F** or **/** to jump to the box, and **Esc** or the **×** button to clear it. Suggested by our community ([#18](https://github.com/Adham-ELtawil/glint/issues/18)).

### Fixed

- **The top bar no longer disappears in theater mode.** In theater mode, or when the window is maximized, the top bar with **Home** and the menus now sits over the video and fades away with the player controls. Move the mouse to bring it back. It stays on screen while the video is paused. Thanks to our users for reporting this ([#16](https://github.com/Adham-ELtawil/glint/issues/16)).
- Right-click on a video now has a **Home** item, and **Backspace** still takes you back to Home from anywhere in the player.

## [0.2.1] - 2026-11-15

### Added

- **Seek-bar previews.** Hover over the progress bar to see a thumbnail of that moment above the time, just like YouTube. It works for MP4 and WebM and for the formats Glint plays through FFmpeg (MKV, AVI, MOV and more). Audio-only files show the time as before.
- **Subtitle timing.** Press **G** to show subtitles 0.1 s earlier and **H** to show them 0.1 s later. The current delay appears on screen, and Glint remembers it for each video.
- **Release notes in the update card.** When a new version is out, the card shows the version you have, the new version, and what's new in it, with **Update now** and **Later**. After an update, Glint shows **What's new** once.

### Fixed

- **Voice recordings in AVI files play again.** Recordings from voice recorders, dashcams and older cameras that use IMA ADPCM, A-law, µ-law, G.726, GSM, TrueSpeech or 32-bit PCM audio now play. Glint's FFmpeg build (`ffmpeg-9.0.2-glint2`) adds these decoders.
- Files whose audio or video format Glint can't decode now say **This audio format isn't supported** (or video) and name the format, instead of a general error. A video whose audio can't be decoded still plays, without sound, and says so.

## [0.2.0] - 2026-10-29

### Added

- **MKV, AVI, MOV, WMV, FLV, MPEG, TS and more.** Glint now comes with a small build of FFmpeg and uses it for files WebView2 can't play on its own. It converts only what's needed, on the fly, while you watch, and writes nothing to disk:
  - MKV with H.264, HEVC, VP9 or AV1 video is repackaged without touching the video, so it costs almost no CPU.
  - Dolby (AC-3/E-AC-3), DTS, TrueHD and PCM audio is converted to AAC. 5.1 stays 5.1.
  - Older video (Xvid/DivX, WMV/VC-1, MPEG-2, FLV) is converted to H.264 with Windows' built-in encoder.
  - HEVC (H.265), including iPhone videos, plays directly when Windows can decode it and is converted to H.264 when it can't.
  - Seeking works anywhere, including far ahead of what has been converted, and a brief **Converting…** note shows at the top left while it's in use.
- If an MP4, M4V or MOV file won't play in WebView2, or plays with no picture, Glint retries it through FFmpeg automatically.
- Home-screen thumbnails for those formats, made with FFmpeg. Files that failed in older versions are tried again.
- **Open with → Glint** in Explorer for MKV, MOV, AVI, WMV, ASF, FLV, F4V, TS, M2TS, MTS, MPG, MPEG, VOB, 3GP, OGV and DivX. Glint doesn't make itself the default for any of them, and the uninstaller removes the entries.
- **Help** credits FFmpeg and its license.

### Changed

- The "can't be played" message no longer says support is planned; it now explains when a conversion failed.
- FFmpeg runs hidden (no console window) and is stopped as soon as you open another file, seek elsewhere, or close Glint, even if Glint crashes.

## [0.1.7] - 2026-10-29

### Added

- **Hold Space for 2x.** Like YouTube, a quick tap on Space still plays and pauses, and holding it down plays the video at 2x until you let go, with a **2x** pill at the top of the video. Letting go returns to the speed you had before (your own speed setting is kept) and, if the video was paused, pauses it again. The temporary 2x is never saved as the video's speed. K still plays and pauses right away.

## [0.1.6] - 2026-10-25

### Added

- **Automatic updates.** A few seconds after Glint starts, it checks GitHub for a newer version. If there is one, a card in the top-right corner says **Glint X.Y.Z is available** with **Update** and **Later**. **Update** shows the download progress, installs the new version, and restarts Glint, and your place in the video is saved first. Updates are signed, and Glint refuses any download whose signature doesn't match its release key.
  - The check is quiet: offline, or if GitHub can't be reached, nothing is shown, and it never pauses or slows playback. An offer that arrives while a video is fullscreen waits until you leave fullscreen.
  - **Help → Check for updates…** checks right away and says **You're up to date** when you are, including before any release has published an update. If the check fails, it asks you to check your internet connection only when Glint couldn't reach the server; other failures say to try again later. The Help menu also shows the installed version.
  - Coming from 0.1.5 or older, install 0.1.6 by hand once. Later versions arrive on their own.

### Changed

- Release builds sign the installer for the updater. The release workflow uploads the signature and a `latest.json` manifest with the installer, and needs the signing key in the repository's secrets. Pull request builds skip the signature, so they don't need the key.

## [0.1.5] - 2026-10-25

### Changed

- **Open with** is registered only for `.mp4`, `.m4v`, and `.webm`, the formats Glint plays reliably. Earlier installers also registered MKV, AVI, MOV, OGV, OGG, MPEG, and MPG, which WebView2 can't play (or, for MOV, often can't), so double-clicking them opened Glint to an error. You can still open any file from inside Glint.
- The "can't be played" message, the installer description, and the README say that support for more formats is planned, and the README's format table now covers MOV, HEVC, Dolby (AC-3/E-AC-3), and DTS accurately.
- The README has a short animated demo, release, download, and CI badges, a clearer download section with the SmartScreen **More info → Run anyway** step and how to check the installer's SHA-256, and credits for the open movies in the screenshots.

### Added

- Ready for a public repository: issue forms for bugs and feature requests, a pull request template, `CONTRIBUTING.md`, `SECURITY.md` (private reporting through GitHub security advisories), and `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1).
- `THIRD_PARTY_NOTICES.md`, listing the Roboto font license and the licenses of the npm and Rust packages inside the app.
- CI runs the Rust tests on Windows and keeps the installers as a build artifact. A new release workflow builds the installer from a `v*` tag and drafts a GitHub release with the installer, its SHA-256, and the changelog notes.

### Fixed

- Windows' **Videos** folder keeps its default label on Home when Windows spells its path differently from the one Glint saved, such as a short 8.3 name, a junction, or a folder moved into OneDrive.

## [0.1.4] - 2026-10-25

### Added

- A home screen. Glint now opens to **Continue watching** and a shelf for each video folder instead of an empty player.
  - **Continue watching** shows your most recent videos with a thumbnail, a progress bar, the length, the folder, and when you last watched. Click to resume, or right-click for **Play from the beginning**. Remove a video with the **×** on its card, the Delete key, or the right-click menu, with **Undo**. Videos that were moved or deleted show as unavailable.
  - **Folders.** Windows' **Videos** folder is on Home by default. Add more from **Add a folder** or **File → Add folder to Home…**, and remove them from each shelf's **⋮** menu. Glint scans each folder and one level of subfolders in the background, newest first, and skips hidden and system files.
  - **Thumbnails** are made from the video the first time it appears and cached on disk. Cards shimmer while they load, and formats WebView2 can't decode get a tile with the file type.
  - Go home with the **Home** button, the Glint logo, **View → Home**, Backspace, or the mouse back button. Cards work with the keyboard: arrow keys, Enter, Delete, and Shift+F10.
- **View → Clear watch history…** removes the history and saved positions after asking. Video files, folders, and your volume and speed settings are kept.

### Changed

- The empty screen uses the Glint star instead of a red circle with a play triangle, which looked like YouTube's logo.
- The download badge in the README uses Glint's coral instead of YouTube red.

### Fixed

- The volume slider no longer closes in the middle of a drag when the pointer drifts off its thin track. It is also much easier to grab: the whole height of the control bar responds, not just the 3px line.

## [0.1.3] - 2026-10-24

### Added

- New README for users and developers, with a screenshot, install steps, shortcuts, supported formats, FAQ, and a release checklist.
- This changelog.

### Changed

- New Glint app icon, a coral four-point glint with a play triangle, replacing Tauri's default icon. It is used for the window, the taskbar, and Explorer, and has a simplified version for 16 and 24 px. The installer file now shows it too, instead of the default NSIS icon.
- The brand mark in the top bar is now the Glint icon. The old red rounded square with a white play triangle looked too much like YouTube's logo.
- The README shows the logo and explains how to regenerate the icons.

## [0.1.2] - 2026-10-24

### Changed

- The control bar now matches the YouTube player: 24px icons on YouTube's grid, a larger volume icon, a rounded CC box, an outlined settings gear, new theater and fullscreen icons, and YouTube's spacing.
- The progress bar is split into chapter segments with gaps, and the hovered chapter grows.
- The play/pause button morphs between its two icons.
- Arabic text falls back to Arial, as on YouTube.
- The MIT license was added, and Adham Yasser is now the author and the installer publisher.

### Fixed

- Play/pause, seek, and loading animations now run even when Windows **Animation effects** is off. Only menu slide and fade effects are reduced.

## 0.1.1 - 2026-10-24

### Fixed

- The play/pause icon in the center of the video stayed on screen when Windows **Animation effects** was off. It now always hides after half a second.

## 0.1.0 - 2026-10-24

### Added

- First release: a Windows video player with YouTube-style controls and keyboard shortcuts.
- Open files from the File menu, drag-and-drop, the command line, or **Open with** in Explorer. A second launch sends the file to the open window.
- Folder playlist with **Next** (Shift+N).
- Automatic `.srt` / `.vtt` subtitles and `.chapters.json` / `.chapters.vtt` chapters next to the video.
- Saved position, volume, mute, and speed for each file.
- NSIS installer with file associations and WebView2 bootstrapper.

[Unreleased]: https://github.com/Adham-ELtawil/glint/compare/v0.2.5...HEAD
[0.2.5]: https://github.com/Adham-ELtawil/glint/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/Adham-ELtawil/glint/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/Adham-ELtawil/glint/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/Adham-ELtawil/glint/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/Adham-ELtawil/glint/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Adham-ELtawil/glint/compare/v0.1.7...v0.2.0
[0.1.7]: https://github.com/Adham-ELtawil/glint/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/Adham-ELtawil/glint/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/Adham-ELtawil/glint/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/Adham-ELtawil/glint/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/Adham-ELtawil/glint/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/Adham-ELtawil/glint/releases/tag/v0.1.2
