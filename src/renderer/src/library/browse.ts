// Pure helpers behind the Library browser: folder tree, facets, filtering and
// sorting. No React/DOM so tests/libraryBrowse.test.ts can import this directly.
import type { LibraryTrack, MediaLibrary } from '../types'

export interface BrowseRow {
  track: LibraryTrack
  libraryId: string
  libraryName: string
  // Parent directory relative to the library root, '/'-separated; '' = root.
  folder: string
}

export interface FolderNode {
  name: string
  path: string
  count: number // tracks in this folder and everything below it
  children: FolderNode[]
}

export type FacetKind = 'genre' | 'artist' | 'album' | 'year'

export interface FacetValue {
  value: string
  count: number
}

export type SortKey = 'title' | 'artist' | 'album' | 'genre' | 'year' | 'bpm' | 'duration' | 'folder'

export interface BrowseFilter {
  query?: string
  folder?: string | null // subtree filter; null/undefined = no folder filter
  facet?: { kind: FacetKind; value: string } | null
  hideExplicit?: boolean
  onlyNotInBanks?: boolean
  inBankPaths?: Set<string>
}

const UNKNOWN = '(none)'

// localeCompare(str, locale, options) rebuilds an Intl.Collator from its
// options on every call; for libraries with tens of thousands of tracks that
// makes sorting/filtering visibly slow (seconds, not milliseconds). Reusing
// one Collator per options shape avoids that cost.
const numericCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const baseCollator = new Intl.Collator(undefined, { sensitivity: 'base' })

function normalize(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '')
}

export function relativeFolder(libraryRoot: string, filePath: string): string {
  const root = normalize(libraryRoot)
  const file = normalize(filePath)
  const dir = file.slice(0, Math.max(0, file.lastIndexOf('/')))
  // Windows paths compare case-insensitively; a file outside the root (shouldn't
  // happen, but libraries.json is hand-editable) lands at the root.
  if (dir.toLowerCase() === root.toLowerCase()) return ''
  if (dir.toLowerCase().startsWith(root.toLowerCase() + '/')) return dir.slice(root.length + 1)
  return ''
}

export function toRows(libraries: MediaLibrary[]): BrowseRow[] {
  return libraries.flatMap((lib) =>
    lib.tracks.map((track) => ({
      track,
      libraryId: lib.id,
      libraryName: lib.name,
      folder: relativeFolder(lib.folderPath, track.filePath)
    }))
  )
}

export function buildFolderTree(rows: BrowseRow[]): FolderNode {
  const root: FolderNode = { name: '', path: '', count: 0, children: [] }
  for (const row of rows) {
    root.count++
    if (!row.folder) continue
    let node = root
    let path = ''
    for (const part of row.folder.split('/')) {
      path = path ? `${path}/${part}` : part
      let child = node.children.find((c) => c.name === part)
      if (!child) {
        child = { name: part, path, count: 0, children: [] }
        node.children.push(child)
      }
      child.count++
      node = child
    }
  }
  const sortTree = (n: FolderNode): void => {
    n.children.sort((a, b) => numericCollator.compare(a.name, b.name))
    n.children.forEach(sortTree)
  }
  sortTree(root)
  return root
}

export function facetValuesOf(track: LibraryTrack, kind: FacetKind): string[] {
  switch (kind) {
    case 'genre':
      return track.genre && track.genre.length > 0 ? track.genre : [UNKNOWN]
    case 'artist':
      return [track.artist || UNKNOWN]
    case 'album':
      return [track.album || UNKNOWN]
    case 'year':
      return [track.year ? String(track.year) : UNKNOWN]
  }
}

export function buildFacet(rows: BrowseRow[], kind: FacetKind): FacetValue[] {
  const counts = new Map<string, number>()
  for (const { track } of rows) {
    for (const v of new Set(facetValuesOf(track, kind))) counts.set(v, (counts.get(v) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => {
      // "(none)" always last; years newest first; everything else A–Z.
      if (a.value === UNKNOWN) return 1
      if (b.value === UNKNOWN) return -1
      if (kind === 'year') return Number(b.value) - Number(a.value)
      return baseCollator.compare(a.value, b.value)
    })
}

function inFolder(rowFolder: string, folder: string): boolean {
  return folder === '' || rowFolder === folder || rowFolder.startsWith(folder + '/')
}

// Search text never changes for a given row (it's derived from fields fixed
// at scan time), so compute it once rather than rebuilding it from scratch
// on every keystroke — the rebuild alone made typing laggy on large libraries.
const searchTextCache = new WeakMap<BrowseRow, string>()
function searchText(row: BrowseRow): string {
  const cached = searchTextCache.get(row)
  if (cached !== undefined) return cached
  const t = row.track
  const text = [t.title, t.artist, t.album, t.composer, t.comment, ...(t.genre ?? []), row.folder, t.year ? String(t.year) : '']
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
  searchTextCache.set(row, text)
  return text
}

export function filterRows(rows: BrowseRow[], f: BrowseFilter): BrowseRow[] {
  // Every whitespace-separated term must match somewhere ("rock 2019 clean").
  const terms = (f.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((row) => {
    if (f.folder != null && !inFolder(row.folder, f.folder)) return false
    if (f.facet && !facetValuesOf(row.track, f.facet.kind).includes(f.facet.value)) return false
    if (f.hideExplicit && row.track.advisory === 'explicit') return false
    if (f.onlyNotInBanks && f.inBankPaths?.has(row.track.filePath)) return false
    if (terms.length > 0) {
      const text = searchText(row)
      if (!terms.every((term) => text.includes(term))) return false
    }
    return true
  })
}

function sortValue(row: BrowseRow, key: SortKey): string | number | undefined {
  const t = row.track
  switch (key) {
    case 'title': return t.title
    case 'artist': return t.artist || undefined
    case 'album': return t.album
    case 'genre': return t.genre?.[0]
    case 'year': return t.year
    case 'bpm': return t.bpm
    case 'duration': return t.duration || undefined
    case 'folder': return row.folder || undefined
  }
}

export function sortRows(rows: BrowseRow[], key: SortKey, dir: 'asc' | 'desc'): BrowseRow[] {
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const va = sortValue(a, key)
    const vb = sortValue(b, key)
    // Missing values sink to the bottom in either direction.
    if (va === undefined && vb === undefined) return baseCollator.compare(a.track.title, b.track.title)
    if (va === undefined) return 1
    if (vb === undefined) return -1
    const cmp = typeof va === 'number' && typeof vb === 'number'
      ? va - vb
      : numericCollator.compare(String(va), String(vb))
    return cmp !== 0 ? cmp * sign : baseCollator.compare(a.track.title, b.track.title)
  })
}
