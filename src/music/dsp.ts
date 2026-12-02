/**
 * 音频特征 DSP（纯函数，不碰网络和文件）。
 *
 * 输入是单声道 float32 PCM（analyze 用 ffmpeg -ac 1 -ar 22050 解出来），
 * 输出 BPM / 能量 / 动态范围 / 明亮度 / 节奏规整度。
 *
 * 设计取舍：
 * - 不做人声检测（那要人声分离模型），纯音乐判断走歌词而非音频
 * - BPM 用「谱通量起点包络 + 自相关」，古典/自由节奏会偏低，所以必须带 confidence；
 *   confidence = 主峰 / 次峰，低于 ~1.2 视为不可信
 * - 帧长 1024 / 跳 256 @11025 → 包络帧率仍是 43.07 fps，对 60–180 BPM 足够；
 *   比 22.05k/2048 快约 2–3 倍（FFT 点数少一半、样本数少一半），BPM 精度实测无损
 */

export const ANALYSIS_VERSION = 1

export interface AudioFeatures {
  durationMs: number
  /** 每分钟拍数；0 表示没测出来 */
  bpm: number
  /** 主峰 / 次峰，>1.2 才可信 */
  bpmConfidence: number
  /** 整体 RMS（0..1 量级，float32 归一化后） */
  energy: number
  /** 短时 RMS 的 p95 - p10，衡量编曲起伏 */
  dynamicRange: number
  /** 平均谱质心（Hz），越高越亮 */
  brightness: number
  /** 1 - 起点间隔的变异系数，越接近 1 越规整（电子乐接近 1） */
  onsetRegularity: number
  /** 检测到的起点个数 */
  onsets: number
}

const FRAME = 1024
const HOP = 256
const SAMPLE_RATE = 11025
export const FRAME_RATE = SAMPLE_RATE / HOP

/** 就地 radix-2 FFT，输入长度必须是 2 的幂。 */
export function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i] as number
      re[i] = re[j] as number
      re[j] = tr
      const ti = im[i] as number
      im[i] = im[j] as number
      im[j] = ti
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wRe = Math.cos(ang)
    const wIm = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let curRe = 1
      let curIm = 0
      for (let k = 0; k < len / 2; k++) {
        const aRe = re[i + k] as number
        const aIm = im[i + k] as number
        const bRe = (re[i + k + len / 2] as number) * curRe - (im[i + k + len / 2] as number) * curIm
        const bIm = (re[i + k + len / 2] as number) * curIm + (im[i + k + len / 2] as number) * curRe
        re[i + k] = aRe + bRe
        im[i + k] = aIm + bIm
        re[i + k + len / 2] = aRe - bRe
        im[i + k + len / 2] = aIm - bIm
        const nextRe = curRe * wRe - curIm * wIm
        curIm = curRe * wIm + curIm * wRe
        curRe = nextRe
      }
    }
  }
}

function percentile(sorted: Float64Array, p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))))
  return sorted[idx] as number
}

export function analyzePcm(samples: Float32Array, sampleRate = SAMPLE_RATE): AudioFeatures {
  const frameCount = Math.max(0, Math.floor((samples.length - FRAME) / HOP))
  const flux: number[] = []
  const rmsFrames: number[] = []
  const centroids: number[] = []
  let prevMag: Float64Array | null = null

  const hann = new Float64Array(FRAME)
  for (let i = 0; i < FRAME; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1))

  for (let f = 0; f < frameCount; f++) {
    const offset = f * HOP
    const re = new Float32Array(FRAME)
    const im = new Float32Array(FRAME)
    let sumSq = 0
    for (let i = 0; i < FRAME; i++) {
      const v = (samples[offset + i] as number) * (hann[i] as number)
      re[i] = v
      sumSq += v * v
    }
    rmsFrames.push(Math.sqrt(sumSq / FRAME))
    fft(re, im)

    const half = FRAME / 2
    const mag = new Float64Array(half)
    let num = 0
    let den = 0
    for (let k = 1; k < half; k++) {
      const m = Math.hypot(re[k] as number, im[k] as number)
      mag[k] = m
      num += m * ((k * sampleRate) / FRAME)
      den += m
    }
    if (den > 0) centroids.push(num / den)

    if (prevMag) {
      let s = 0
      for (let k = 1; k < half; k++) {
        const d = (mag[k] as number) - (prevMag[k] as number)
        if (d > 0) s += d
      }
      // 对数压缩：大起音不再一家独大，倍频峰被压低，自相关的峰比才拉得开
      flux.push(Math.log1p(s))
    }
    prevMag = mag
  }

  const rmsSorted = Float64Array.from(rmsFrames).sort()
  const energy = rmsFrames.length ? rmsFrames.reduce((a, b) => a + b, 0) / rmsFrames.length : 0
  const dynamicRange = Math.max(0, percentile(rmsSorted, 95) - percentile(rmsSorted, 10))
  const brightness = centroids.length ? centroids.reduce((a, b) => a + b, 0) / centroids.length : 0

  // --- BPM ---
  // 只找「自相关峰」会踩倍频错误（120 BPM 常测成 60），所以把所有峰按倍频折进 70..180
  // 再按自相关强度取最好的那个；confidence 用「最好 / 次好的另一个 BPM」。
  let bpm = 0
  let bpmConfidence = 0
  if (flux.length > 64) {
    const mean = flux.reduce((a, b) => a + b, 0) / flux.length
    const centered = Float64Array.from(flux, (v) => v - mean)
    const frameRate = sampleRate / HOP
    const minLag = Math.max(3, Math.floor((frameRate * 60) / 240))
    const maxLag = Math.min(centered.length - 2, Math.ceil((frameRate * 60) / 40))
    const ac = new Float64Array(maxLag + 2)
    for (let lag = minLag; lag <= maxLag; lag++) {
      let acc = 0
      for (let i = 0; i + lag < centered.length; i++) acc += (centered[i] as number) * (centered[i + lag] as number)
      ac[lag] = acc / (centered.length - lag)
    }
    const bestByBpm = new Map<number, number>()
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      const v = ac[lag] as number
      if (v <= 0 || v <= (ac[lag - 1] as number) || v < (ac[lag + 1] as number)) continue
      let cand = (frameRate * 60) / lag
      while (cand < 70) cand *= 2
      while (cand > 180) cand /= 2
      const key = Math.round(cand)
      if (key < 70 || key > 180) continue
      const prev = bestByBpm.get(key) ?? 0
      if (v > prev) bestByBpm.set(key, v)
    }
    const ranked = [...bestByBpm.entries()].sort((a, b) => b[1] - a[1])
    if (ranked.length > 0) {
      const [bestBpm, bestScore] = ranked[0] as [number, number]
      bpm = bestBpm
      const others = ranked.filter(([b]) => Math.abs(b - bestBpm) > 4).map(([, v]) => v).sort((a, b) => a - b)
      const median = others.length > 0 ? (others[Math.floor(others.length / 2)] as number) : 0
      bpmConfidence = median > 0 ? bestScore / median : 3
    }
  }

  // --- 起点规整度 ---
  let onsets = 0
  let onsetRegularity = 0
  if (flux.length > 8) {
    const mean = flux.reduce((a, b) => a + b, 0) / flux.length
    const sd = Math.sqrt(flux.reduce((a, b) => a + (b - mean) ** 2, 0) / flux.length)
    const threshold = mean + sd
    const peaks: number[] = []
    for (let i = 1; i < flux.length - 1; i++) {
      const v = flux[i] as number
      if (v > threshold && v > (flux[i - 1] as number) && v >= (flux[i + 1] as number)) {
        if (peaks.length === 0 || i - (peaks[peaks.length - 1] as number) > 3) peaks.push(i)
      }
    }
    onsets = peaks.length
    if (peaks.length > 3) {
      const gaps: number[] = []
      for (let i = 1; i < peaks.length; i++) gaps.push((peaks[i] as number) - (peaks[i - 1] as number))
      const gm = gaps.reduce((a, b) => a + b, 0) / gaps.length
      const gs = Math.sqrt(gaps.reduce((a, b) => a + (b - gm) ** 2, 0) / gaps.length)
      onsetRegularity = gm > 0 ? Math.max(0, 1 - gs / gm) : 0
    }
  }

  return {
    durationMs: Math.round((samples.length / sampleRate) * 1000),
    bpm: Math.round(bpm * 10) / 10,
    bpmConfidence: Math.round(bpmConfidence * 100) / 100,
    energy: Math.round(energy * 1e5) / 1e5,
    dynamicRange: Math.round(dynamicRange * 1e5) / 1e5,
    brightness: Math.round(brightness),
    onsetRegularity: Math.round(onsetRegularity * 1000) / 1000,
    onsets,
  }
}
