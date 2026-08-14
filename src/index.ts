/**
 * @dsh-external/dsh-pixel-grader — 像素分级画面速读（toolkit）。
 * 零多模态依赖：ffmpeg 抽帧 + 纯 JS 像素统计 → 分级标签 + ASCII 渲染 + 场景推断，
 * 让纯文本模型直接"读图"。
 * 工具：pixel_env / pixel_grade / pixel_scan / pixel_compare
 */
import type { Context } from 'cordis'
import type ToolRegistry from '@deepseek-ai/dsh-tools'
import z from 'schemastery'
import { installPixelTools } from './tools.js'

type AppContext = Context & { tools: ToolRegistry }

export const name = '@dsh-external/dsh-pixel-grader'
export const inject = ['tools']

export const Config = z.object({})

export function apply(ctx: AppContext): void {
  ctx.effect(() => installPixelTools(ctx), '@dsh-external/dsh-pixel-grader: tools')
  ctx.logger?.info?.('[@dsh-external/dsh-pixel-grader] 像素分级画面速读已装配（4 工具，零多模态依赖）')
}
