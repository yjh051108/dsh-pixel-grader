/**
 * dsh-pixel-grader — 像素分级引擎（零多模态依赖）。
 * 思路：ffmpeg 抽帧为小尺寸 rawvideo(rgb24) → 纯 JS 像素统计 →
 *       分级标签（曝光/色彩/细节）+ ASCII 渲染 + 启发式场景推断。
 * 输出全部为结构化文本，供纯文本模型"读图"。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { homedir, tmpdir } from 'node:os'

const EXE = process.platform === 'win32' ? '.exe' : ''

// ───────────────────────── 二进制探测（对齐 clip-forge 惯例） ─────────────────────────

export interface BinInfo {
  ffmpeg: string | null
  ffprobe: string | null
  ver: string | null
  tesseract: string | null
  tessLangs: string[]
}

function toolRoots(): string[] {
  const roots: string[] = []
  if (process.env.DSH_CLIP_TOOLS) roots.push(process.env.DSH_CLIP_TOOLS)
  if (process.platform === 'win32') roots.push('C:\\clip-tools')
  if (process.env.DSH_HOME) roots.push(join(process.env.DSH_HOME, 'clip-tools'))
  roots.push(join(homedir(), '.dsh', 'clip-tools'))
  return roots
}

function runProbe(bin: string, args: string[]): { ok: boolean; out: string } {
  try {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 10000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
    if (r.error) return { ok: false, out: '' }
    return { ok: true, out: ((r.stdout ?? '') + '\n' + (r.stderr ?? '')).trim() }
  } catch { return { ok: false, out: '' } }
}

function ffCandidates(name: string): string[] {
  const out: string[] = []
  for (const r of toolRoots()) out.push(join(r, 'ffmpeg/bin', name + EXE), join(r, 'ffmpeg', name + EXE))
  for (const r of toolRoots()) {
    const top = join(r, 'ffmpeg')
    try {
      for (const d of readdirSync(top)) {
        const p = join(top, d)
        try { if (statSync(p).isDirectory()) out.push(join(p, 'bin', name + EXE), join(p, name + EXE)) } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }
  out.push(name)
  return out
}

let cachedBin: BinInfo | null = null

function tessCandidates(name: string): string[] {
  const out: string[] = []
  for (const r of toolRoots()) out.push(join(r, 'tesseract', name + EXE), join(r, 'tesseract/bin', name + EXE))
  out.push(name)
  return out
}

function tessLangsOf(bin: string): string[] {
  const dir = join(dirname(bin), 'tessdata')
  try {
    return readdirSync(dir)
      .filter(f => f.endsWith('.traineddata'))
      .map(f => f.replace(/\.traineddata$/, ''))
      .sort()
  } catch { return [] }
}

export function binInfo(): BinInfo {
  if (cachedBin) return cachedBin
  const info: BinInfo = { ffmpeg: null, ffprobe: null, ver: null, tesseract: null, tessLangs: [] }
  for (const cand of ffCandidates('ffmpeg')) {
    const p = runProbe(cand, ['-version'])
    if (p.ok && /ffmpeg version/i.test(p.out)) { info.ffmpeg = cand; info.ver = p.out.split('\n')[0] ?? null; break }
  }
  if (info.ffmpeg) {
    const sibling = join(dirname(info.ffmpeg), 'ffprobe' + EXE)
    if (existsSync(sibling)) info.ffprobe = sibling
  }
  if (!info.ffprobe) {
    for (const cand of ffCandidates('ffprobe')) {
      const p = runProbe(cand, ['-version'])
      if (p.ok && /ffprobe version/i.test(p.out)) { info.ffprobe = cand; break }
    }
  }
  for (const cand of tessCandidates('tesseract')) {
    const p = runProbe(cand, ['--version'])
    if (p.ok && /tesseract/i.test(p.out)) {
      info.tesseract = cand
      info.tessLangs = tessLangsOf(cand)
      break
    }
  }
  cachedBin = info
  return info
}

// ───────────────────────── 进程执行 ─────────────────────────

/** 文本安全执行 */
export function run(bin: string, args: string[], timeoutMs = 60000): { ok: boolean; out: string } {
  try {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    if (r.error) return { ok: false, out: String(r.error) }
    if (r.status !== 0) return { ok: false, out: String(r.stderr || 'exit ' + r.status) }
    return { ok: true, out: String(r.stdout || '') }
  } catch (e) { return { ok: false, out: String(e) } }
}

/** 二进制安全执行（rawvideo 采样用） */
export function runBuffer(bin: string, args: string[], timeoutMs = 120000): { ok: boolean; data: Buffer; err: string } {
  try {
    const r = spawnSync(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 * 1024 })
    if (r.error) return { ok: false, data: Buffer.alloc(0), err: String(r.error) }
    if (r.status !== 0) return { ok: false, data: Buffer.alloc(0), err: String(r.stderr || 'exit ' + r.status) }
    return { ok: true, data: r.stdout, err: '' }
  } catch (e) { return { ok: false, data: Buffer.alloc(0), err: String(e) } }
}

// ───────────────────────── 时间/路径小工具 ─────────────────────────

export function parseTime(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null
  const s = String(v).trim()
  const m = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?(?:[.,](\d+))?$/)
  if (m) {
    const hasH = m[3] !== undefined
    const hh = hasH ? parseInt(m[1], 10) : 0
    const mm = hasH ? parseInt(m[2], 10) : parseInt(m[1], 10)
    const ss = hasH ? parseInt(m[3], 10) : parseInt(m[2], 10)
    const frac = m[4] ? parseFloat('0.' + m[4]) : 0
    return hh * 3600 + mm * 60 + ss + frac
  }
  const n = Number(s)
  return isFinite(n) && n >= 0 ? n : null
}

export function fmtTime(t: number): string {
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60)
  const f = Math.round((t - Math.floor(t)) * 10)
  const base = (h > 0 ? h + ':' : '') + String(m).padStart(h > 0 ? 2 : 1, '0') + ':' + String(s).padStart(2, '0')
  return f > 0 ? base + '.' + f : base
}

export interface ProbeInfo {
  duration: number | null
  width: number | null
  height: number | null
  fps: number | null
}

export function probe(bin: string, input: string): ProbeInfo | null {
  const r = run(bin, ['-v', 'error', '-show_entries', 'format=duration:stream=width,height,r_frame_rate', '-of', 'json', input], 30000)
  if (!r.ok || !r.out.trim()) return null
  try {
    const j = JSON.parse(r.out) as {
      format?: { duration?: string }
      streams?: Array<{ width?: number; height?: number; r_frame_rate?: string }>
    }
    const vs = (j.streams ?? []).find(s => s.width !== undefined && s.height !== undefined)
    let fps: number | null = null
    const fr = vs?.r_frame_rate
    if (fr && fr.includes('/')) {
      const [a, b] = fr.split('/').map(Number)
      if (a && b) fps = a / b
    }
    return {
      duration: j.format?.duration ? parseFloat(j.format.duration) : null,
      width: vs?.width ?? null,
      height: vs?.height ?? null,
      fps,
    }
  } catch { return null }
}

// ───────────────────────── 抽帧 ─────────────────────────

export interface RawFrame { w: number; h: number; data: Buffer }

const QUIET = ['-hide_banner', '-loglevel', 'error']

/** 抽一帧为 rgb24 raw（宽固定，高按宽高比取偶） */
export function grabFrame(bin: string, input: string, t: number | null, width: number): { ok: boolean; frame?: RawFrame; err?: string } {
  const args = [...QUIET]
  if (t !== null && t > 0) args.push('-ss', String(t))
  args.push('-i', input, '-frames:v', '1', '-vf', 'scale=' + width + ':-2', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-')
  const r = runBuffer(bin, args)
  if (!r.ok) return { ok: false, err: r.err }
  if (r.data.length < width * 3) return { ok: false, err: '帧数据过短（' + r.data.length + 'B），素材可能无视频流' }
  const h = Math.floor(r.data.length / (width * 3))
  return { ok: true, frame: { w: width, h, data: r.data.subarray(0, width * h * 3) } }
}

/** 抽一帧并做边缘检测（gray 单通道，edgedetect 后像素值≈边缘强度） */
export function grabEdge(bin: string, input: string, t: number | null, width: number): { ok: boolean; frame?: RawFrame; err?: string } {
  const args = [...QUIET]
  if (t !== null && t > 0) args.push('-ss', String(t))
  args.push('-i', input, '-frames:v', '1', '-vf', 'scale=' + width + ':-2,format=gray,edgedetect=low=0.08:high=0.2', '-f', 'rawvideo', '-pix_fmt', 'gray', '-')
  const r = runBuffer(bin, args)
  if (!r.ok) return { ok: false, err: r.err }
  if (r.data.length < width) return { ok: false, err: '边缘帧过短' }
  const h = Math.floor(r.data.length / width)
  return { ok: true, frame: { w: width, h, data: r.data.subarray(0, width * h) } }
}

// ───────────────────────── 像素统计 ─────────────────────────

function hueOf(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const d = max - min
  if (d === 0) return 0
  let h: number
  if (max === r) h = ((g - b) / d) % 6
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  h *= 60
  return h < 0 ? h + 360 : h
}

function satOf(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  return max === 0 ? 0 : (max - min) / max
}

const HUE_LABELS: Array<[number, number, string]> = [
  [345, 360, '红'], [15, 45, '橙'], [45, 70, '黄'], [70, 160, '绿'],
  [160, 195, '青'], [195, 245, '蓝'], [245, 285, '紫'], [285, 345, '品'],
]

export function hueLabel(h: number): string {
  for (const [a, b, lab] of HUE_LABELS) if (h >= a && h < b) return lab
  return '红'
}

export interface CellInfo { y: number; hue: number; sat: number }

export interface FrameAnalysis {
  w: number; h: number
  mean: number; stdev: number
  blackPct: number; whitePct: number
  hist: number[]
  rMean: number; gMean: number; bMean: number
  satMean: number
  hueMode: { hue: number; label: string; share: number }
  warmth: number
  skyPct: number; greenPct: number; skinPct: number; bluePct: number
  edgeDensity: number
  localContrast: number
  grid: CellInfo[]
  gridCols: number; gridRows: number
  topMean: number; topWarmShare: number
}

/** 单帧完整分析（O(w*h)，毫秒级） */
export function analyzeFrame(frame: RawFrame, gridCols = 4, gridRows = 3): FrameAnalysis {
  const { w, h, data } = frame
  const n = w * h
  let sum = 0, sum2 = 0, black = 0, white = 0
  let rSum = 0, gSum = 0, bSum = 0, satSum = 0
  const hist = new Array<number>(10).fill(0)
  const hueW = new Array<number>(12).fill(0) // 色相 12 桶加权（s*y 权重）
  let sky = 0, green = 0, skin = 0, blue = 0
  let topSum = 0, topN = 0, topWarm = 0
  const topThird = Math.floor(h / 3)
  // 局部对比度：8×8 块内 min-max
  const BS = 8
  let lcSum = 0, lcN = 0

  const grid = new Array<CellInfo>(gridCols * gridRows).fill({ y: 0, hue: 0, sat: 0 })
  const gSumArr = new Array<number>(grid.length).fill(0)
  const gNArr = new Array<number>(grid.length).fill(0)
  const gHueArr = new Array<number>(grid.length).fill(0)
  const gSatArr = new Array<number>(grid.length).fill(0)

  for (let y = 0; y < h; y++) {
    const row = y * w * 3
    for (let x = 0; x < w; x++) {
      const i = row + x * 3
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const Y = 0.299 * r + 0.587 * g + 0.114 * b
      sum += Y; sum2 += Y * Y
      if (Y < 16) black++
      if (Y > 239) white++
      rSum += r; gSum += g; bSum += b
      const hh = hueOf(r, g, b)
      const ss = satOf(r, g, b)
      satSum += ss
      const idx = Math.min(9, Math.floor(Y / 25.6))
      hist[idx]++
      const wgt = ss * (Y / 255)
      hueW[Math.min(11, Math.floor(hh / 30))] += wgt
      // 区域占比
      if (hh >= 190 && hh < 260 && Y > 100) sky++
      if (hh >= 70 && hh < 160 && ss > 0.22 && Y > 60) green++
      if (hh >= 12 && hh < 42 && ss > 0.22 && ss < 0.85 && Y > 60 && Y < 235) skin++
      if (hh >= 195 && hh < 255 && Y > 80) blue++
      if (y < topThird) {
        topSum += Y; topN++
        if (hh >= 10 && hh < 70) topWarm++
      }
      // 网格
      const gx = Math.min(gridCols - 1, Math.floor(x * gridCols / w))
      const gy = Math.min(gridRows - 1, Math.floor(y * gridRows / h))
      const gi = gy * gridCols + gx
      gSumArr[gi] += Y; gNArr[gi]++; gHueArr[gi] += hh; gSatArr[gi] += ss
    }
    // 局部对比（行尾处理 8×8 块）
    if ((y + 1) % BS === 0) {
      for (let bx = 0; bx < w; bx += BS) {
        let mn = 255, mx = 0
        for (let yy = y - BS + 1; yy <= y; yy++) {
          const rr = yy * w * 3 + bx * 3
          for (let xx = 0; xx < BS && bx + xx < w; xx++) {
            const Y = 0.299 * data[rr + xx * 3] + 0.587 * data[rr + xx * 3 + 1] + 0.114 * data[rr + xx * 3 + 2]
            if (Y < mn) mn = Y
            if (Y > mx) mx = Y
          }
        }
        lcSum += mx - mn; lcN++
      }
    }
  }

  const mean = sum / n
  const variance = Math.max(0, sum2 / n - mean * mean)
  for (let i = 0; i < grid.length; i++) {
    const gN = gNArr[i] || 1
    grid[i] = { y: gSumArr[i] / gN, hue: gHueArr[i] / gN, sat: gSatArr[i] / gN }
  }
  let modeIdx = 0
  for (let i = 1; i < 12; i++) if (hueW[i] > hueW[modeIdx]) modeIdx = i
  const hueTotal = hueW.reduce((a, b) => a + b, 0)
  const hueModeHue = modeIdx * 30 + 15

  return {
    w, h,
    mean,
    stdev: Math.sqrt(variance),
    blackPct: black / n,
    whitePct: white / n,
    hist: hist.map(c => c / n),
    rMean: rSum / n, gMean: gSum / n, bMean: bSum / n,
    satMean: satSum / n,
    hueMode: { hue: hueModeHue, label: hueLabel(hueModeHue), share: hueTotal > 0 ? hueW[modeIdx] / hueTotal : 0 },
    warmth: Math.max(bSum / n, 1) > 0 ? (rSum / n) / Math.max(bSum / n, 1) : 1,
    skyPct: sky / n,
    greenPct: green / n,
    skinPct: skin / n,
    bluePct: blue / n,
    edgeDensity: 0,
    localContrast: lcN > 0 ? lcSum / lcN : 0,
    grid, gridCols, gridRows,
    topMean: topN > 0 ? topSum / topN : 0,
    topWarmShare: topN > 0 ? topWarm / topN : 0,
  }
}

/** 给边缘帧计算密度（0..1） */
export function edgeDensityOf(frame: RawFrame, threshold = 60): number {
  const { w, h, data } = frame
  const n = w * h
  let strong = 0
  for (let i = 0; i < n; i++) if (data[i] > threshold) strong++
  return strong / n
}

// ───────────────────────── ASCII 渲染 ─────────────────────────

const RAMP = ' .:-=+*#%@' // 10 级亮度字符（空格=最暗，@=最亮）

export type Pooling = 'mean' | 'min' | 'max'

/**
 * 块内采样聚合。mean=均值（照片平滑）；min=块内最暗（浅底暗线/线稿保留细线）；
 * max=块内最亮（深底亮线/发光体保留）。auto 由 tools 层按黑白切占比启发式选择。
 */
function poolBlock(frame: RawFrame, rx: number, ry: number, cols: number, rows: number, mode: Pooling): { r: number; g: number; b: number } {
  const { w, h, data } = frame
  const x0 = Math.floor(rx * w / cols), x1 = Math.max(x0 + 1, Math.floor((rx + 1) * w / cols))
  const y0 = Math.floor(ry * h / rows), y1 = Math.max(y0 + 1, Math.floor((ry + 1) * h / rows))
  if (mode === 'mean') {
    let r = 0, g = 0, b = 0, n = 0
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 3
        r += data[i]; g += data[i + 1]; b += data[i + 2]; n++
      }
    }
    return { r: r / n, g: g / n, b: b / n }
  }
  // min/max：按感知亮度选代表像素（线条/高光保留）
  let best = { r: 0, g: 0, b: 0 }
  let bestY = mode === 'min' ? 256 : -1
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 3
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const Y = 0.299 * r + 0.587 * g + 0.114 * b
      if ((mode === 'min' && Y < bestY) || (mode === 'max' && Y > bestY)) {
        bestY = Y; best = { r, g, b }
      }
    }
  }
  return best
}

/** 亮度字符画（pooling: mean 默认；min 适合浅底细线图标/线稿；max 适合深底亮线/发光） */
export function asciiBright(frame: RawFrame, cols = 64, mode: Pooling = 'mean'): string[] {
  const rows = Math.max(6, Math.round(cols * frame.h / frame.w * 0.5))
  const out: string[] = []
  for (let ry = 0; ry < rows; ry++) {
    let line = ''
    for (let rx = 0; rx < cols; rx++) {
      const px = poolBlock(frame, rx, ry, cols, rows, mode)
      const y = 0.299 * px.r + 0.587 * px.g + 0.114 * px.b
      line += RAMP[Math.min(9, Math.floor(y / 25.6))]
    }
    out.push(line)
  }
  return out
}

/** 色相字符画：大写=亮色相，小写=深色相；+/-=灰；#=白；空格=黑 */
export function asciiHue(frame: RawFrame, cols = 64, mode: Pooling = 'mean'): string[] {
  const rows = Math.max(6, Math.round(cols * frame.h / frame.w * 0.5))
  const out: string[] = []
  for (let ry = 0; ry < rows; ry++) {
    let line = ''
    for (let rx = 0; rx < cols; rx++) {
      const px = poolBlock(frame, rx, ry, cols, rows, mode)
      const r = px.r, g = px.g, b = px.b
      const Y = 0.299 * r + 0.587 * g + 0.114 * b
      let c: string
      if (Y < 24) c = ' '
      else if (Y > 232) c = '#'
      else {
        const ss = satOf(r, g, b)
        if (ss < 0.12) c = Y > 128 ? '+' : '-'
        else c = hueLabel(hueOf(r, g, b)).charAt(0)
      }
      if (c !== ' ' && c !== '#' && c !== '+' && c !== '-' && Y < 128) c = c.toLowerCase()
      line += c
    }
    out.push(line)
  }
  return out
}

// ───────────────────────── 分级 ─────────────────────────

export interface Grades {
  exposure: { level: number; label: string }
  saturation: { level: number; label: string }
  detail: { level: number; label: string }
  warmth: { label: string }
}

export function grade(a: FrameAnalysis): Grades {
  let expLevel: number, expLabel: string
  const m = a.mean
  if (m < 40) { expLevel = 0; expLabel = '严重欠曝' }
  else if (m < 80) { expLevel = 1; expLabel = '偏暗' }
  else if (m < 160) { expLevel = 2; expLabel = '适中' }
  else if (m < 210) { expLevel = 3; expLabel = '明亮' }
  else { expLevel = 4; expLabel = '过曝' }
  if (a.whitePct > 0.15) { expLevel = 4; expLabel = '过曝' }
  else if (a.blackPct > 0.3 && m < 110 && expLevel < 2) { expLevel = 1; expLabel = '偏暗' }

  const s = a.satMean
  let satLevel: number, satLabel: string
  if (s < 0.1) { satLevel = 0; satLabel = '灰阶' }
  else if (s < 0.28) { satLevel = 1; satLabel = '柔和' }
  else if (s < 0.5) { satLevel = 2; satLabel = '中等' }
  else if (s < 0.7) { satLevel = 3; satLabel = '鲜艳' }
  else { satLevel = 4; satLabel = '高饱和' }

  const e = a.edgeDensity
  let detLevel: number, detLabel: string
  if (e < 0.02) { detLevel = 0; detLabel = '低（模糊/纯色）' }
  else if (e < 0.06) { detLevel = 1; detLabel = '中（平淡）' }
  else if (e < 0.15) { detLevel = 2; detLabel = '高（清晰）' }
  else { detLevel = 3; detLabel = '极高（密集纹理）' }

  const w = a.warmth
  const warmth = w > 1.15 ? '暖' : w < 0.87 ? '冷' : '中性'

  return {
    exposure: { level: expLevel, label: expLabel },
    saturation: { level: satLevel, label: satLabel },
    detail: { level: detLevel, label: detLabel },
    warmth: { label: warmth },
  }
}

// ───────────────────────── 场景推断（启发式规则） ─────────────────────────

export interface Guess { text: string; basis: string; conf: '高' | '中' | '低' }

export function guessScene(a: FrameAnalysis): Guess[] {
  const g: Guess[] = []
  const pct = (v: number) => Math.round(v * 100)
  if (a.skyPct >= 0.08 && a.topMean > 110) {
    g.push({ text: '户外白天（天空可见）', basis: '天空区 ' + pct(a.skyPct) + '%，顶部亮度 ' + Math.round(a.topMean) + '，顶部主色相 ' + Math.round(a.grid[0]?.hue ?? 0) + '°', conf: a.skyPct > 0.2 ? '高' : '中' })
  }
  if (a.mean < 60 && a.blackPct > 0.25) {
    g.push({ text: '夜景/暗场', basis: '平均亮度 ' + Math.round(a.mean) + '，纯黑区 ' + pct(a.blackPct) + '%', conf: '高' })
  }
  if (a.whitePct > 0.15 || a.mean > 225) {
    g.push({ text: '高亮/过曝（强光或高调画面）', basis: '纯白区 ' + pct(a.whitePct) + '%，平均亮度 ' + Math.round(a.mean), conf: '高' })
  }
  if (a.greenPct > 0.15) {
    g.push({ text: '自然/植被场景', basis: '绿色区 ' + pct(a.greenPct) + '%', conf: a.greenPct > 0.3 ? '高' : '中' })
  }
  if (a.skinPct > 0.04) {
    if (a.mean > 60) {
      g.push({ text: '人像/人物特写（肤色区明显）', basis: '肤色区 ' + pct(a.skinPct) + '%，亮度 ' + Math.round(a.mean), conf: a.skinPct > 0.1 ? '高' : '中' })
    } else {
      g.push({ text: '暖色光源/灯光（暗场中的暖色区域，可能是灯光/火焰）', basis: '暖色区 ' + pct(a.skinPct) + '%，画面亮度 ' + Math.round(a.mean), conf: '中' })
    }
  } else if (a.skinPct > 0.02) {
    g.push({ text: '可能含人物', basis: '肤色区 ' + pct(a.skinPct) + '%', conf: '低' })
  }
  if (a.warmth > 1.2 && a.topWarmShare > 0.3) {
    g.push({ text: '暖调/日落氛围', basis: '色温 ' + a.warmth.toFixed(2) + '，顶部暖色占比 ' + pct(a.topWarmShare) + '%', conf: '中' })
  }
  if (a.satMean < 0.18 && a.edgeDensity < 0.04) {
    g.push({ text: '柔和/阴天/雾感（低饱和低细节）', basis: '饱和度 ' + a.satMean.toFixed(2) + '，边缘密度 ' + pct(a.edgeDensity) + '%', conf: '中' })
  }
  if (a.edgeDensity > 0.1 && a.satMean < 0.25 && a.localContrast > 60) {
    g.push({ text: '屏幕/文字/UI/海报（高对比密集线条）', basis: '边缘密度 ' + pct(a.edgeDensity) + '%，局部对比 ' + Math.round(a.localContrast), conf: '中' })
  }
  if (a.warmth > 1.1 && a.skyPct < 0.03 && a.mean >= 60 && a.mean < 190) {
    g.push({ text: '室内/人工暖光', basis: '色温 ' + a.warmth.toFixed(2) + '，无天空区，亮度 ' + Math.round(a.mean), conf: '低' })
  }
  if (a.bluePct > 0.25) {
    g.push({ text: '水面/大片蓝色（天空或海洋）', basis: '蓝色区 ' + pct(a.bluePct) + '%', conf: '中' })
  }
  if (a.mean < 90 && a.localContrast > 50) {
    g.push({ text: '暗环境聚光主体（高对比）', basis: '亮度 ' + Math.round(a.mean) + '，局部对比 ' + Math.round(a.localContrast), conf: '中' })
  }
  if (a.stdev < 28 && a.mean >= 60 && a.mean < 200) {
    g.push({ text: '平光/低对比画面', basis: '亮度 σ ' + Math.round(a.stdev), conf: '低' })
  }
  // 线稿/图标特征：极端浅底或深底 + 低饱和 → 提示用 min/max 采样看线条
  if (a.whitePct > 0.5 && a.satMean < 0.15 && a.edgeDensity < 0.1) {
    g.push({ text: '疑似线稿/图标/印章（浅底深色线条）', basis: '纯白区 ' + pct(a.whitePct) + '%，低饱和', conf: '中' })
  } else if (a.blackPct > 0.5 && a.satMean < 0.15 && a.edgeDensity < 0.1) {
    g.push({ text: '疑似深底图形/发光标（深底亮色线条）', basis: '纯黑区 ' + pct(a.blackPct) + '%，低饱和', conf: '中' })
  }
  return g.slice(0, 5)
}

/** 布局速读：顶/中/底三带亮度结构 */
export function layoutLine(a: FrameAnalysis): string {
  const r = a.gridRows, c = a.gridCols
  const band = (y: number) => {
    const cells = a.grid.slice(y * c, (y + 1) * c)
    const m = cells.reduce((s, cell) => s + cell.y, 0) / cells.length
    return m > 180 ? '亮' : m > 110 ? '中亮' : m > 60 ? '中暗' : '暗'
  }
  const top = band(0)
  const mid = r > 2 ? band(Math.floor(r / 2)) : '—'
  const bot = band(r - 1)
  const topHue = Math.round(a.grid[0]?.hue ?? 0)
  const topLab = a.grid[0] ? hueLabel(a.grid[0].hue) : '—'
  let s = '上' + top
  if (top === '亮' || top === '中亮') s += '偏' + topLab + '（' + topHue + '°）'
  if (mid !== '—') s += '，中' + mid
  s += '，下' + bot
  // 中心 vs 边缘对比
  const cy = Math.floor(r / 2), cx = Math.floor(c / 2)
  const center = a.grid[cy * c + cx]?.y ?? 0
  const corner = ((a.grid[0]?.y ?? 0) + (a.grid[c - 1]?.y ?? 0) + (a.grid[(r - 1) * c]?.y ?? 0) + (a.grid[r * c - 1]?.y ?? 0)) / 4
  if (center - corner > 50) s += '；中央明显亮于四周（聚光主体感）'
  else if (corner - center > 50) s += '；四周亮于中央（暗角/居中暗部）'
  return s
}

// ───────────────────────── 视频扫描 ─────────────────────────

export interface ScanSample {
  t: number
  mean: number
  hueLabel: string
  expLabel: string
  satLabel: string
  guess: string
  change: boolean
  changeMag: number
}

/** 一次 ffmpeg 抽多帧（fps=1/step），逐帧轻量分析 */
export function scanVideo(
  bin: string, input: string, step: number, start: number, end: number | null, max: number,
): { ok: boolean; samples: ScanSample[]; err?: string } {
  const args = [...QUIET]
  if (start > 0) args.push('-ss', String(start))
  args.push('-i', input)
  const dur = end !== null ? end - start : null
  if (dur !== null && dur > 0) args.push('-t', String(dur))
  args.push('-vf', 'fps=1/' + step + ',scale=64:-2', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-')
  const r = runBuffer(bin, args)
  if (!r.ok) return { ok: false, samples: [], err: r.err }
  const w = 64
  // 先预抽一帧确定单帧高（raw 流不含尺寸元信息，多帧总长不能直接当单帧高）
  const p1 = grabFrame(bin, input, start > 0 ? start : null, w)
  if (!p1.ok || !p1.frame) return { ok: false, samples: [], err: p1.err ?? '预抽帧失败' }
  const h = p1.frame.h
  const per = w * h * 3
  if (per <= 0) return { ok: false, samples: [], err: '未采到帧' }
  const frames = Math.floor(r.data.length / per)
  const samples: ScanSample[] = []
  for (let f = 0; f < frames && (max <= 0 || samples.length < max); f++) {
    const off = f * w * h * 3
    const frame: RawFrame = { w, h, data: r.data.subarray(off, off + w * h * 3) }
    const a = analyzeFrame(frame, 4, 3)
    const g = grade(a)
    const guesses = guessScene(a)
    const t = start + f * step
    const prev = samples[samples.length - 1]
    let change = false, changeMag = 0
    if (prev) {
      changeMag = Math.abs(a.mean - prev.mean)
      if (changeMag > 25) change = true
    }
    samples.push({
      t,
      mean: a.mean,
      hueLabel: a.hueMode.label,
      expLabel: g.exposure.label,
      satLabel: g.saturation.label,
      guess: guesses[0]?.text ?? '',
      change, changeMag,
    })
  }
  return { ok: true, samples }
}

// ───────────────────────── 帧对比 ─────────────────────────

export interface CompareResult {
  sim: number
  meanDiff: number
  colorDiff: number
  gridDiff: number
  a: FrameAnalysis
  b: FrameAnalysis
  conclusion: string
}

export function compareFrames(
  bin: string, inputA: string, tA: number | null, inputB: string, tB: number | null, width: number,
): { ok: boolean; result?: CompareResult; err?: string } {
  const fa = grabFrame(bin, inputA, tA, width)
  if (!fa.ok) return { ok: false, err: 'A 帧失败：' + fa.err }
  const fb = grabFrame(bin, inputB, tB, width)
  if (!fb.ok) return { ok: false, err: 'B 帧失败：' + fb.err }
  const a = analyzeFrame(fa.frame!)
  const b = analyzeFrame(fb.frame!)
  const meanDiff = Math.abs(a.mean - b.mean) / 255
  const colorDiff = Math.sqrt(
    ((a.rMean - b.rMean) ** 2 + (a.gMean - b.gMean) ** 2 + (a.bMean - b.bMean) ** 2) / 3,
  ) / 255
  let gd = 0
  const gn = Math.min(a.grid.length, b.grid.length)
  for (let i = 0; i < gn; i++) gd += Math.abs(a.grid[i].y - b.grid[i].y)
  const gridDiff = gn > 0 ? gd / (gn * 255) : 1
  const sim = Math.max(0, Math.min(100, 100 * (1 - (0.4 * meanDiff + 0.2 * colorDiff + 0.4 * gridDiff))))
  const conclusion = sim >= 85 ? '几乎相同（同景/静止）' : sim >= 60 ? '相似（同景微变）' : sim >= 35 ? '有差异（运镜/内容变化）' : '差异显著（场景切换/剪辑点）'
  return { ok: true, result: { sim, meanDiff, colorDiff, gridDiff, a, b, conclusion } }
}

// ───────────────────────── OCR（tesseract 便携版，本地无依赖） ─────────────────────────

export interface OcrWord {
  text: string
  conf: number
  x: number // 相对坐标 %
  y: number
  w: number
  h: number
  region: string
}

export interface OcrResult {
  ok: boolean
  words: OcrWord[]
  lang: string
  psm: number
  err?: string
  width: number
  height: number
}

/** OCR 暂存目录：优先纯 ASCII 路径（C:\clip-tools\stage\pixel-grader），fallback 系统临时目录 */
function ocrStageDir(): string {
  for (const r of toolRoots()) {
    if (!/[^\x00-\x7f]/.test(r)) {
      try {
        const d = join(r, 'stage', 'pixel-grader')
        mkdirSync(d, { recursive: true })
        return d
      } catch { /* ignore */ }
    }
  }
  return tmpdir()
}

/**
 * 抽帧 → 临时 PNG → tesseract TSV（word 级 box）→ 坐标归一化。
 * tesseract 为静态二进制 + tessdata 语言包，无 Python/无运行时依赖。
 * frameW/frameH：抽帧缩放后的实际尺寸（由调用方用 ffprobe 计算），
 * 缺省时用 word 最大右下角兜底。
 */
export function ocrFrame(
  tessBin: string, ffBin: string, input: string, t: number | null,
  lang: string, psm: number, minConf: number, maxW: number,
  frameW?: number, frameH?: number,
): OcrResult {
  const stage = ocrStageDir()
  const pngPath = join(stage, 'ocr-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) + '.png')
  const fa = [...QUIET]
  if (t !== null && t > 0) fa.push('-ss', String(t))
  fa.push('-i', input, '-frames:v', '1', '-vf', 'scale=min(iw\\,' + maxW + '):-2', '-y', pngPath)
  const fr = run(ffBin, fa, 60000)
  if (!fr.ok) {
    try { rmSync(pngPath, { force: true }) } catch { /* ignore */ }
    return { ok: false, words: [], lang, psm, err: '抽帧失败：' + (fr.out.slice(0, 200) || '未知'), width: 0, height: 0 }
  }
  const ta = [pngPath, 'stdout', '-l', lang, '--psm', String(psm), 'tsv']
  const tr = spawnSync(tessBin, ta, { encoding: 'utf8', timeout: 120000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  try { rmSync(pngPath, { force: true }) } catch { /* ignore */ }
  if (tr.error) return { ok: false, words: [], lang, psm, err: 'tesseract 执行失败：' + String(tr.error), width: 0, height: 0 }
  if (tr.status !== 0) return { ok: false, words: [], lang, psm, err: 'tesseract 退出 ' + tr.status + '：' + String(tr.stderr ?? '').slice(0, 300), width: 0, height: 0 }

  // 解析 TSV（UTF-8），按 (block,line) 聚合 word → 行级文本块
  const tsv = String(tr.stdout ?? '')
  const rows = tsv.split(/\r?\n/).filter(l => l.length > 0)
  interface Group { texts: string[]; confs: number[]; left: number; top: number; right: number; bottom: number }
  const groups = new Map<string, Group>()
  for (const line of rows) {
    const cols = line.split('\t')
    if (cols.length < 12 || cols[0] === 'level') continue
    if (parseInt(cols[0], 10) !== 5) continue // word 级
    const text = (cols[11] ?? '').trim()
    const conf = parseFloat(cols[10] ?? '-1')
    const left = parseInt(cols[6], 10), top = parseInt(cols[7], 10)
    const w = parseInt(cols[8], 10), h = parseInt(cols[9], 10)
    if (!text || !isFinite(conf) || conf < minConf) continue
    if (!isFinite(left) || !isFinite(top) || !isFinite(w) || !isFinite(h) || w <= 0 || h <= 0) continue
    const key = cols[2] + ':' + cols[4] // block_num:line_num
    const g = groups.get(key)
    if (g) {
      g.texts.push(text); g.confs.push(conf)
      g.left = Math.min(g.left, left); g.top = Math.min(g.top, top)
      g.right = Math.max(g.right, left + w); g.bottom = Math.max(g.bottom, top + h)
    } else {
      groups.set(key, { texts: [text], confs: [conf], left, top, right: left + w, bottom: top + h })
    }
  }
  const words: OcrWord[] = []
  for (const g of groups.values()) {
    const confAvg = g.confs.reduce((a, b) => a + b, 0) / g.confs.length
    words.push({
      text: g.texts.join(' '),
      conf: confAvg,
      x: g.left, y: g.top,
      w: g.right - g.left, h: g.bottom - g.top,
      region: '',
    })
  }
  words.sort((a, b) => a.y - b.y || a.x - b.x)
  return { ok: true, words, lang, psm, width: frameW ?? 0, height: frameH ?? 0 }
}

/** 文字区域归类（字幕带/标题/水印等），坐标归一化为 % */
export function classifyWords(words: OcrWord[], frameW: number, frameH: number): OcrWord[] {
  const out: OcrWord[] = []
  for (const wd of words) {
    const x = wd.x / frameW * 100, y = wd.y / frameH * 100, w = wd.w / frameW * 100, h = wd.h / frameH * 100
    const cy = y + h / 2, cx = x + w / 2
    let region: string
    if (cy >= 78 && w >= 20 && h <= 14) region = '底部字幕带'
    else if (cy >= 75) region = '底部带'
    else if (cy <= 25) region = '顶部区'
    else if (cx <= 15 && cy > 70) region = '左下角（水印候选）'
    else if (cx >= 85 && cy > 70) region = '右下角（水印候选）'
    else if (cx <= 15 && cy < 30) region = '左上角（logo候选）'
    else if (cx >= 85 && cy < 30) region = '右上角（logo候选）'
    else if (w >= 30 && h <= 10) region = '横幅文字带'
    else region = '中部区'
    out.push({ text: wd.text, conf: wd.conf, x, y, w, h, region })
  }
  return out
}
