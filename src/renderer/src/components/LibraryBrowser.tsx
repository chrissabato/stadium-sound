import React, { useEffect, useMemo, useRef, useState } from 'react'
import { LIBRARY_DRAG_MIME, formatTime, type Bank, type LibraryTrack, type MediaLibrary } from '../types'
import type { ScanProgress } from '../hooks/useLibraries'
import {
  buildFacet, buildFolderTree, filterRows, sortRows, toRows,
  type BrowseRow, type FacetKind, type FolderNode, type SortKey
} from '../library/browse'
import { ContextMenu, type ContextMenuItem } from './ContextMenu'

interface Props {
  width: number
  onWidthChange: (width: number) => void
  libraries: MediaLibrary[]
  scanProgress: Record<string, ScanProgress>
  banks: Bank[]
  currentBankName: string | null
  currentPlaylistName: string | null
  previewingPath: string | null
  canPreview: boolean
  onPreview: (track: LibraryTrack) => void
  onAddToBank: (tracks: LibraryTrack[]) => void
  onAddToPlaylist: (tracks: LibraryTrack[]) => void
  onManageLibraries: () => void
  onClose: () => void
}

const MIN_WIDTH = 380
const MAX_WIDTH = 1400
const ROW_HEIGHT = 28
const OVERSCAN = 10
const ALL = '__all__'

type NavTab = 'folders' | FacetKind

interface Column {
  key: SortKey
  label: string
  width: string
  minPanel: number // hide below this panel width
  align?: 'right'
  render: (row: BrowseRow) => React.ReactNode
}

const COLUMNS: Column[] = [
  { key: 'title', label: 'Title', width: 'minmax(140px, 2fr)', minPanel: 0, render: (r) => r.track.title },
  { key: 'artist', label: 'Artist', width: 'minmax(90px, 1.2fr)', minPanel: 0, render: (r) => r.track.artist },
  { key: 'album', label: 'Album', width: 'minmax(80px, 1fr)', minPanel: 900, render: (r) => r.track.album ?? '' },
  { key: 'genre', label: 'Genre', width: 'minmax(70px, 0.8fr)', minPanel: 640, render: (r) => r.track.genre?.join(', ') ?? '' },
  { key: 'year', label: 'Year', width: '48px', minPanel: 760, align: 'right', render: (r) => r.track.year ?? '' },
  { key: 'bpm', label: 'BPM', width: '42px', minPanel: 760, align: 'right', render: (r) => r.track.bpm ?? '' },
  { key: 'duration', label: 'Time', width: '58px', minPanel: 0, align: 'right', render: (r) => (r.track.duration ? formatTime(r.track.duration).replace(/\.\d$/, '') : '') },
  { key: 'folder', label: 'Folder', width: 'minmax(80px, 1fr)', minPanel: 1100, render: (r) => r.folder }
]

const NAV_TABS: Array<{ id: NavTab; label: string }> = [
  { id: 'folders', label: 'Folders' },
  { id: 'genre', label: 'Genre' },
  { id: 'artist', label: 'Artist' },
  { id: 'album', label: 'Album' },
  { id: 'year', label: 'Year' }
]

function rowKey(r: BrowseRow): string {
  return `${r.libraryId}::${r.track.filePath}`
}

function describe(r: BrowseRow, banksFor: string[] | undefined): string {
  const t = r.track
  const tech = [
    t.codec,
    t.bitrate ? `${Math.round(t.bitrate / 1000)} kbps` : null,
    t.sampleRate ? `${(t.sampleRate / 1000).toFixed(1)} kHz` : null,
    t.channels === 1 ? 'mono' : t.channels === 2 ? 'stereo' : null
  ].filter(Boolean).join(' · ')
  return [
    t.artist ? `${t.artist} — ${t.title}` : t.title,
    t.album ? `Album: ${t.album}` : null,
    t.composer ? `Composer: ${t.composer}` : null,
    t.comment ? `Comment: ${t.comment}` : null,
    tech || null,
    banksFor?.length ? `In: ${banksFor.join(', ')}` : null,
    t.filePath
  ].filter(Boolean).join('\n')
}

const chip = (active: boolean): React.CSSProperties => ({
  padding: '3px 8px',
  fontSize: 11,
  borderRadius: 4,
  border: `1px solid ${active ? '#3b82f6' : '#334155'}`,
  background: active ? '#1e3a5f' : '#1e293b',
  color: active ? '#93c5fd' : '#94a3b8',
  cursor: 'pointer',
  whiteSpace: 'nowrap'
})

export function LibraryBrowser(props: Props) {
  const {
    width, onWidthChange, libraries, scanProgress, banks, currentBankName, currentPlaylistName,
    previewingPath, canPreview, onPreview, onAddToBank, onAddToPlaylist, onManageLibraries, onClose
  } = props

  const [libraryId, setLibraryId] = useState<string>(ALL)
  const [query, setQuery] = useState('')
  const [navTab, setNavTab] = useState<NavTab>('folders')
  const [folder, setFolder] = useState<{ libraryId: string; path: string } | null>(null)
  const [facetValue, setFacetValue] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [hideExplicit, setHideExplicit] = useState(false)
  const [onlyNotInBanks, setOnlyNotInBanks] = useState(false)
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'title', dir: 'asc' })
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<number | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(400)
  const [menu, setMenu] = useState<{ x: number; y: number; rows: BrowseRow[] } | null>(null)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const resizeStartRef = useRef<{ x: number; width: number } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const panelWidth = dragWidth ?? width
  const columns = COLUMNS.filter((c) => panelWidth >= c.minPanel)
  const gridTemplate = `26px ${columns.map((c) => c.width).join(' ')} 22px`

  // A library removed while selected falls back to "All".
  useEffect(() => {
    if (libraryId !== ALL && !libraries.some((l) => l.id === libraryId)) setLibraryId(ALL)
  }, [libraries, libraryId])

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewportHeight(el.clientHeight))
    ro.observe(el)
    setViewportHeight(el.clientHeight)
    return () => ro.disconnect()
    // The list only mounts once libraries exist (they load async), so re-run then.
  }, [libraries.length > 0])

  const bankNamesByPath = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const b of banks) {
      for (const t of b.tracks) {
        const names = map.get(t.filePath) ?? []
        if (!names.includes(b.name)) names.push(b.name)
        map.set(t.filePath, names)
      }
    }
    return map
  }, [banks])
  const inBankPaths = useMemo(() => new Set(bankNamesByPath.keys()), [bankNamesByPath])

  const scopedLibraries = useMemo(
    () => (libraryId === ALL ? libraries : libraries.filter((l) => l.id === libraryId)),
    [libraries, libraryId]
  )
  const allRows = useMemo(() => toRows(scopedLibraries), [scopedLibraries])

  // Folder scope applies before facets so the facet list reflects the folder.
  const folderRows = useMemo(
    () => (folder ? filterRows(allRows.filter((r) => r.libraryId === folder.libraryId), { folder: folder.path }) : allRows),
    [allRows, folder]
  )
  const trees = useMemo(
    () => scopedLibraries.map((lib) => ({ lib, tree: buildFolderTree(allRows.filter((r) => r.libraryId === lib.id)) })),
    [scopedLibraries, allRows]
  )
  const facetKind: FacetKind | null = navTab === 'folders' ? null : navTab
  // Facet counts reflect every other active scope (folder, search text, the
  // explicit/not-in-banks toggles) — not just the folder — so what's shown
  // while browsing Genre/Artist/etc. always matches what the search box is
  // doing, instead of showing stale full-library counts that don't line up
  // with the (query-filtered) track list once you pick one.
  const facetScopeRows = useMemo(
    () => filterRows(folderRows, { query, hideExplicit, onlyNotInBanks, inBankPaths }),
    [folderRows, query, hideExplicit, onlyNotInBanks, inBankPaths]
  )
  const facetValues = useMemo(() => (facetKind ? buildFacet(facetScopeRows, facetKind) : []), [facetScopeRows, facetKind])

  const rows = useMemo(() => {
    const filtered = filterRows(folderRows, {
      query,
      facet: facetKind && facetValue !== null ? { kind: facetKind, value: facetValue } : null,
      hideExplicit,
      onlyNotInBanks,
      inBankPaths
    })
    return sortRows(filtered, sort.key, sort.dir)
  }, [folderRows, query, facetKind, facetValue, hideExplicit, onlyNotInBanks, inBankPaths, sort])

  // Drop selection entries that filtered out, so actions never hit hidden rows.
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const visible = new Set(rows.map(rowKey))
      const next = new Set([...prev].filter((k) => visible.has(k)))
      return next.size === prev.size ? prev : next
    })
  }, [rows])

  const selectedRows = useMemo(() => rows.filter((r) => selected.has(rowKey(r))), [rows, selected])
  const scanning = Object.entries(scanProgress)

  // ---- resize (same shape as PlaylistPanel: commit on mouseup only) ----
  function handleResizeMove(e: MouseEvent) {
    const start = resizeStartRef.current
    if (!start) return
    setDragWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, start.width + (start.x - e.clientX))))
  }
  function handleResizeEnd() {
    window.removeEventListener('mousemove', handleResizeMove)
    window.removeEventListener('mouseup', handleResizeEnd)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    resizeStartRef.current = null
    setDragWidth((w) => {
      if (w !== null) onWidthChange(w)
      return null
    })
  }
  function handleResizeStart(e: React.MouseEvent) {
    e.preventDefault()
    resizeStartRef.current = { x: e.clientX, width }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', handleResizeMove)
    window.addEventListener('mouseup', handleResizeEnd)
  }

  // ---- selection ----
  function clickRow(e: React.MouseEvent, index: number) {
    const key = rowKey(rows[index])
    if (e.shiftKey && anchor !== null) {
      const [a, b] = anchor < index ? [anchor, index] : [index, anchor]
      setSelected(new Set(rows.slice(a, b + 1).map(rowKey)))
    } else if (e.ctrlKey || e.metaKey) {
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
      setAnchor(index)
    } else {
      setSelected(new Set([key]))
      setAnchor(index)
    }
  }

  function scrollIntoView(index: number) {
    const el = listRef.current
    if (!el) return
    const top = index * ROW_HEIGHT
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight
  }

  // Only ↑/↓/Enter are claimed (and stopped before App's window-level
  // hotkeys). Space/Escape deliberately fall through: they're the show's
  // stop/pause keys and must keep working while the browser has focus.
  function handleListKeyDown(e: React.KeyboardEvent) {
    if (rows.length === 0) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const current = anchor ?? -1
      const next = Math.min(rows.length - 1, Math.max(0, current + (e.key === 'ArrowDown' ? 1 : -1)))
      setSelected(new Set([rowKey(rows[next])]))
      setAnchor(next)
      scrollIntoView(next)
    } else if (e.key === 'Enter' && selectedRows.length > 0 && currentBankName) {
      e.preventDefault()
      e.stopPropagation()
      onAddToBank(selectedRows.map((r) => r.track))
    }
  }

  function rowsForAction(row: BrowseRow): BrowseRow[] {
    return selected.has(rowKey(row)) ? selectedRows : [row]
  }

  function openMenu(e: React.MouseEvent, row: BrowseRow, index: number) {
    e.preventDefault()
    if (!selected.has(rowKey(row))) {
      setSelected(new Set([rowKey(row)]))
      setAnchor(index)
    }
    setMenu({ x: e.clientX, y: e.clientY, rows: rowsForAction(row) })
  }

  function menuItems(target: BrowseRow[]): ContextMenuItem[] {
    const tracks = target.map((r) => r.track)
    const n = tracks.length > 1 ? ` (${tracks.length})` : ''
    const items: ContextMenuItem[] = []
    if (currentBankName) items.push({ label: `Add to bank "${currentBankName}"${n}`, onClick: () => onAddToBank(tracks) })
    if (currentPlaylistName) items.push({ label: `Add to playlist "${currentPlaylistName}"${n}`, onClick: () => onAddToPlaylist(tracks) })
    if (target.length === 1) {
      if (canPreview) {
        const isPreviewing = previewingPath === tracks[0].filePath
        items.push({ label: isPreviewing ? 'Stop preview' : 'Preview on monitor', onClick: () => onPreview(tracks[0]) })
      }
      items.push({ label: 'Show in folder', onClick: () => window.electronAPI.showItemInFolder(tracks[0].filePath) })
      items.push({ label: 'Copy file path', onClick: () => navigator.clipboard.writeText(tracks[0].filePath) })
    }
    return items
  }

  function handleDragStart(e: React.DragEvent, row: BrowseRow) {
    const paths = rowsForAction(row).map((r) => r.track.filePath)
    e.dataTransfer.setData(LIBRARY_DRAG_MIME, JSON.stringify(paths))
    e.dataTransfer.effectAllowed = 'copy'
  }

  function toggleSort(key: SortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'year' || key === 'bpm' ? 'desc' : 'asc' }))
  }

  function selectNavTab(tab: NavTab) {
    setNavTab(tab)
    setFacetValue(null)
  }

  // ---- virtual window ----
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN)
  const visible = rows.slice(first, last)

  function renderFolder(libId: string, node: FolderNode, depth: number, label: string): React.ReactNode {
    const id = `${libId}::${node.path}`
    const isOpen = expanded.has(id) || depth === 0
    const isActive = folder?.libraryId === libId && folder.path === node.path
    return (
      <div key={id}>
        <div
          onClick={() => setFolder(isActive ? null : { libraryId: libId, path: node.path })}
          title={node.path || label}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: `3px 6px 3px ${6 + depth * 12}px`,
            fontSize: 12,
            cursor: 'pointer',
            borderRadius: 3,
            background: isActive ? '#1e3a5f' : 'transparent',
            color: isActive ? '#e2e8f0' : depth === 0 ? '#cbd5e1' : '#94a3b8',
            fontWeight: depth === 0 ? 600 : 400
          }}
        >
          <span
            onClick={(e) => {
              if (depth === 0 || node.children.length === 0) return
              e.stopPropagation()
              setExpanded((prev) => {
                const next = new Set(prev)
                if (next.has(id)) next.delete(id)
                else next.add(id)
                return next
              })
            }}
            style={{ width: 10, color: '#475569', fontSize: 9, flexShrink: 0 }}
          >
            {node.children.length > 0 && depth > 0 ? (isOpen ? '▾' : '▸') : ''}
          </span>
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
          <span style={{ fontSize: 10, color: '#475569' }}>{node.count}</span>
        </div>
        {isOpen && node.children.map((c) => renderFolder(libId, c, depth + 1, c.name))}
      </div>
    )
  }

  return (
    <div
      data-testid="library-browser"
      style={{
        position: 'relative',
        width: panelWidth,
        background: '#0f172a',
        borderLeft: '1px solid #1e293b',
        display: 'flex',
        flexDirection: 'column',
        flexShrink: 0,
        minHeight: 0
      }}
    >
      <div
        onMouseDown={handleResizeStart}
        title="Drag to resize"
        style={{ position: 'absolute', top: 0, bottom: 0, left: -3, width: 6, cursor: 'col-resize', zIndex: 1 }}
      />

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid #1e293b' }}>
        <span style={{ fontSize: 11, fontWeight: 600, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          Library
        </span>
        <select
          value={libraryId}
          onChange={(e) => { setLibraryId(e.target.value); setFolder(null); setFacetValue(null) }}
          style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: 4, color: '#e2e8f0', fontSize: 12, padding: '3px 6px', maxWidth: 200 }}
        >
          <option value={ALL}>All libraries</option>
          {libraries.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        {scanning.length > 0 && (
          <span style={{ fontSize: 11, color: '#64748b' }}>
            Scanning… {scanning.reduce((s, [, p]) => s + p.scanned, 0)}/{scanning.reduce((s, [, p]) => s + p.total, 0)}
          </span>
        )}
        <div style={{ flex: 1 }} />
        <button onClick={onManageLibraries} title="Add, rescan, or remove library folders" style={chip(false)}>Manage…</button>
        <button
          onClick={onClose}
          title="Close library (Ctrl/Cmd+L)"
          style={{ background: 'none', border: 'none', color: '#94a3b8', fontSize: 18, lineHeight: 1, cursor: 'pointer' }}
        >
          ×
        </button>
      </div>

      {libraries.length === 0 ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, color: '#64748b', padding: 24, textAlign: 'center' }}>
          <div style={{ fontSize: 13 }}>No libraries yet</div>
          <div style={{ fontSize: 12, color: '#475569' }}>Index a folder of audio to browse it here, independent of any event set.</div>
          <button onClick={onManageLibraries} style={chip(true)}>Add a library folder…</button>
        </div>
      ) : (
        <>
          {/* Filter bar */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderBottom: '1px solid #1e293b', flexWrap: 'wrap' }}>
            <input
              placeholder="Filter title, artist, album, genre, folder…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }}
              style={{ flex: 1, minWidth: 160, background: '#1e293b', border: '1px solid #334155', borderRadius: 4, color: '#f1f5f9', padding: '5px 8px', fontSize: 12 }}
            />
            <button onClick={() => setHideExplicit((v) => !v)} style={chip(hideExplicit)} title="Hide tracks tagged or named explicit">
              Hide explicit
            </button>
            <button onClick={() => setOnlyNotInBanks((v) => !v)} style={chip(onlyNotInBanks)} title="Only show tracks not already in a bank of this event set">
              Not in banks
            </button>
          </div>

          {/* Active folder scope — shown on every nav tab (not just Folders) since
              it narrows genre/artist/album/year facets and the track list too,
              and that's otherwise easy to miss after switching tabs. */}
          {folder && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderBottom: '1px solid #1e293b', background: '#132036' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#93c5fd' }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
                </svg>
                Showing only: <strong>{folder.path || 'library root'}</strong>
              </span>
              <button onClick={() => setFolder(null)} style={{ ...chip(false), padding: '2px 6px', fontSize: 10 }} title="Clear folder filter">
                Clear
              </button>
            </div>
          )}

          <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
            {/* Navigator */}
            <div style={{ width: 180, flexShrink: 0, borderRight: '1px solid #1e293b', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, padding: 6, borderBottom: '1px solid #1e293b' }}>
                {NAV_TABS.map((t) => (
                  <button key={t.id} onClick={() => selectNavTab(t.id)} style={{ ...chip(navTab === t.id), padding: '2px 6px', fontSize: 10 }}>
                    {t.label}
                  </button>
                ))}
              </div>
              <div style={{ flex: 1, overflowY: 'auto', padding: 4 }}>
                {navTab === 'folders' ? (
                  trees.map(({ lib, tree }) => renderFolder(lib.id, tree, 0, lib.name))
                ) : (
                  <>
                    {[{ value: null as string | null, count: facetScopeRows.length }, ...facetValues].map(({ value, count }) => {
                      const active = facetValue === value
                      return (
                        <div
                          key={value ?? ALL}
                          onClick={() => setFacetValue(value)}
                          style={{
                            display: 'flex', gap: 4, padding: '3px 6px', fontSize: 12, cursor: 'pointer', borderRadius: 3,
                            background: active ? '#1e3a5f' : 'transparent',
                            color: active ? '#e2e8f0' : value === null ? '#cbd5e1' : '#94a3b8',
                            fontStyle: value === '(none)' ? 'italic' : 'normal'
                          }}
                        >
                          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{value ?? 'All'}</span>
                          <span style={{ fontSize: 10, color: '#475569' }}>{count}</span>
                        </div>
                      )
                    })}
                  </>
                )}
              </div>
            </div>

            {/* Track table */}
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              <div style={{ display: 'grid', gridTemplateColumns: gridTemplate, gap: 8, padding: '5px 10px', borderBottom: '1px solid #1e293b', fontSize: 10, fontWeight: 600, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                <span />
                {columns.map((c) => (
                  <span
                    key={c.key}
                    onClick={() => toggleSort(c.key)}
                    style={{ cursor: 'pointer', textAlign: c.align ?? 'left', color: sort.key === c.key ? '#93c5fd' : undefined, whiteSpace: 'nowrap', overflow: 'hidden' }}
                  >
                    {c.label}{sort.key === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                  </span>
                ))}
                <span />
              </div>
              <div
                ref={listRef}
                tabIndex={0}
                data-testid="library-rows"
                onKeyDown={handleListKeyDown}
                onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
                style={{ flex: 1, overflowY: 'auto', position: 'relative', outline: 'none' }}
              >
                {rows.length === 0 ? (
                  <div style={{ padding: 16, fontSize: 12, color: '#475569' }}>
                    {allRows.length === 0 ? (scanning.length > 0 ? 'Scanning…' : 'This library has no audio files.') : 'No tracks match.'}
                  </div>
                ) : (
                  <div style={{ height: rows.length * ROW_HEIGHT, position: 'relative' }}>
                    {visible.map((row, i) => {
                      const index = first + i
                      const key = rowKey(row)
                      const isSelected = selected.has(key)
                      const banksFor = bankNamesByPath.get(row.track.filePath)
                      const isPreviewing = previewingPath === row.track.filePath
                      return (
                        <div
                          key={key}
                          data-testid="library-row"
                          draggable
                          onDragStart={(e) => handleDragStart(e, row)}
                          onClick={(e) => clickRow(e, index)}
                          onDoubleClick={() => currentBankName && onAddToBank([row.track])}
                          onContextMenu={(e) => openMenu(e, row, index)}
                          title={describe(row, banksFor)}
                          style={{
                            position: 'absolute',
                            top: index * ROW_HEIGHT,
                            left: 0,
                            right: 0,
                            height: ROW_HEIGHT,
                            display: 'grid',
                            gridTemplateColumns: gridTemplate,
                            gap: 8,
                            alignItems: 'center',
                            padding: '0 10px',
                            fontSize: 12,
                            color: '#cbd5e1',
                            background: isSelected ? '#1e3a5f' : index % 2 ? '#0f172a' : '#111c33',
                            cursor: 'default',
                            userSelect: 'none'
                          }}
                        >
                          <button
                            onClick={(e) => { e.stopPropagation(); onPreview(row.track) }}
                            disabled={!canPreview}
                            title={canPreview ? (isPreviewing ? 'Stop preview' : 'Preview on monitor output') : 'Preview needs a monitor output different from the main output (Settings)'}
                            style={{
                              width: 20, height: 20, padding: 0, borderRadius: 3, fontSize: 9,
                              border: `1px solid ${isPreviewing ? '#f59e0b' : '#334155'}`,
                              background: isPreviewing ? '#78350f' : 'transparent',
                              color: canPreview ? (isPreviewing ? '#fde68a' : '#94a3b8') : '#334155',
                              cursor: canPreview ? 'pointer' : 'not-allowed'
                            }}
                          >
                            {isPreviewing ? '■' : '▶'}
                          </button>
                          {columns.map((c) => (
                            <span key={c.key} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: c.align ?? 'left', color: c.key === 'title' ? '#e2e8f0' : '#94a3b8' }}>
                              {c.key === 'title' && row.track.advisory && (
                                <span
                                  title={row.track.advisory === 'explicit' ? 'Explicit' : 'Clean'}
                                  style={{
                                    display: 'inline-block', marginRight: 5, padding: '0 3px', fontSize: 9, fontWeight: 700, borderRadius: 2, lineHeight: '13px',
                                    background: row.track.advisory === 'explicit' ? '#7f1d1d' : '#14532d',
                                    color: row.track.advisory === 'explicit' ? '#fecaca' : '#bbf7d0'
                                  }}
                                >
                                  {row.track.advisory === 'explicit' ? 'E' : 'C'}
                                </span>
                              )}
                              {c.render(row)}
                            </span>
                          ))}
                          <span
                            title={banksFor?.length ? `In: ${banksFor.join(', ')}` : undefined}
                            style={{ width: 7, height: 7, borderRadius: '50%', justifySelf: 'center', background: banksFor?.length ? '#3b82f6' : 'transparent' }}
                          />
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Footer */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderTop: '1px solid #1e293b', fontSize: 11, color: '#64748b' }}>
                <span data-testid="library-count">
                  {rows.length.toLocaleString()} {rows.length === 1 ? 'track' : 'tracks'}
                  {selectedRows.length > 0 ? ` · ${selectedRows.length} selected` : ''}
                </span>
                <div style={{ flex: 1 }} />
                {currentPlaylistName && (
                  <button
                    disabled={selectedRows.length === 0}
                    onClick={() => onAddToPlaylist(selectedRows.map((r) => r.track))}
                    style={{ ...chip(false), opacity: selectedRows.length === 0 ? 0.5 : 1 }}
                  >
                    Add to playlist
                  </button>
                )}
                <button
                  disabled={selectedRows.length === 0 || !currentBankName}
                  onClick={() => onAddToBank(selectedRows.map((r) => r.track))}
                  title={currentBankName ? `Add to "${currentBankName}" (Enter, or double-click a row)` : 'Select a bank first'}
                  style={{ ...chip(selectedRows.length > 0 && !!currentBankName), opacity: selectedRows.length === 0 || !currentBankName ? 0.5 : 1 }}
                >
                  Add to {currentBankName ? `"${currentBankName}"` : 'bank'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.rows)} onClose={() => setMenu(null)} />}
    </div>
  )
}
