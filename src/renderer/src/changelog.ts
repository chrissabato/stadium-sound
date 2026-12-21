// Release notes shown in the What's New dialog (Settings → About → What's New,
// and automatically once after an update). Add a new entry at the TOP of this
// list as part of every "Bump version to X" commit — user-facing changes only,
// written for the person running sound at an event, not for developers.

export interface ChangelogRelease {
  version: string
  date: string // YYYY-MM-DD
  items: string[]
}

export const CHANGELOG: ChangelogRelease[] = [
  {
    version: '0.15.0',
    date: '2026-12-21',
    items: [
      'Added a Library panel (toolbar button or Ctrl/Cmd+L): index folders of audio independent of any event set, and browse them by folder or by genre/artist/album/year, with rich metadata (BPM, year, composer, explicit/clean advisory) and a multi-term filter across title/artist/album/genre/folder/year. Preview a track on the monitor bus, then drag it or add it with one click to the current bank or playlist.'
    ]
  },
  {
    version: '0.14.0',
    date: '2026-12-13',
    items: [
      'OSC and the Bitfocus Companion module now report how much playtime is left on the current track, and send a one-shot notification distinguishing a manual stop from a track reaching its natural end, so other automation can react.',
      'The monitor bus now has full OSC/Companion control and feedback: play or stop a track on monitor remotely, and see its playing/remaining-time state alongside the main bus.'
    ]
  },
  {
    version: '0.13.0',
    date: '2026-11-29',
    items: [
      'Playlists can now import an entire bank at once via the new "Add Bank" option in the playlist\'s + menu.',
      'Added Auto mode: arm it and the soundboard automatically keeps playing random unplayed tracks from the current bank as each one finishes.',
      'The playlist panel can now be resized by dragging its left edge; the chosen width is remembered across restarts.',
      'Output and Monitor devices that get reassigned a new id by Windows (common with USB audio interfaces after a sleep or reboot) are now automatically re-matched instead of showing as unavailable; a warning now appears if a device truly can\'t be found.',
      'Fixed: importing a Sports Sounds Pro .set file was silently skipping pages with a lettered id (e.g. PageB1, PageQ19) — these now import correctly, with the letter prefixed to the bank name.'
    ]
  },
  {
    version: '0.12.2',
    date: '2026-10-26',
    items: [
      'Added a Ctrl/Cmd+T keyboard shortcut to toggle Talk.',
      'Fixed: previewing a track from the track editor now plays on the selected Monitor device instead of always using the system default output.',
      'The Send Feedback form now asks for a short summary line in addition to the details, and reports delivery problems more precisely.'
    ]
  },
  {
    version: '0.12.1',
    date: '2026-10-19',
    items: [
      'Closing the app with a new event set that hasn\'t been saved to a file yet now prompts you to save first, instead of silently losing your banks and tracks.'
    ]
  },
  {
    version: '0.12.0',
    date: '2026-10-12',
    items: [
      'Added a Pause/Resume button to the Now Playing bar — interrupt a track for an announcement and pick up right where it left off, instead of starting over.',
      'Added a Talk button that ducks (lowers) the main output so you can talk over the music instead of stopping it — how far it ducks is configurable in Settings.',
      'Space and Escape can each be set in Settings to either stop the track as before, or toggle Play/Pause instead.',
      'The "already played" track indicator now survives a restart — tracks you\'ve already played won\'t reset to unplayed if the app (or your computer) restarts mid-event.',
      'New event sets now default to a 1-second fade-out and cross-fade between tracks instead of none.'
    ]
  },
  {
    version: '0.11.0',
    date: '2026-09-28',
    items: [
      'New File menu → Import Folder… bulk-creates banks from a folder of media: every subfolder becomes a bank, and every audio file inside it (including in further-nested subfolders) becomes a track.',
      'Library search results and the Add from Library modal no longer hide tracks already used in a bank — they now show "Already in <bank name>" and can still be added again.',
      'On macOS, Cmd+Q now quits the app.'
    ]
  },
  {
    version: '0.10.2',
    date: '2026-09-16',
    items: [
      'No user-facing changes — this release only fixes the macOS build pipeline so the app is available for download again.'
    ]
  },
  {
    version: '0.10.1',
    date: '2026-09-16',
    items: [
      'Windows installers are now digitally signed with a trusted certificate, so SmartScreen no longer shows a "Windows protected your PC" warning during install.'
    ]
  },
  {
    version: '0.10.0',
    date: '2026-08-19',
    items: [
      'Banks can now be exported and imported as standalone .sbank files (bank context menu → Export Bank…, and File menu → Import Bank…), making it easy to share a bank between event sets or with another venue.',
      'The Play Count Report and its ▶N badges are now off by default and can be turned on in Settings for shows that want to track them.',
      'macOS builds are now signed and notarized by Apple, so Gatekeeper no longer blocks or warns when opening Stadium Sound on a Mac.'
    ]
  },
  {
    version: '0.9.0',
    date: '2026-08-18',
    items: [
      'New "Reset All From File Tags" button (Settings → Track Metadata) re-reads artist and title from every track\'s audio file across all banks in one go, useful after re-tagging files outside the app.'
    ]
  },
  {
    version: '0.8.0',
    date: '2026-08-15',
    items: [
      'New color filter: rename the track color labels to whatever fits your show (Settings → Track Colors) and filter the soundboard grid by color across every bank at once. Off by default — turn it on in Settings.',
      'The Settings dialog now only shows the OSC/web remote port fields once "OSC & Web Remote" is turned on.',
      'Added optional anonymous usage telemetry (app version, OS, CPU/RAM only — never show content or file paths) to help prioritize what to support; opt out anytime in Settings.'
    ]
  },
  {
    version: '0.7.0',
    date: '2026-07-27',
    items: [
      'New Play Count Report (⋯ menu) shows how many times each track has actually played over the main output, with a small ▶N badge on the button itself, a CSV export for E+ audio log submissions, and a one-click Reset All Play Counts to start fresh for the next event.',
      'Plays from a playlist count too, including tracks added straight from a media library without ever being placed on a bank.'
    ]
  },
  {
    version: '0.6.0',
    date: '2026-07-26',
    items: [
      'New Loudness Report (⋯ menu) analyzes every track across all banks and flags which ones are too loud or too quiet against a target loudness, with a per-library suggested target and a one-click button to normalize everything out of range.',
      'Edit Track now has a Normalize button that sets a track\'s Audio Level automatically to match the target loudness.',
      'Normalize target loudness is now a setting (Settings → Loudness), shared by both the Normalize button and the Loudness Report.'
    ]
  },
  {
    version: '0.5.3',
    date: '2026-07-26',
    items: [
      'While reordering a bank, new Sort by Artist / Title / Filename buttons alphabetize the tracks instantly instead of requiring manual drag-and-drop.',
      'Per-track Audio Level can now boost a track up to 200%, not just attenuate it — useful for tracks recorded quieter than the rest of the library.',
      'Fixed the Settings audio device dropdowns silently falling back to showing "System Default" when the previously selected device was unplugged, masking the real (still-remembered) selection.',
      'The bank sidebar now shows a playing indicator for whichever bank has a track on the main output, even after switching to a different bank.'
    ]
  },
  {
    version: '0.5.2',
    date: '2026-07-22',
    items: [
      'Fixed a crash on some Windows-on-ARM laptops (Snapdragon X Elite) where the app window would go black and eventually stop responding after an update.',
      'The app now recovers automatically if the window ever goes unresponsive, instead of staying stuck.',
      'Fixed a rare crash when closing the app while a library scan was still in progress.'
    ]
  },
  {
    version: '0.5.1',
    date: '2026-07-22',
    items: [
      'Web remote (Settings → Network Control) now matches the app\'s colors and styling, and shows player number/name for walk-on cues instead of just artist/title.',
      'Tapping a track on the web remote now stops it if it\'s already playing, instead of restarting it.',
      'Random on the web remote scrolls the newly-picked track into view if it was off-screen.',
      'The web remote can now select a playlist and play, skip, stop, and shuffle it, with the currently playing track highlighted.',
      'The Bitfocus Companion module is now available to download from the Stadium Sound website.'
    ]
  },
  {
    version: '0.5.0',
    date: '2026-07-21',
    items: [
      'New Network Control: enable OSC and a web remote in Settings so phones, tablets, and Bitfocus Companion can trigger playback over the local network.',
      'The web remote works from any phone or tablet — open the pairing URL or scan its QR code from Settings.',
      'A Companion token is shown as its own copyable field in Settings for setting up the Companion module.',
      'The website changelog page now links each version to its GitHub release, where older installers can be downloaded.'
    ]
  },
  {
    version: '0.4.4',
    date: '2026-07-19',
    items: [
      'New What\'s New dialog (you\'re reading it) — see what changed in each release. It opens once after an update, and any time from Settings → About.',
      'The Monitor button is now disabled with a clear ✕ when the monitor output is the same device as the main output — pick a different Monitor device in Settings to use it.',
      'Adding tracks to an empty bank now uses the same + menu as the bank header: Select File or From Library.'
    ]
  },
  {
    version: '0.4.3',
    date: '2026-07-19',
    items: [
      'New Display Zoom setting scales the whole interface up or down — useful on high-resolution screens.',
      'Add from Library is now a search-first flow: type to filter, click a track to add it.',
      'The menu bar stays hidden while in fullscreen.'
    ]
  },
  {
    version: '0.4.2',
    date: '2026-07-19',
    items: [
      'The track editor waveform now shows a moving playhead while previewing.',
      'Track buttons can be reordered with touch on touchscreen devices.'
    ]
  },
  {
    version: '0.4.1',
    date: '2026-07-18',
    items: [
      'Playback actions moved from the menu bar into the toolbar "More" menu.',
      'Pressing a button whose audio file has been moved or deleted now marks the track missing instead of failing silently.',
      'Track button badges are larger and higher-contrast.'
    ]
  },
  {
    version: '0.4.0',
    date: '2026-07-15',
    items: [
      'The track editor now has level meters and a loudness (LUFS) readout.',
      'Buttons with a custom volume show a badge.',
      'Keyboard shortcuts keep working after using the volume slider or checkboxes.',
      'The saved master volume is applied on startup instead of resetting to full.'
    ]
  },
  {
    version: '0.3.0',
    date: '2026-07-14',
    items: [
      'The app is now called Stadium Sound.'
    ]
  },
  {
    version: '0.2.11',
    date: '2026-07-14',
    items: [
      'Deleting banks, tracks, or playlists now asks for confirmation first — deletions autosave and can\'t be undone.',
      'Add-to-playlist mode now has a clear Done button so it\'s obvious how to exit.'
    ]
  },
  {
    version: '0.2.10',
    date: '2026-07-14',
    items: [
      'The level meters are labeled with dB units.',
      'A clear error dialog appears when an event set fails to open.',
      'The update flow now shows download progress and an install button, and remembers its state.'
    ]
  },
  {
    version: '0.2.9',
    date: '2026-07-14',
    items: [
      'Each track can have its own audio level, set in the track editor.',
      'A short-term loudness (LUFS) readout appears beneath the level meters.',
      'Right-click menus: delete a track, rename or delete a bank.',
      'Fixed the playhead and level meters permanently freezing during long sessions.'
    ]
  },
  {
    version: '0.2.8',
    date: '2026-07-09',
    items: [
      'First fix for the playhead and level meters freezing mid-event.'
    ]
  },
  {
    version: '0.2.7',
    date: '2026-07-08',
    items: [
      'New media library: index folders of audio once, then add tracks to banks and playlists from there.',
      'The event set and window layout are saved when the app closes.'
    ]
  }
]
