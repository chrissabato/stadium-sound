import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectAdvisory, getLibraryMetadata, LIBRARY_META_VERSION, scanFolder } from '../src/main/libraryScanner.ts'

function wav(seconds: number, sampleRate = 44100): Buffer {
  const n = Math.round(sampleRate * seconds)
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(sampleRate, 24); b.writeUInt32LE(sampleRate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  return b
}

test('detectAdvisory reads iTunes rtng / ITUNESADVISORY tags', () => {
  assert.equal(detectAdvisory({ iTunes: [{ id: 'rtng', value: 1 }] }, 'x', 'x.m4a'), 'explicit')
  assert.equal(detectAdvisory({ iTunes: [{ id: 'rtng', value: 2 }] }, 'x', 'x.m4a'), 'clean')
  assert.equal(detectAdvisory({ 'ID3v2.4': [{ id: 'TXXX:ITUNESADVISORY', value: '1' }] }, 'x', 'x.mp3'), 'explicit')
  assert.equal(detectAdvisory({ vorbis: [{ id: 'ITUNESADVISORY', value: '2' }] }, 'x', 'x.flac'), 'clean')
  assert.equal(detectAdvisory({ iTunes: [{ id: 'rtng', value: 0 }] }, 'x', 'x.m4a'), undefined)
})

test('detectAdvisory falls back to (Clean)/(Explicit)/[Dirty] naming', () => {
  assert.equal(detectAdvisory(undefined, 'Song (Clean)', 'a.mp3'), 'clean')
  assert.equal(detectAdvisory(undefined, 'Song', 'C:\\x\\Song [Dirty].mp3'), 'explicit')
  assert.equal(detectAdvisory(undefined, 'Song (Explicit Version)', 'a.mp3'), 'explicit')
  // "Clean" as an ordinary word isn't a marker.
  assert.equal(detectAdvisory(undefined, 'Clean Sweep', 'Clean Sweep.mp3'), undefined)
})

test('getLibraryMetadata reads format details and falls back on unreadable files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'libscan-'))
  try {
    writeFileSync(join(dir, 'tone.wav'), wav(1.5))
    const m = await getLibraryMetadata(join(dir, 'tone.wav'))
    assert.equal(m.title, 'tone')
    assert.ok(Math.abs(m.duration - 1.5) < 0.01)
    assert.equal(m.sampleRate, 44100)
    assert.equal(m.channels, 1)
    assert.equal(m.metaVersion, LIBRARY_META_VERSION)

    writeFileSync(join(dir, 'junk (Clean).mp3'), 'not audio')
    const j = await getLibraryMetadata(join(dir, 'junk (Clean).mp3'))
    assert.equal(j.title, 'junk (Clean)')
    assert.equal(j.advisory, 'clean')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scanFolder reuses unchanged cached entries and re-parses changed or stale ones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'libscan-'))
  try {
    mkdirSync(join(dir, 'sub'))
    writeFileSync(join(dir, 'a.wav'), wav(1))
    writeFileSync(join(dir, 'sub', 'b.wav'), wav(2))
    const first = await scanFolder(dir)
    assert.equal(first.length, 2)
    assert.ok(first.every((t) => typeof t.size === 'number' && typeof t.mtimeMs === 'number'))

    // Mark cached entries so reuse is observable.
    const marked = first.map((t) => ({ ...t, title: 'CACHED ' + t.title }))
    // A stale-version entry must be re-parsed even though size/mtime match.
    const bIndex = marked.findIndex((t) => t.filePath.endsWith('b.wav'))
    marked[bIndex] = { ...marked[bIndex], metaVersion: 0 }
    const second = await scanFolder(dir, undefined, marked)
    const byName = Object.fromEntries(second.map((t) => [t.filePath.split(/[\\/]/).pop(), t.title]))
    assert.deepEqual(byName, { 'a.wav': 'CACHED a', 'b.wav': 'b' })

    // Changing a file's size invalidates its cache entry.
    writeFileSync(join(dir, 'a.wav'), wav(3))
    const third = await scanFolder(dir, undefined, marked)
    assert.equal(third.find((t) => t.filePath.endsWith('a.wav'))?.title, 'a')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
