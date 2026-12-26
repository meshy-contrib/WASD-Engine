import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MeshyApi } from '../src/api.ts'
import { meshyMcpProvider } from '../src/mcp.ts'

const GLB = Buffer.from('glTF01020304', 'ascii')

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'wasd-meshy-'))
  onTestFinished(() => rm(root, { force: true, recursive: true }))
  const project = join(root, 'game')
  await mkdir(project)
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith('https://assets.meshy.ai/')) return new Response(new Uint8Array(GLB))
    return Response.json({
      id: 'task-42', status: 'SUCCEEDED',
      output: { model_urls: { glb: 'https://assets.meshy.ai/task-42/model.glb' } },
    })
  })
  const tools = meshyMcpProvider({
    api: new MeshyApi({ apiKey: 'fixture-key', fetch }),
    project: () => Promise.resolve(project),
    toolTimeoutMs: 3000,
    pollTimeoutMs: 1000,
  }).tools()
  async function execute(name: string, args: Record<string, string>) {
    const tool = tools.find(candidate => candidate.name === name)
    if (tool === undefined) throw new Error(`Missing tool: ${name}`)
    const exec = { arguments: args, signal: new AbortController().signal } as ToolRunContext
    return tool.definition.execute(args, exec)
  }
  return { root, project, fetch, tools, execute }
}

it('runs both MCP definitions as paid write tools and saves GLBs', async () => {
  const { project, fetch, tools, execute } = await setup()
  expect(tools.map(tool => [tool.name, tool.readOnly])).toEqual([
    ['meshy_text_to_3d', false], ['meshy_image_to_3d', false],
  ])
  expect(tools[0]?.inputSchema?.required).toContain('project')
  expect(await execute('meshy_text_to_3d', { prompt: 'Stone chest', path: 'chest.glb' })).toEqual({ taskId: 'task-42', path: 'chest.glb' })
  expect(await readFile(join(project, 'chest.glb'))).toEqual(GLB)
  await writeFile(join(project, 'image.png'), 'image bytes')
  await execute('meshy_image_to_3d', { image: 'image.png', path: 'image.glb' })
  await execute('meshy_image_to_3d', { image: 'https://example.test/prop.png', path: 'url.glb' })
  expect(await readFile(join(project, 'image.glb'))).toEqual(GLB)
  expect(await readFile(join(project, 'url.glb'))).toEqual(GLB)
  expect(fetch.mock.calls[2]?.[1]?.body).toContain('data:image/png;base64,aW1hZ2UgYnl0ZXM=')
  expect(fetch.mock.calls[4]?.[1]?.body).toContain('https://example.test/prop.png')
})

it('rejects traversal, symlink escapes, existing outputs and blank inputs before charging', async () => {
  const { root, project, fetch, execute } = await setup()
  await symlink(root, join(project, 'outside'), 'junction')
  await writeFile(join(root, 'secret.png'), 'outside bytes')
  await writeFile(join(project, 'existing.glb'), 'keep this')
  for (const path of ['../outside.glb', 'outside/new.glb', 'existing.glb', 'wrong.obj', '']) {
    await expect(execute('meshy_text_to_3d', { prompt: 'test', path })).rejects.toThrow()
  }
  await expect(execute('meshy_text_to_3d', { prompt: '  ', path: 'blank.glb' })).rejects.toThrow('prompt of 1–800')
  for (const image of ['../secret.png', 'outside/secret.png', 'file:///secret.png', 'https://user:pass@example.test/img.png']) {
    await expect(execute('meshy_image_to_3d', { image, path: 'unused.glb' })).rejects.toThrow()
  }
  expect(await readFile(join(project, 'existing.glb'), 'utf8')).toBe('keep this')
  expect(fetch).not.toHaveBeenCalled()
})
