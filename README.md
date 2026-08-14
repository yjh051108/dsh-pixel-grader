# dsh-pixel-grader — Non-Multimodal Vision Embedding for DSH

**非多模态视觉嵌入 · 原生视觉辅助插件**

> A native vision-assist toolkit for pure-text LLMs. It turns any image/video frame into
> **structured pixel grades + ASCII renders** that embed directly into the text context —
> so a model with **no vision input** can still "see" composition, color, exposure and shape.
>
> 零多模态模型、零云 API、零依赖。纯文本模型也能"读图"的原生视觉通道。

```
┌─ 像素分级：{DFB805B2-...}.png  @ 首帧
│ 曝光   : Lv4 过曝 ｜ 平均亮度 222/255 ｜ σ72 ｜ 黑切4% 白切85%
│ 色彩   : 主色 蓝(225°) ｜ 饱和度 灰阶(0.04) ｜ 色温 中性
│ 细节   : 边缘密度 3% 局部对比 48 → 中（平淡）
│ 区域   : 天空86% 植被0% 肤色0% 纯白85%
├─ ASCII 亮度（128×61，min 采样，字符 .:-=+*#%@ = 暗→亮）：
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@#=-::.:#@@
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@%#*=-:::::::---::..    .#@@@@
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@%*.   ...              :*%@@@@
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@%=.  :*%%%%#*+=-.   .-=*%+:. :#@@@@
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@%-.  :#@@@@@@@@@@@%*=.  :#%=   =%@@@
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@%-.  :*@@@@@@@@@@@@@@*=:.  -@@@@  :@@
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@#:     -#@@@@@@@@@@@@@@@%:  .*%@@
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@#=      -*%@@@@@@%+:  -*%@@@@@#.
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@#=.        .:=+#%*:   :-*%@%+-
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@#=         .....   ..-****.
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@%#=.   :=*#@@@@@@@%%%@@
│ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@%#*+-:..:-=+#%@@@@@@
├─ 场景推断（启发式，非视觉理解，供参考）：
│ · [中] 疑似线稿/图标/印章（浅底深色线条） — 纯白区 85%，低饱和
└─ 速读：画面过曝（222/255），灰阶饱和度，主调蓝……
```

The whale silhouette above (DeepSeek logo) is **fully visible** thanks to min-pooling —
see [Why mean-sampling fails on line-art](#why-extreme-pooling-matters).

## Why "vision embedding"?

Multimodal models see pixels natively. Pure-text LLMs cannot. This plugin is the missing
**visual channel** for them:

- **Embed, not describe**: every analysis is a compact, lossy-but-structured *embedding*
  of the frame into token space — grades, histograms, grid layout, ASCII art.
- **Native**: it runs as a first-class DSH plugin with 4 tools, fully offline, using only
  ffmpeg + plain JS. No Python, no OpenCV, no model weights, no network.
- **Adapted to the model, not the other way around**: output is designed to be read by a
  text model (labels first, evidence second, confidence always).

## Tools

| Tool | Purpose |
|---|---|
| `pixel_env` | Environment self-check (ffmpeg/ffprobe/tesseract) + tool cheat-sheet |
| `pixel_grade` | Single-frame full grading: exposure Lv0-4 + histogram, color (dominant hue / saturation / warmth), detail (edge density / local contrast), region shares (sky / vegetation / skin / pure black / pure white), grid layout, **ASCII brightness + hue maps**, heuristic scene inference + one-line brief |
| `pixel_scan` | Whole-video scan: per-sample grading summary + brightness curve + abrupt-change markers (scene-cut candidates) |
| `pixel_compare` | Two-frame similarity (weighted brightness/color/structure difference) + conclusion (same scene / slight change / moved / scene cut) |
| `pixel_ocr` | **Local OCR text localization** (portable tesseract, no Python/runtime deps): per-block text + confidence + normalized coords + region class (subtitle band / title / watermark candidates…) + distribution summary |

## OCR: local, dependency-free, one-command install

`pixel_ocr` uses a **portable tesseract binary + tessdata language packs** — no Python,
no pip, no runtime installs. One command installs everything to `C:\clip-tools\tesseract\`
(exe + DLLs + `chi_sim`/`eng`/`osd`), works without admin rights:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-tesseract.ps1
```

The script downloads the UB-Mannheim NSIS installer and 7-Zip self-extractor, unpacks them
with no elevation, then fetches `tessdata_fast/chi_sim.traineddata` (~2.4 MB).

OCR output is designed for text models: each block gets **text + confidence + normalized
box (x%, y%, w%, h%) + region class** (`底部字幕带` subtitle band, `顶部区` title area,
`水印候选` watermark candidate, `logo候选`…), plus a distribution summary and a conclusion
line (subtitle present? title band? scattered text?). Words are merged per line, so a
subtitle reads as one block instead of per-character noise.

```text
┌─ OCR 定位：ocr-test.png  @ 首帧（tesseract · chi_sim+eng · psm11 · 检出 4 块）
│  1. "LOGO 频道"  conf 91 ｜ 顶部区 (x80%, y5%, w16%, h5%)
│  2. "像素 分 级 工具 测试"  conf 97 ｜ 顶部区 (x27%, y13%, w46%, h14%)
│  3. "DeepSeek Vision Embedding"  conf 95 ｜ 横幅文字带 (x32%, y31%, w43%, h6%)
│  4. "底部 字幕 : 今天 天 气 真 好"  conf 91 ｜ 底部字幕带 (x30%, y79%, w47%, h11%)
└─ 结论   : 底部字幕带 1 块；顶部有标题/横幅。
```

## How it works

1. **Grab**: ffmpeg extracts a frame as rawvideo (rgb24). Width adapts: small images (≤256px)
   are upscaled 2× for analysis; default 160.
2. **Stats**: perceptual luminance (0.299R+0.587G+0.114B), HSL hue/saturation, 10-bin
   histogram, 8×8-block local contrast, N×M grid partitioning, region detectors.
3. **Edges**: `edgedetect` filter frame → edge density → sharpness grade.
4. **Render**: ASCII brightness ramp ` .:-=+*#%@` + hue map (`R O Y G C B P M`, upper=light /
   lower=dark, `+/-`=gray, `#`=white, ` `=black). Width adapts to the source: small images
   (≤256px) are upscaled 2× to preserve strokes; larger sources are analyzed near their
   native size (cap 480) — detail is kept by default, no manual upscaling. Column count also
   adapts to the analysis width (64–128, `asciiCols` to override), so multi-subject
   compositions are readable without extra arguments.
5. **Infer**: heuristic scene rules (sky / night / vegetation / portrait / warm light /
   screen / line-art icon…) with confidence + evidence.
6. **OCR** (optional): frame → temp PNG → tesseract TSV → per-line text blocks with
   normalized coordinates and region classification.

## Why extreme pooling matters

Line-art and icons (1–3 px strokes) **disappear under mean-sampling**: a thin stroke occupies
a fraction of the sample block, its average is pulled toward the background, and it quantizes
to the same character as the background. The whale icon was invisible at 64 cols with mean
sampling — and fully readable with **min-pooling** at 128 cols.

`pixel_grade` therefore defaults to `asciiMode=auto`:

- white-cut > 35% → `min` (dark strokes on light background survive)
- black-cut > 35% → `max` (bright strokes / glow on dark background survive)
- otherwise → `mean` (smooth, photo-typical)

`asciiCols` adapts to the analysis width (64–128) by default; for icons/line-art push it to
160 manually (`asciiCols=160`).

## Usage

```
pixel_grade <image-or-video> [time] [width] [grid] [ascii] [asciiCols] [asciiMode]
pixel_grade D:\assets\clip.mp4 time="00:01:23"
pixel_grade D:\assets\logo.png asciiCols=128        # line-art: more columns
pixel_grade D:\assets\dark.png asciiMode=max        # force max on dark background
pixel_scan  D:\assets\clip.mp4 step=5
pixel_compare a.mp4 b.mp4 timeA=10 timeB=20
pixel_ocr   D:\assets\clip.mp4 time="00:00:05"      # locate subtitle/title text
pixel_ocr   D:\assets\shot.png psm=3 minConf=30     # full-page document mode
```

## Install (DSH + super-injector)

```bash
# from inside a DSH session with dsh-super-injector:
dev_build_plugin   D:/yjh/dsh/dsh-pixel-grader
dev_inject_plugin  D:/yjh/dsh/dsh-pixel-grader
dev_reload_package dsh-pixel-grader   # after code changes
```

Standalone build: `DSH_CHECKOUT=<dsh-checkout> bash scripts/build.sh`

## Requirements

- Node.js ≥ 22, a DSH checkout (peer deps: `@deepseek-ai/dsh-tools`, `cordis`, `schemastery`)
- ffmpeg/ffprobe at `C:\clip-tools\ffmpeg\bin\` (or `$DSH_HOME/clip-tools/ffmpeg/bin/`, or PATH)

## Known limits (inherent to heuristics)

- Scene inference is *evidence + confidence*, not understanding; for complex compositions
  trust the ASCII maps.
- Skin detection downgrades on dark scenes (warm lights are not faces), but deep skin tones
  and strong color casts can still slip.
- Grid/ASCII are downsampled: tiny text or small objects are not recognizable.

## License

BSD-3-Clause
