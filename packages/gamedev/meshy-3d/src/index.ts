/**
 * Opt-in Meshy generation for game projects.
 * @module @deepseek-ai/dsh-meshy-3d
 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-game-mcp'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import z from '@deepseek-ai/schemastery'
import { MeshyApi } from './api.ts'
import { meshyMcpProvider, meshyToolDefinitions, type MeshyToolHost } from './mcp.ts'

/** Cordis plugin name. */
export const name = 'meshy-3d'

/** Services the plugin needs. */
export const inject = ['tools', 'workingDirectory']

/** Meshy time limits. */
export interface Config {
  /** Longest time to wait for one Meshy HTTP request and its response body. */
  requestTimeoutMs: number
  /** Longest time to wait for task completion. */
  pollTimeoutMs: number
}

/** Validates the plugin's time limits. */
export const Config: z<Partial<Config>, Config> = z.object({
  requestTimeoutMs: z.natural().min(1).max(600_000).default(60_000),
  pollTimeoutMs: z.natural().min(1).max(1_800_000).default(300_000),
})

/**
 * Register Meshy tools only when the Host process has a Meshy API key.
 * @param ctx - tool registry and current working directory services.
 * @param config - Meshy time limits.
 */
export function apply(ctx: Context, config: Config): void {
  const apiKey = process.env.MESHY_API_KEY?.trim()
  if (!apiKey) return
  const host: MeshyToolHost = {
    api: new MeshyApi({ apiKey, requestTimeoutMs: config.requestTimeoutMs }),
    pollTimeoutMs: config.pollTimeoutMs,
    toolTimeoutMs: config.pollTimeoutMs + 2 * config.requestTimeoutMs,
    async project(exec) {
      if (exec.agent === undefined) throw new HarnessError('Meshy needs a Session with a game project.', 'MESHY_PROJECT_FILE')
      return await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    },
  }
  for (const definition of meshyToolDefinitions(host)) ctx.tools.register(definition)
  ctx.inject(['gameMcp'], (inner) => {
    inner.effect(() => inner.gameMcp.provide(meshyMcpProvider(host)), 'meshy-3d: game MCP tools')
  })
}
