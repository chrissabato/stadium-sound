import { readdir, stat } from 'fs/promises'
import { join } from 'path'

export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac']

// Library tracks carry the full tag set the browser shows/filters on; bank
// tracks (in the .eset) deliberately stay minimal. Everything beyond the
// original artist/title/duration is optional so libraries.json written by
// older versions still loads — those entries get filled in on the next scan.
export interface LibraryTrack {
  filePath: string
  artist: string
  title: string
  duration: number
  album?: string
  genre?: string[]
  year?: number
  bpm?: number
  composer?: string
  comment?: string
  advisory?: Advisory
  codec?: string
  bitrate?: number
  sampleRate?: number
  channels?: number
  size?: number
  mtimeMs?: number
  // Bumped whenever the extracted field set changes, so an incremental rescan
  // re-parses files whose cached entry predates the new fields.
  metaVersion?: number
}

export type Advisory = 'explicit' | 'clean'

export const LIBRARY_META_VERSION = 1

type NativeTags = Record<string, Array<{ id: string; value: unknown }>>

function baseName(filePath: string): string {
  return filePath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || filePath
}

// music-metadata doesn't map content advisory into `common`, so read the
// native tags the major taggers write: iTunes `rtng` (MP4) and ITUNESADVISORY
// (ID3 TXXX / Vorbis comment) — 1 or 4 = explicit, 2 = clean, 0 = none. Falls
// back to the "(Clean)" / "(Explicit)" / "(Dirty)" naming DJ pools use in titles
// and filenames, which is often the only marker on edits.
export function detectAdvisory(native: NativeTags | undefined, title: string, filePath: string): Advisory | undefined {
  for (const tags of Object.values(native ?? {})) {
    for (const { id, value } of tags) {
      const key = id.toUpperCase()
      if (key === 'RTNG' || key === 'ITUNESADVISORY' || key === 'TXXX:ITUNESADVISORY' || key === '----:COM.APPLE.ITUNES:ITUNESADVISORY') {
        const raw = typeof value === 'object' && value !== null && 'text' in value ? (value as { text: unknown }).text : value
        const n = Number(Array.isArray(raw) ? raw[0] : raw)
        if (n === 1 || n === 4) return 'explicit'
        if (n === 2) return 'clean'
      }
    }
  }
  const haystack = `${title} ${baseName(filePath)}`.toLowerCase()
  if (/[([]\s*(explicit|dirty)\b/.test(haystack)) return 'explicit'
  if (/[([]\s*clean\b/.test(haystack)) return 'clean'
  return undefined
}

export async function getAudioMetadata(
  filePath: string
): Promise<{ artist: string; title: string; duration: number }> {
  const { artist, title, duration } = await getLibraryMetadata(filePath)
  return { artist, title, duration }
}

export async function getLibraryMetadata(filePath: string): Promise<Omit<LibraryTrack, 'filePath' | 'size' | 'mtimeMs'>> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mm: any = await import('music-metadata')
  try {
    const meta = await mm.parseFile(filePath)
    const c = meta.common
    const f = meta.format
    const title = c.title || baseName(filePath)
    const comment = Array.isArray(c.comment)
      ? c.comment.map((x: unknown) => (typeof x === 'string' ? x : (x as { text?: string })?.text ?? '')).filter(Boolean).join(' ')
      : undefined
    const genre = Array.isArray(c.genre) ? c.genre.map((g: string) => g.trim()).filter(Boolean) : undefined
    return {
      artist: c.artist || '',
      title,
      duration: f.duration ?? 0,
      album: c.album || undefined,
      genre: genre && genre.length > 0 ? genre : undefined,
      year: c.year || undefined,
      bpm: c.bpm ? Math.round(c.bpm) : undefined,
      composer: Array.isArray(c.composer) && c.composer.length > 0 ? c.composer.join(', ') : undefined,
      comment: comment || undefined,
      advisory: detectAdvisory(meta.native, title, filePath),
      codec: f.codec || undefined,
      bitrate: f.bitrate ? Math.round(f.bitrate) : undefined,
      sampleRate: f.sampleRate || undefined,
      channels: f.numberOfChannels || undefined,
      metaVersion: LIBRARY_META_VERSION
    }
  } catch {
    const title = baseName(filePath)
    return { artist: '', title, duration: 0, advisory: detectAdvisory(undefined, title, filePath), metaVersion: LIBRARY_META_VERSION }
  }
}

export async function runWithConcurrency(tasks: Array<() => Promise<void>>, limit: number): Promise<void> {
  let index = 0
  async function worker(): Promise<void> {
    while (index < tasks.length) {
      const task = tasks[index++]
      await task()
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker))
}

export async function walkAudioFiles(folderPath: string): Promise<string[]> {
  const entries = await readdir(folderPath, { recursive: true, withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const ext = entry.name.split('.').pop()?.toLowerCase()
    if (!ext || !AUDIO_EXTENSIONS.includes(ext)) continue
    // With { recursive: true }, entry.parentPath is the directory the entry was found in.
    // (Dirent.path was removed in Node 24, which Electron 45 ships.)
    files.push(join(entry.parentPath, entry.name))
  }
  return files
}

// `previous` is the library's last index: files whose size and mtime are
// unchanged (and whose entry was written by the current metadata version)
// reuse their cached entry instead of being re-parsed, so the every-launch
// rescan stays cheap for large libraries.
export async function scanFolder(
  folderPath: string,
  onProgress?: (scanned: number, total: number) => void,
  previous: LibraryTrack[] = []
): Promise<LibraryTrack[]> {
  const files = await walkAudioFiles(folderPath)
  const cached = new Map(previous.map((t) => [t.filePath, t]))
  const total = files.length
  let scanned = 0
  onProgress?.(scanned, total)
  const results: LibraryTrack[] = []
  const tasks = files.map((filePath) => async () => {
    let size: number | undefined
    let mtimeMs: number | undefined
    try {
      const st = await stat(filePath)
      size = st.size
      mtimeMs = Math.floor(st.mtimeMs)
    } catch {
      // Vanished between walk and stat — index what we can.
    }
    const prev = cached.get(filePath)
    if (prev && size !== undefined && prev.size === size && prev.mtimeMs === mtimeMs && prev.metaVersion === LIBRARY_META_VERSION) {
      results.push(prev)
    } else {
      results.push({ filePath, ...(await getLibraryMetadata(filePath)), size, mtimeMs })
    }
    scanned++
    onProgress?.(scanned, total)
  })
  await runWithConcurrency(tasks, 6)
  return results
}
