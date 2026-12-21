import assert from 'node:assert/strict'
import test from 'node:test'
import { buildFacet, buildFolderTree, filterRows, relativeFolder, sortRows, toRows } from '../src/renderer/src/library/browse.ts'
import type { MediaLibrary } from '../src/renderer/src/types.ts'

const lib: MediaLibrary = {
  id: 'L',
  name: 'Show Audio',
  folderPath: 'C:\\Audio\\Show',
  lastScannedAt: 1,
  tracks: [
    { filePath: 'C:\\Audio\\Show\\horn.wav', title: 'Goal Horn', artist: '', duration: 4 },
    { filePath: 'C:\\Audio\\Show\\Walkups\\Rock\\song1.mp3', title: 'Song One', artist: 'Band A', duration: 200, genre: ['Rock'], year: 2019, bpm: 128, advisory: 'explicit' },
    { filePath: 'C:\\Audio\\Show\\Walkups\\Rock\\song2.mp3', title: 'Song Two (Clean)', artist: 'Band B', duration: 180, genre: ['Rock', 'Pop'], year: 2021, advisory: 'clean' },
    { filePath: 'C:\\Audio\\Show\\Walkups\\HipHop\\song3.mp3', title: 'Song Three', artist: 'Band A', duration: 150, genre: ['Hip-Hop'], album: 'Hits' }
  ]
}
const rows = toRows([lib])

test('relativeFolder handles root, nested, case and slash differences', () => {
  assert.equal(relativeFolder('C:\\Audio\\Show', 'C:\\Audio\\Show\\a.mp3'), '')
  assert.equal(relativeFolder('C:\\Audio\\Show\\', 'c:/audio/show/X/Y/a.mp3'), 'X/Y')
  assert.equal(relativeFolder('/Users/me/Audio', '/Users/me/Audio/Walkups/a.mp3'), 'Walkups')
  assert.equal(relativeFolder('C:\\Audio\\Show', 'D:\\Elsewhere\\a.mp3'), '')
  assert.equal(relativeFolder('C:\\Audio\\Show', 'C:\\Audio\\Showcase\\a.mp3'), '')
})

test('buildFolderTree nests folders with recursive counts', () => {
  const tree = buildFolderTree(rows)
  assert.equal(tree.count, 4)
  assert.deepEqual(tree.children.map((c) => c.name), ['Walkups'])
  const walkups = tree.children[0]
  assert.equal(walkups.count, 3)
  assert.deepEqual(walkups.children.map((c) => [c.name, c.path, c.count]), [['HipHop', 'Walkups/HipHop', 1], ['Rock', 'Walkups/Rock', 2]])
})

test('buildFacet counts multi-valued genres and puts (none) last', () => {
  assert.deepEqual(buildFacet(rows, 'genre'), [
    { value: 'Hip-Hop', count: 1 }, { value: 'Pop', count: 1 }, { value: 'Rock', count: 2 }, { value: '(none)', count: 1 }
  ])
  assert.deepEqual(buildFacet(rows, 'year').map((f) => f.value), ['2021', '2019', '(none)'])
})

test('filterRows combines folder subtree, facet, explicit, in-bank and multi-term query', () => {
  const titles = (f: Parameters<typeof filterRows>[1]) => filterRows(rows, f).map((r) => r.track.title)
  assert.deepEqual(titles({ folder: 'Walkups' }), ['Song One', 'Song Two (Clean)', 'Song Three'])
  assert.deepEqual(titles({ folder: 'Walkups/Rock' }), ['Song One', 'Song Two (Clean)'])
  assert.deepEqual(titles({ folder: '' }).length, 4)
  assert.deepEqual(titles({ facet: { kind: 'genre', value: 'Rock' }, hideExplicit: true }), ['Song Two (Clean)'])
  assert.deepEqual(titles({ facet: { kind: 'genre', value: '(none)' } }), ['Goal Horn'])
  assert.deepEqual(titles({ query: 'band a hits' }), ['Song Three'])
  assert.deepEqual(titles({ query: 'rock 2021' }), ['Song Two (Clean)'])
  assert.deepEqual(titles({ onlyNotInBanks: true, inBankPaths: new Set([lib.tracks[0].filePath]) }).length, 3)
})

test('sortRows sorts numerically, sinks missing values, and reverses', () => {
  assert.deepEqual(sortRows(rows, 'bpm', 'asc').map((r) => r.track.bpm), [128, undefined, undefined, undefined])
  assert.deepEqual(sortRows(rows, 'bpm', 'desc').map((r) => r.track.bpm), [128, undefined, undefined, undefined])
  assert.deepEqual(sortRows(rows, 'duration', 'desc').map((r) => r.track.duration), [200, 180, 150, 4])
  assert.deepEqual(sortRows(rows, 'year', 'asc').map((r) => r.track.year), [2019, 2021, undefined, undefined])
})
