import assert from 'node:assert/strict'
import test from 'node:test'
import { parseSspSet } from '../src/main/sspImporter.ts'

test('parses numbered pages and ignores non-page sections', () => {
  const content = [
    '[Main]',
    'CreatedBy=SportsSounds',
    '',
    '[Page1]',
    'PageName=National Anthem',
    'c1=Anthem',
    's1=C:\\music\\anthem.mp3',
    't1=01:17',
    'n1=Anthem Track'
  ].join('\n')

  const pages = parseSspSet(content)
  assert.equal(pages.length, 1)
  assert.equal(pages[0].name, 'National Anthem')
  assert.deepEqual(pages[0].tracks, [
    { label: 'Anthem', filePath: 'C:\\music\\anthem.mp3', duration: '01:17', name: 'Anthem Track' }
  ])
})

test('parses lettered page ids like PageB1 and PageQ19', () => {
  const content = [
    '[PageB1]',
    'PageName=Test',
    'c7=Rock N Rik Edit',
    's7=C:\\music\\Rock N Rik Edit.mp3',
    't7=01:34',
    'n7=Rock N Rik Edit',
    '',
    '[PageQ19]',
    'PageName=Cue',
    'c1=We Own It',
    's1=C:\\music\\We Own It.mp3',
    't1=03:48'
  ].join('\n')

  const pages = parseSspSet(content)
  assert.equal(pages.length, 2)
  // The letter prefix from the section id ("B", "Q") is prepended to the
  // page name so the distinction SSP drew isn't silently lost on import.
  assert.equal(pages[0].name, 'B - Test')
  assert.equal(pages[0].tracks.length, 1)
  assert.equal(pages[0].tracks[0].filePath, 'C:\\music\\Rock N Rik Edit.mp3')
  assert.equal(pages[1].name, 'Q - Cue')
  assert.equal(pages[1].tracks.length, 1)
  assert.equal(pages[1].tracks[0].label, 'We Own It')
})
