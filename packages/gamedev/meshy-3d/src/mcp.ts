/**
 * Project-scoped Meshy tools for native Sessions and connected MCP agents.
 * @module @deepseek-ai/dsh-meshy-3d/src/mcp
 */
import { lstat, open, realpath, rm } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve, win32 } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { GameMcpProvider } from '@deepseek-ai/dsh-game-mcp'
import { callFolder, pathWithin, projectMcpTool, textBlocks, type CallFolders } from '@deepseek-ai/dsh-game-mcp/kit'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { MeshyApi, MeshyTask } from './api.ts'

const MAX_IMAGE_BYTES = 20_000_000
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
}
const OUTPUT = {
  type: 'object', additionalProperties: false, properties: {
    taskId: { type: 'string', required: true },
    path: { type: 'string', required: true },
  },
} as const
const outputPath = { type: 'string', required: true, description: 'A new .glb path relative to the game project, in an existing folder.' } as const

/** Meshy operations and the current Session's project directory. */
export interface MeshyToolHost {
  readonly api: MeshyApi
  readonly pollTimeoutMs: number
  readonly toolTimeoutMs: number
  /**
   * Resolve the project folder of a tool call.
   * @param exec - the current execution.
   * @returns the absolute project folder.
   */
  project(exec: ToolRunContext): Promise<string>
}

function fail(message: string): HarnessError {
  return new HarnessError(message, 'MESHY_PROJECT_FILE')
}

function relativeFile(root: string, path: string): string {
  if (!path.trim() || isAbsolute(path) || win32.isAbsolute(path) || path.includes(':') || path.includes('\\') || path.includes('\0')) {
    throw fail('Use a file path relative to the game project, with / separators.')
  }
  const absolute = resolve(root, path)
  if (!pathWithin(root, absolute)) throw fail('The path must name a file inside the game project.')
  return absolute
}

async function projectPath(root: string, path: string): Promise<string> {
  const actual = await realpath(path).catch(() => { throw fail('The image or output folder does not exist or cannot be opened.') })
  if (pathWithin(root, actual) === undefined) throw fail('The path resolves outside the game project.')
  return actual
}

async function availableGlb(root: string, path: string): Promise<string> {
  const absolute = relativeFile(root, path)
  if (extname(absolute).toLowerCase() !== '.glb') throw fail('The output path must end in .glb.')
  const folder = await projectPath(root, dirname(absolute))
  const target = join(folder, basename(absolute))
  try {
    await lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return target
    throw fail('The output file cannot be accessed.')
  }
  throw fail('The output path already exists; choose a new .glb path.')
}

async function imageSource(root: string, image: string): Promise<string> {
  const url = URL.parse(image)
  if (url !== null) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw fail('Use a public HTTP(S) image URL without credentials, or a project-relative image path.')
    }
    return url.href
  }
  const absolute = relativeFile(root, image)
  const type = IMAGE_TYPES[extname(absolute).toLowerCase()]
  if (type === undefined) throw fail('Use a JPEG, PNG, or WebP image.')
  const source = await projectPath(root, absolute)
  if (!(await lstat(source)).isFile()) throw fail('The image path must name a file.')
  const handle = await open(source, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_IMAGE_BYTES) throw fail('The image must be a non-empty file of at most 20 MB.')
    const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(stat.size + 1), 0, stat.size + 1, 0)
    if (bytesRead !== stat.size) throw fail('The image changed while it was being read.')
    return `data:${type};base64,${buffer.toString('base64', 0, bytesRead)}`
  } finally {
    await handle.close()
  }
}

async function saveGlb(path: string, data: Buffer): Promise<void> {
  const handle = await open(path, 'wx').catch(() => { throw fail('Could not create the GLB; check the output folder and choose an unused path.') })
  let written = false
  try {
    await handle.writeFile(data)
    written = true
  } finally {
    await handle.close()
    if (!written) await rm(path, { force: true })
  }
}

async function generate(
  host: MeshyToolHost, exec: ToolRunContext, path: string, request: { prompt: string } | { image: string },
): Promise<{ taskId: string; path: string }> {
  const root = await realpath(await host.project(exec))
  await availableGlb(root, path)
  let task: MeshyTask
  if ('prompt' in request) {
    const prompt = request.prompt.trim()
    if (!prompt || Array.from(prompt).length > 800) throw new HarnessError('Give Meshy a prompt of 1–800 characters.', 'MESHY_INPUT')
    task = await host.api.createTextTo3DTask(prompt, exec.signal)
  } else {
    const imageUrl = await imageSource(root, request.image.trim())
    task = await host.api.createImageTo3DTask(imageUrl, exec.signal)
  }
  const completed = await host.api.pollTaskUntilDone(task, host.pollTimeoutMs, exec.signal)
  const data = await host.api.downloadGlb(completed.glb, exec.signal)
  const target = await availableGlb(root, path)
  exec.signal.throwIfAborted()
  await saveGlb(target, data)
  return { taskId: completed.id, path: pathWithin(root, target) ?? path }
}

/**
 * Define both paid write tools for one Session or MCP project resolver.
 * @param host - Meshy client, time limits, and resolver.
 * @returns the text and image generation tools.
 */
export function meshyToolDefinitions(host: MeshyToolHost): ToolDefinition[] {
  const output = {
    schema: OUTPUT,
    render: (_args: unknown, value: { path: string; taskId: string }) => textBlocks(`Saved ${value.path} (Meshy task ${value.taskId}).`),
  }
  return [defineTool({
    name: 'meshy_text_to_3d',
    description: 'Generate an untextured 3D model from a text description and save it as a GLB in the game project. Spends credits on the user’s Meshy account.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Describe the 3D model in up to 800 characters.' },
      path: outputPath,
    },
    output,
    timeoutMs: host.toolTimeoutMs,
    execute: (args, exec) => generate(host, exec, args.path, { prompt: args.prompt }),
  }), defineTool({
    name: 'meshy_image_to_3d',
    description: 'Generate an untextured 3D model from one reference image and save it as a GLB in the game project. Sends the image to Meshy and spends credits on the user’s Meshy account.',
    parameters: {
      image: { type: 'string', required: true, description: 'Public HTTP(S) image URL or project-relative path to a JPEG, PNG, or WebP image.' },
      path: outputPath,
    },
    output,
    timeoutMs: host.toolTimeoutMs,
    execute: (args, exec) => generate(host, exec, args.path, { image: args.image }),
  })]
}

/**
 * Offer the paid write tools for agents connected to the local game MCP server.
 * @param host - Meshy client, time limits, and Session resolver.
 * @returns the Meshy provider.
 */
export function meshyMcpProvider(host: MeshyToolHost): GameMcpProvider {
  const folders: CallFolders = new WeakMap()
  const tools = meshyToolDefinitions({
    ...host,
    project: async exec => callFolder(await host.project(exec), folders, exec),
  }).map(definition => ({ ...projectMcpTool(definition, folders, () => []), readOnly: false }))
  return {
    id: 'meshy',
    title: 'Meshy',
    description: 'Generate GLB models from text or an image using your Meshy credits.',
    instructions: 'Choose a new project-relative .glb path in an existing folder. Both Meshy tools spend credits on your account.',
    tools: () => tools,
    status: () => Promise.resolve({ state: 'ready' }),
  }
}
