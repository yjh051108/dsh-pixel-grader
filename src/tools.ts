/**
 * dsh-pixel-grader — 模型面工具集（5 工具）：
 *   pixel_env / pixel_grade / pixel_scan / pixel_compare / pixel_ocr
 * 全部输出为纯文本分级报告，让纯文本模型"读图"（零多模态依赖）。
 * 领域逻辑在 ./engine.ts。
 */
import type { Context } from 'cordis'
import type ToolRegistry from '@deepseek-ai/dsh-tools'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import {
  binInfo, probe, grabFrame, grabEdge, analyzeFrame, edgeDensityOf,
  asciiBright, asciiHue, grade, guessScene, layoutLine,
  scanVideo, compareFrames, parseTime, fmtTime, hueLabel,
  ocrFrame, classifyWords,
  type FrameAnalysis, type RawFrame,
} from './engine.js'

type ToolsContext = Context & { tools: ToolRegistry }

const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: String(value) }],
}

function err(msg: string): string { return '⚠ ' + msg }
function asStr(v: unknown, d = ''): string { return v === undefined || v === null ? d : String(v) }
function asNum(v: unknown, d: number): number {
  const n = Number(v)
  return isFinite(n) ? n : d
}

/** 预检：ffmpeg + 素材存在 */
function needBin(input: string | undefined): string | null {
  const b = binInfo()
  if (!b.ffmpeg) return err('未找到 ffmpeg——请把静态版放到 C:\\clip-tools\\ffmpeg\\bin\\（或 <DSH_HOME>/clip-tools/ffmpeg/bin/）')
  if (!input) return err('缺少 input（图片/视频路径）')
  if (!existsSync(input)) return err('素材不存在：' + input)
  return null
}

function normWidth(v: unknown): number {
  return Math.max(32, Math.min(640, Math.round(asNum(v, 160))))
}

function parseGrid(v: unknown): { cols: number; rows: number } {
  const s = asStr(v, '4x3').toLowerCase()
  const m = s.match(/^(\d+)x(\d+)$/)
  if (!m) return { cols: 4, rows: 3 }
  return { cols: Math.max(2, Math.min(12, parseInt(m[1], 10))), rows: Math.max(2, Math.min(9, parseInt(m[2], 10))) }
}

const BAR = '▁▂▃▄▅▆▇█'

function histBar(hist: number[]): string {
  const max = Math.max(...hist)
  return hist.map(v => BAR[max > 0 ? Math.round(v / max * 7) : 0]).join('')
}

function pct(v: number): string { return Math.round(v * 100) + '%' }

function yGrade(y: number): string {
  return y > 180 ? '亮' : y > 110 ? '中亮' : y > 60 ? '中暗' : '暗'
}

/** 单帧完整报告（pixel_grade 核心） */
function gradeReport(
  input: string, t: number | null, width: number, gridCols: number, gridRows: number,
  withAscii: boolean, asciiCols: number, asciiMode: string,
): string {
  const b = binInfo()
  const ff = b.ffmpeg!
  const p = probe(b.ffprobe!, input)
  const base = basename(input)
  const tag = t !== null ? fmtTime(t) : '首帧'
  const lines: string[] = []
  lines.push('┌─ 像素分级：' + base + '  @ ' + tag + (p?.duration ? '（素材全长 ' + fmtTime(p.duration) + '）' : ''))

  const fg = grabFrame(ff, input, t, width)
  if (!fg.ok || !fg.frame) return err('抽帧失败：' + (fg.err ?? '未知'))
  const frame: RawFrame = fg.frame
  const a = analyzeFrame(frame, gridCols, gridRows)
  const eg = grabEdge(ff, input, t, Math.min(width, 128))
  if (eg.ok && eg.frame) a.edgeDensity = edgeDensityOf(eg.frame)
  const g = grade(a)
  const guesses = guessScene(a)

  // ASCII 采样模式：auto = 黑白切启发式
  let pool: 'mean' | 'min' | 'max' = 'mean'
  if (asciiMode === 'min') pool = 'min'
  else if (asciiMode === 'max') pool = 'max'
  else if (a.blackPct > 0.35) pool = 'max'
  else if (a.whitePct > 0.35) pool = 'min'

  // 1) 曝光
  lines.push('│ 曝光   : Lv' + g.exposure.level + ' ' + g.exposure.label
    + ' ｜ 平均亮度 ' + Math.round(a.mean) + '/255 ｜ σ' + Math.round(a.stdev)
    + ' ｜ 黑切' + pct(a.blackPct) + ' 白切' + pct(a.whitePct))
  lines.push('│ 直方图 : ' + histBar(a.hist) + '（10 档：暗→亮）')
  // 2) 色彩
  lines.push('│ 色彩   : 主色 ' + a.hueMode.label + '(' + Math.round(a.hueMode.hue) + '°) 占' + pct(a.hueMode.share)
    + ' ｜ 饱和度 ' + g.saturation.label + '(' + a.satMean.toFixed(2) + ')'
    + ' ｜ 色温 ' + g.warmth.label + '(' + a.warmth.toFixed(2) + ')'
    + ' ｜ RGB(' + Math.round(a.rMean) + ',' + Math.round(a.gMean) + ',' + Math.round(a.bMean) + ')')
  // 3) 细节
  lines.push('│ 细节   : 边缘密度 ' + pct(a.edgeDensity) + ' 局部对比 ' + Math.round(a.localContrast)
    + ' → ' + g.detail.label)
  // 4) 区域
  lines.push('│ 区域   : 天空' + pct(a.skyPct) + ' 植被' + pct(a.greenPct) + ' 肤色' + pct(a.skinPct)
    + ' 蓝区' + pct(a.bluePct) + ' 纯黑' + pct(a.blackPct) + ' 纯白' + pct(a.whitePct))
  // 5) 布局
  lines.push('│ 布局   : ' + layoutLine(a))

  // 6) ASCII
  if (withAscii) {
    const cols = asciiCols
    const ab = asciiBright(frame, cols, pool)
    const ah = asciiHue(frame, cols, pool)
    lines.push('├─ ASCII 亮度（' + cols + '×' + ab.length + '，' + pool + ' 采样，字符 .:-=+*#%@ = 暗→亮）：')
    for (const row of ab) lines.push('│ ' + row)
    lines.push('├─ ASCII 色相（R红O橙Y黄G绿C青B蓝P紫M品；大写=亮小写=深；+/-=灰 #=白 空格=黑）：')
    for (const row of ah) lines.push('│ ' + row)
  }

  // 7) 网格
  lines.push('├─ 网格 ' + gridCols + '×' + gridRows + '（亮度级·色相，行自上而下）：')
  for (let ry = 0; ry < gridRows; ry++) {
    const cells: string[] = []
    for (let rx = 0; rx < gridCols; rx++) {
      const c = a.grid[ry * gridCols + rx]
      const lab = c.sat < 0.12 ? '灰' : hueLabel(c.hue)
      cells.push(yGrade(c.y) + '·' + lab)
    }
    lines.push('│ 行' + (ry + 1) + ' : ' + cells.join(' ｜ '))
  }

  // 8) 场景推断
  if (guesses.length) {
    lines.push('├─ 场景推断（启发式，非视觉理解，供参考）：')
    for (const gu of guesses) lines.push('│ · [' + gu.conf + '] ' + gu.text + ' — ' + gu.basis)
  } else {
    lines.push('├─ 场景推断：无高置信规则命中（可结合 ASCII 图人工判断）')
  }

  // 9) 速读
  const first = guesses[0]?.text ?? ''
  const brief = '画面' + g.exposure.label + '（' + Math.round(a.mean) + '/255）'
    + '，' + g.saturation.label + '饱和度，主调' + a.hueMode.label
    + (g.warmth.label !== '中性' ? g.warmth.label + '色' : '')
    + '；' + layoutLine(a).replace(/^上/, '上部')
  lines.push('└─ 速读：' + brief + (first ? '；推断：' + first + '。' : '。'))

  return lines.join('\n')
}

// ───────────────────────── 注册 ─────────────────────────

export function installPixelTools(ctx: ToolsContext): () => void {
  const disposers: Array<() => void> = []

  // 1) 环境自检
  disposers.push(ctx.tools.register(defineTool({
    name: 'pixel_env',
    description: '像素分级环境自检：本地 ffmpeg/ffprobe 可用性、版本、工作区。任何 pixel_* 任务开始前先调用确认（全程离线，不依赖任何云 API 与多模态模型）。',
    parameters: {},
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async () => {
      const b = binInfo()
      const lines: string[] = []
      lines.push('┌─ 像素分级环境（pixel-grader，零多模态依赖）')
      lines.push('│ ffmpeg : ' + (b.ffmpeg ? '✓ ' + b.ffmpeg + (b.ver ? '  [' + b.ver + ']' : '') : '✗ 未找到'))
      lines.push('│ ffprobe: ' + (b.ffprobe ? '✓ ' + b.ffprobe : '✗ 未找到'))
      lines.push('│ OCR    : ' + (b.tesseract ? '✓ ' + b.tesseract + '（语言：' + (b.tessLangs.join('/') || '无') + '）' : '✗ 未找到 → 下载 tesseract 便携版到 C:\\clip-tools\\tesseract\\（exe + tessdata\\chi_sim.traineddata 即可直用）'))
      lines.push('├─ 工具速查：')
      lines.push('│ pixel_grade   单帧/单图像素分级报告（曝光/色彩/细节/区域/布局 + ASCII 双图 + 场景推断）')
      lines.push('│ pixel_scan    视频全片扫描（逐段分级摘要 + 亮度曲线 + 突变点）')
      lines.push('│ pixel_compare 两帧对比（相似度 + 亮度/色彩/结构差 + 结论）')
      lines.push('│ pixel_ocr     本地 OCR（tesseract）定位画面文字：内容 + 置信度 + 归一化坐标 + 区域归类')
      lines.push('└─ 用法：pixel_grade <图片或视频> [time] [width] [grid] [ascii] [asciiCols] [asciiMode] ｜ pixel_ocr <图片或视频> [time]')
      return lines.join('\n')
    },
  })))

  // 2) 单帧分级
  disposers.push(ctx.tools.register(defineTool({
    name: 'pixel_grade',
    description: '像素分级（单帧/单图）：ffmpeg 抽帧后纯像素统计，输出结构化报告——曝光分级(Lv0-4)+直方图、色彩分级(主色/饱和度/色温)、细节分级(边缘密度)、区域占比(天空/植被/肤色/纯黑/纯白)、空间布局(网格+ASCII亮度图+ASCII色相图)、启发式场景推断与速读段落。ASCII 采样模式 auto 会按黑白切占比自动选择（白底图→min 保留暗线条，黑底图→max 保留亮线条，照片→mean）；小图标/线稿建议 asciiCols=120~160。纯文本模型据此可大致理解画面内容与构图。零多模态模型零云。',
    parameters: {
      input: { type: 'string', required: true, description: '图片或视频路径' },
      time: { type: 'string', description: '抽帧时间点（秒或 时:分:秒，如 "12.5" / "00:01:02"；缺省首帧）' },
      width: { type: 'number', description: '分析宽度（32-640；缺省自适应：小图(≤256px)按 2 倍放大，大图按原尺寸上限 480——默认即保留细节，无需手动放大）' },
      grid: { type: 'string', description: '网格 "列x行"（默认 "4x3"，最大 12x9）' },
      ascii: { type: 'boolean', description: '是否输出 ASCII 双图（默认 true）' },
      asciiCols: { type: 'number', description: 'ASCII 列数（32-160；缺省随分析宽度自适应 64-128，大图自动加密；图标/线稿可再手动 128+）' },
      asciiMode: { type: 'string', description: 'ASCII 采样：auto（默认，按黑白切启发式）/ mean / min / max' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (args: Record<string, unknown>) => {
      const input = asStr(args.input)
      const pre = needBin(input)
      if (pre) return pre
      const t = parseTime(args.time)
      // 宽度自适应：小图(≤256px)→2 倍放大保线条；大图→按原尺寸但上限 480（默认就保留细节）
      const p = probe(binInfo().ffprobe!, input)
      let width = normWidth(args.width)
      if (args.width === undefined || args.width === null || args.width === '') {
        const srcW = p?.width ?? 0
        width = srcW > 0 && srcW <= 256 ? Math.max(64, Math.min(320, srcW * 2))
          : srcW > 0 ? Math.max(160, Math.min(480, srcW)) : 160
      }
      const grid = parseGrid(args.grid)
      const withAscii = args.ascii !== false
      // ASCII 列数自适应：随分析宽度加密（0.4×width，64-128），保证大图默认可读
      const autoCols = Math.max(64, Math.min(128, Math.round(width * 0.4)))
      const asciiCols = Math.max(32, Math.min(160, Math.round(asNum(args.asciiCols, autoCols))))
      const asciiMode = asStr(args.asciiMode, 'auto').toLowerCase()
      return gradeReport(input, t, width, grid.cols, grid.rows, withAscii, asciiCols, asciiMode)
    },
  })))

  // 3) 视频扫描
  disposers.push(ctx.tools.register(defineTool({
    name: 'pixel_scan',
    description: '像素扫描（视频全片粗览）：按步长抽帧，逐帧输出分级摘要（曝光级/主色/场景推断），带亮度曲线与画面突变点标记，用于快速了解长视频每一段画面是什么样、哪里切场景。零多模态模型零云。',
    parameters: {
      input: { type: 'string', required: true, description: '视频路径' },
      step: { type: 'number', description: '采样步长秒数（默认自动：全长≤60s 用 2s，否则全长/24）' },
      start: { type: 'string', description: '扫描起点（秒/时间码，缺省 0）' },
      end: { type: 'string', description: '扫描终点（秒/时间码，缺省到结尾）' },
      max: { type: 'number', description: '最多采样帧数（默认 40）' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (args: Record<string, unknown>) => {
      const input = asStr(args.input)
      const pre = needBin(input)
      if (pre) return pre
      const b = binInfo()
      const p = probe(b.ffprobe!, input)
      const dur = p?.duration ?? null
      const start = parseTime(args.start) ?? 0
      const end = parseTime(args.end) ?? (dur ?? start + 60)
      let step = asNum(args.step, 0)
      if (step <= 0) step = dur !== null && dur <= 60 ? 2 : (dur !== null ? Math.max(2, dur / 24) : 5)
      const max = Math.max(1, Math.min(120, Math.round(asNum(args.max, 40))))
      const sc = scanVideo(b.ffmpeg!, input, step, start, end, max)
      if (!sc.ok) return err('扫描失败：' + sc.err)
      const s = sc.samples
      if (!s.length) return err('未采到帧（起点超出素材时长？）')
      const lines: string[] = []
      lines.push('┌─ 像素扫描：' + basename(input) + '  步长 ' + step + 's  采样 ' + s.length + ' 帧  '
        + fmtTime(s[0].t) + '→' + fmtTime(s[s.length - 1].t) + (dur !== null ? '（全长 ' + fmtTime(dur) + '）' : ''))
      // 亮度曲线
      const curve = s.map(x => (x.change ? '▲' : (x.mean >= 128 ? '·' : ' '))).join('')
      lines.push('│ 曲线   : ' + curve)
      lines.push('│ 时间  曝光     平均   主色   饱和度   场景推断')
      for (const x of s) {
        const mark = x.change ? '  ⚠Δ' + Math.round(x.changeMag) : ''
        lines.push('│ ' + fmtTime(x.t).padEnd(8) + ' Lv' + x.expLabel.slice(0, 1) + x.expLabel.slice(1) + '  '
          + String(Math.round(x.mean)).padStart(4) + '   ' + x.hueLabel + '   '
          + (x.satLabel === '灰阶' ? '灰阶   ' : x.satLabel + '   ').padEnd(7)
          + (x.guess || '—') + mark)
      }
      const means = s.map(x => x.mean)
      const bright = Math.max(...means), dark = Math.min(...means)
      const bIdx = means.indexOf(bright), dIdx = means.indexOf(dark)
      const nChange = s.filter(x => x.change).length
      lines.push('│ 摘要   : 平均亮度 ' + Math.round(means.reduce((a, x) => a + x, 0) / means.length)
        + ' ｜ 最亮 ' + Math.round(bright) + ' @' + fmtTime(s[bIdx].t)
        + ' ｜ 最暗 ' + Math.round(dark) + ' @' + fmtTime(s[dIdx].t)
        + ' ｜ 突变 ' + nChange + ' 处' + (nChange ? '（⚠=相邻帧亮度差>25，可能是场景切换）' : ''))
      lines.push('└─ 下一步：pixel_grade <视频> <time> 对感兴趣的帧做完整分级')
      return lines.join('\n')
    },
  })))

  // 4) 帧对比
  disposers.push(ctx.tools.register(defineTool({
    name: 'pixel_compare',
    description: '帧对比：对两个素材（或同一素材两个时间点）抽帧，计算相似度（亮度差/色彩差/结构差加权）并给出结论（几乎相同/相似/有差异/差异显著），用于判断两帧是否同一场景、是否剪辑点。零多模态模型零云。',
    parameters: {
      a: { type: 'string', required: true, description: '素材 A 路径' },
      b: { type: 'string', required: true, description: '素材 B 路径（可与 A 相同）' },
      timeA: { type: 'string', description: 'A 的抽帧时间（缺省首帧）' },
      timeB: { type: 'string', description: 'B 的抽帧时间（缺省首帧）' },
      width: { type: 'number', description: '分析宽度（默认 160）' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (args: Record<string, unknown>) => {
      const aIn = asStr(args.a)
      const bIn = asStr(args.b)
      const pre = needBin(aIn) ?? needBin(bIn)
      if (pre) return pre
      const b = binInfo()
      const tA = parseTime(args.timeA)
      const tB = parseTime(args.timeB)
      const width = normWidth(args.width)
      const r = compareFrames(b.ffmpeg!, aIn, tA, bIn, tB, width)
      if (!r.ok || !r.result) return err(r.err ?? '对比失败')
      const res = r.result
      const briefA = (fa: FrameAnalysis) => 'Lv' + grade(fa).exposure.level + ' ' + grade(fa).exposure.label
        + ' 主色' + fa.hueMode.label + '(' + Math.round(fa.hueMode.hue) + '°)'
        + ' 亮度' + Math.round(fa.mean)
      const lines: string[] = []
      lines.push('┌─ 帧对比：' + basename(aIn) + '@' + (tA !== null ? fmtTime(tA) : '首帧')
        + '  ↔  ' + basename(bIn) + '@' + (tB !== null ? fmtTime(tB) : '首帧'))
      lines.push('│ 相似度 : ' + Math.round(res.sim) + '%  →  ' + res.conclusion)
      lines.push('│ 差异   : 亮度差 ' + Math.round(res.meanDiff * 255) + '/255 ｜ 色彩差 ' + res.colorDiff.toFixed(2) + ' ｜ 结构差 ' + Math.round(res.gridDiff * 100) + '%')
      lines.push('│ A      : ' + briefA(res.a))
      lines.push('│ B      : ' + briefA(res.b))
      lines.push('└─ 参考   : ≥85% 同景/静止，60-85% 同景微变，35-60% 运镜/内容变化，<35% 场景切换/剪辑点')
      return lines.join('\n')
    },
  })))

  // 5) 本地 OCR（tesseract 便携版，无依赖直装）
  disposers.push(ctx.tools.register(defineTool({
    name: 'pixel_ocr',
    description: '本地 OCR 文字定位（tesseract 静态二进制 + tessdata 语言包，无 Python/无运行时依赖）：抽帧 → 识别文字 → 输出每块文本内容 + 置信度 + 归一化坐标(x%,y%,宽,高) + 区域归类（底部字幕带/顶部区/水印候选/logo候选等），并给文字分布汇总。用于定位画面里的字幕、标题、logo、水印文字。零云零多模态模型。',
    parameters: {
      input: { type: 'string', required: true, description: '图片或视频路径' },
      time: { type: 'string', description: '抽帧时间点（秒或 时:分:秒；缺省首帧）' },
      lang: { type: 'string', description: '语言（默认 chi_sim+eng，逗号或加号分隔，如 "chi_sim" / "eng"）' },
      psm: { type: 'number', description: 'tesseract 页面分割模式：11 稀疏文本（默认，适合视频画面/字幕）；3 自动分页（适合整页文档）；7 单行文本；6 单块' },
      minConf: { type: 'number', description: '最低置信度过滤（0-100，默认 40）' },
      maxW: { type: 'number', description: '抽帧宽度上限（默认 1600，越大越准越慢）' },
      maxBoxes: { type: 'number', description: '最多输出文字块数（默认 40，超出截断）' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (args: Record<string, unknown>) => {
      const input = asStr(args.input)
      const pre = needBin(input)
      if (pre) return pre
      const b = binInfo()
      if (!b.tesseract) return err('未找到 tesseract——下载便携版到 C:\\clip-tools\\tesseract\\（含 tesseract.exe 与 tessdata\\chi_sim.traineddata）后重试')
      const t = parseTime(args.time)
      const lang = asStr(args.lang, 'chi_sim+eng').replace(/,/g, '+')
      const psm = Math.max(1, Math.min(13, Math.round(asNum(args.psm, 11))))
      const minConf = Math.max(0, Math.min(100, Math.round(asNum(args.minConf, 40))))
      const maxW = Math.max(320, Math.min(3200, Math.round(asNum(args.maxW, 1600))))
      const maxBoxes = Math.max(1, Math.min(100, Math.round(asNum(args.maxBoxes, 40))))
      // 抽帧缩放后尺寸（TSV 无帧尺寸，用 ffprobe 原始尺寸换算）
      const p = probe(b.ffprobe!, input)
      let frameW = 0, frameH = 0
      if (p?.width && p?.height) {
        frameW = Math.min(p.width, maxW)
        frameH = Math.max(2, Math.round(p.height * frameW / p.width / 2) * 2)
      }
      const r = ocrFrame(b.tesseract, b.ffmpeg!, input, t, lang, psm, minConf, maxW, frameW, frameH)
      if (!r.ok) return err('OCR 失败：' + (r.err ?? '未知'))
      const words = frameW > 0 && frameH > 0 ? classifyWords(r.words, frameW, frameH) : r.words
      const lines: string[] = []
      lines.push('┌─ OCR 定位：' + basename(input) + '  @ ' + (t !== null ? fmtTime(t) : '首帧')
        + '（tesseract · ' + lang + ' · psm' + psm + ' · 检出 ' + words.length + ' 块）')
      if (!words.length) {
        lines.push('│ （未检出文字——可调 minConf=20 或 psm=3 重试）')
      } else {
        const shown = words.slice(0, maxBoxes)
        for (let i = 0; i < shown.length; i++) {
          const wd = shown[i]
          lines.push('│ ' + String(i + 1).padStart(2) + '. "' + (wd.text.length > 60 ? wd.text.slice(0, 60) + '…' : wd.text) + '"'
            + '  conf ' + Math.round(wd.conf)
            + ' ｜ ' + wd.region + ' (x' + Math.round(wd.x) + '%, y' + Math.round(wd.y) + '%, w' + Math.round(wd.w) + '%, h' + Math.round(wd.h) + '%)')
        }
        if (words.length > maxBoxes) lines.push('│ …共 ' + words.length + ' 块，仅显示前 ' + maxBoxes + '（可调 maxBoxes）')
        // 分布汇总
        const dist = new Map<string, number>()
        for (const wd of words) dist.set(wd.region, (dist.get(wd.region) ?? 0) + 1)
        lines.push('├─ 分布   : ' + [...dist.entries()].map(([k, v]) => k + '×' + v).join(' ｜ '))
        const sub = words.filter(w => w.region === '底部字幕带')
        const hasTitle = words.some(w => w.region === '顶部区' && w.w > 20)
        const tip: string[] = []
        if (sub.length) tip.push('底部字幕带 ' + sub.length + ' 块（' + sub.map(s => '"' + (s.text.length > 12 ? s.text.slice(0, 12) + '…' : s.text) + '"').join('、') + '）')
        if (hasTitle) tip.push('顶部有标题/横幅')
        lines.push('└─ 结论   : ' + (tip.length ? tip.join('；') + '。' : '散落文字，无显著字幕/标题带。') + ' 需要读字幕内容可用本工具对多帧连续调用')
      }
      return lines.join('\n')
    },
  })))

  return () => { for (const d of disposers) d() }
}
