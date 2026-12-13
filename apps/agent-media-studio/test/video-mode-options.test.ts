import assert from 'node:assert/strict'
import { it } from 'vitest'
import { selectVideoMode, videoModeOptions, videoSubmitRestriction } from '../src/shared/model/video-settings'

const flash = 'bytedance/doubao-seedance-2-5-flash-261115'

function enabledModes(images: number, videos: number) {
  return videoModeOptions(flash, images, videos).filter(option => !option.reason).map(option => option.mode)
}

it('matches the Flash menu as media are added and enforces per-type caps', () => {
  assert.deepEqual(enabledModes(0, 0), ['text'])
  assert.deepEqual(enabledModes(1, 0), [
    'reference',
    'image',
    'start-end',
    'image-reference',
    'extend',
  ])
  assert.deepEqual(enabledModes(2, 0), [
    'reference',
    'start-end',
    'image-reference',
    'extend',
  ])
  assert.deepEqual(enabledModes(10, 5), ['reference', 'image-reference', 'extend'])
  assert.deepEqual(enabledModes(11, 0), [])
  assert.equal(selectVideoMode(flash, 0, 1), 'edit')
  assert.equal(selectVideoMode(flash, 1, 1), 'reference')
})

it('allows selecting continuation with an image and requires source video for submission', () => {
  assert.equal(selectVideoMode(flash, 1, 0, 'extend'), 'extend')
  assert.match(videoSubmitRestriction('extend', 0) ?? '', /源视频/)
  assert.equal(videoSubmitRestriction('extend', 1), undefined)
})
