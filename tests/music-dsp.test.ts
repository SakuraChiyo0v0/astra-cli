import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzePcm, fft, FRAME_RATE } from './legacy/music/dsp.ts'

function clickTrack(bpm: number, seconds: number, rate = 11025): Float32Array {
  const n = Math.floor(seconds * rate)
  const out = new Float32Array(n)
  const period = Math.max(1, Math.round((60 / bpm) * rate))
  for (let i = 0; i < n; i += period) {
    for (let k = 0; k < 200 && i + k < n; k++) {
      out[i + k] = Math.sin((2 * Math.PI * 1000 * k) / rate) * Math.exp(-k / 40) * 0.8
    }
  }
  return out
}

test('fft: 直流分量落在第 0 个 bin', () => {
  const re = new Float32Array(8).fill(1)
  const im = new Float32Array(8)
  fft(re, im)
  assert.ok(Math.abs((re[0] as number) - 8) < 1e-4)
})

test('BPM: 120 BPM 的节拍序列能测出 120±2', () => {
  const f = analyzePcm(clickTrack(120, 12), 11025)
  assert.ok(Math.abs(f.bpm - 120) <= 2, `bpm=${f.bpm}`)
  assert.ok(f.bpmConfidence > 1.2, `confidence=${f.bpmConfidence}`)
  assert.ok(f.energy > 0)
})

test('BPM: 90 BPM 也能测出来', () => {
  const f = analyzePcm(clickTrack(90, 12), 11025)
  assert.ok(Math.abs(f.bpm - 90) <= 2, `bpm=${f.bpm}`)
})

test('静音：能量为 0，不该编出 BPM', () => {
  const f = analyzePcm(new Float32Array(22050 * 3))
  assert.equal(f.energy, 0)
  assert.equal(f.bpm, 0)
})

test('包络帧率与 22.05k/512 一致', () => {
  assert.ok(Math.abs(FRAME_RATE - 11025 / 256) < 1e-9)
})
