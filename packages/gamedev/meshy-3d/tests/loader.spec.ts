import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { GameMcpProvider } from '@deepseek-ai/dsh-game-mcp'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as Meshy from '../src/index.ts'

it.each([undefined, ' ', ' fixture-key '])('loads the Meshy row with key state %j', async (key) => {
  vi.stubEnv('MESHY_API_KEY', key)
  const root = await mkdtemp(join(tmpdir(), 'wasd-meshy-loader-'))
  const ctx = new Context()
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
    await rm(root, { force: true, recursive: true })
  })
  const tools = new Set<string>()
  const providers = new Set<GameMcpProvider>()
  const services = {
    name: 'test-services',
    apply(inner: Context) {
      inner.provide('tools', { register: (tool: ToolDefinition) => tools.add(tool.name) } as never)
      inner.provide('workingDirectory', {} as never)
      inner.provide('gameMcp', {
        provide(provider: GameMcpProvider) {
          providers.add(provider)
          return () => { providers.delete(provider) }
        },
      } as never)
    },
  }
  const config = pathToFileURL(join(root, 'cordis.yml'))
  await writeFile(config, '- name: test-services\n- name: "@deepseek-ai/dsh-meshy-3d"\n')
  ctx.baseUrl = `${pathToFileURL(root).href}/`
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([['test-services', services], ['@deepseek-ai/dsh-meshy-3d', Meshy]])
  Reflect.set(ctx.loader, 'internal', { version: 'v2', import: (name: string) => Promise.resolve(modules.get(name)) })
  await ctx.loader.create({ name: 'cordis:include', config: { path: config.href } })
  await ctx.loader.await()
  expect([...ctx.loader.entries()].find(entry => entry.options.name === '@deepseek-ai/dsh-meshy-3d')?.fiber).toBeDefined()
  if (!key?.trim()) {
    expect([...tools]).toEqual([])
    expect([...providers]).toEqual([])
    return
  }
  expect([...tools]).toEqual(['meshy_text_to_3d', 'meshy_image_to_3d'])
  expect([...providers].map(provider => [provider.id, provider.spendsUsage])).toEqual([['meshy', undefined]])
  await ctx.fiber.dispose()
  expect([...providers]).toEqual([])
})
