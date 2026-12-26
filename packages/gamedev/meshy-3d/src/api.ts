/**
 * Meshy v2 task creation, polling, and GLB downloads.
 * @module @deepseek-ai/dsh-meshy-3d/src/api
 */
import { setTimeout as wait } from 'node:timers/promises'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'

const USER_AGENT = 'WASD-Engine/1.3.1'
const MAX_GLB_BYTES = 256 * 1024 * 1024
const taskBody = z.object({
  id: z.string().regex(/^[a-zA-Z0-9-]+$/u),
  status: z.enum(['PENDING', 'IN_PROGRESS', 'SUCCEEDED', 'FAILED', 'CANCELED']),
  output: z.object({ model_urls: z.object({ glb: z.string().optional() }).optional() }).nullish(),
})

/** Meshy task identifier. */
export type TaskId = Branded<'meshy.task'>

/** The task fields used to wait for and retrieve a model. */
export interface MeshyTask {
  readonly id: TaskId
  readonly status: z.infer<typeof taskBody>['status']
  readonly glb?: string
  readonly retryAfterMs: number
}

/** Meshy API connection and request limits. */
export interface MeshyApiOptions {
  readonly apiKey: string
  readonly baseUrl?: string
  readonly fetch?: typeof fetch
  readonly requestTimeoutMs?: number
}

/** A Meshy v2 client. */
export class MeshyApi {
  private readonly baseUrl: URL
  private readonly request: typeof fetch
  private readonly requestTimeoutMs: number

  /** @param options - account key, optional test origin and HTTP client, and request timeout. */
  constructor(private readonly options: MeshyApiOptions) {
    this.baseUrl = new URL(options.baseUrl ?? 'https://api.meshy.ai')
    this.request = options.fetch ?? fetch
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60_000
  }

  /**
   * Create a mesh-only model in one paid task.
   * @param prompt - description of the model.
   * @param signal - caller cancellation.
   * @returns the queued task.
   */
  createTextTo3DTask(prompt: string, signal: AbortSignal): Promise<MeshyTask> {
    return this.create('/openapi/v2/text-to-3d', { prompt }, signal)
  }

  /**
   * Create a mesh-only model from one image in one paid task.
   * @param imageUrl - a public image URL or image data URI.
   * @param signal - caller cancellation.
   * @returns the queued task.
   */
  createImageTo3DTask(imageUrl: string, signal: AbortSignal): Promise<MeshyTask> {
    return this.create('/openapi/v2/image-to-3d', { image_url: imageUrl }, signal)
  }

  /**
   * Read a task regardless of its generation endpoint.
   * @param id - the task to read.
   * @param signal - caller cancellation.
   * @returns the current status and available model URL.
   */
  getTask(id: TaskId, signal: AbortSignal): Promise<MeshyTask> {
    return this.task(`/openapi/v2/tasks/${encodeURIComponent(id)}`, { method: 'GET' }, signal)
  }

  /**
   * Wait for an existing task without resubmitting it or attempting to cancel it at Meshy.
   * @param initial - the create response or last task status.
   * @param timeoutMs - total time allowed for polling.
   * @param signal - caller cancellation.
   * @returns the completed task and its GLB URL.
   */
  async pollTaskUntilDone(initial: MeshyTask, timeoutMs: number, signal: AbortSignal): Promise<MeshyTask & { readonly glb: string }> {
    const deadline = AbortSignal.timeout(timeoutMs)
    const polling = AbortSignal.any([signal, deadline])
    let task = initial
    try {
      polling.throwIfAborted()
      while (task.status === 'PENDING' || task.status === 'IN_PROGRESS') {
        await wait(task.retryAfterMs, undefined, { signal: polling })
        task = await this.getTask(initial.id, polling)
      }
    } catch (error) {
      signal.throwIfAborted()
      if (deadline.aborted) throw new HarnessError(`Timed out waiting for Meshy task ${initial.id}; it may still be running.`, 'MESHY_TIMEOUT')
      throw error
    }
    if (task.status !== 'SUCCEEDED') throw new HarnessError(`Meshy task ${initial.id} ended with status ${task.status}.`, 'MESHY_TASK_FAILED')
    if (!task.glb) throw new HarnessError(`Meshy task ${initial.id} returned no GLB.`, 'MESHY_RESPONSE')
    return { ...task, glb: task.glb }
  }

  /**
   * Read the signed model URL without sending the API key.
   * @param glb - a signed Meshy asset URL.
   * @param signal - caller cancellation.
   * @returns the model's bytes.
   */
  async downloadGlb(glb: string, signal: AbortSignal): Promise<Buffer> {
    const url = URL.parse(glb)
    if (url?.origin !== 'https://assets.meshy.ai' || url.username || url.password) {
      throw new HarnessError('Meshy returned an unexpected GLB download URL.', 'MESHY_RESPONSE')
    }
    const response = await this.send(url, { headers: { 'user-agent': USER_AGENT } }, signal, 'download the GLB')
    if (response.body === null) throw new HarnessError('Meshy returned an empty GLB.', 'MESHY_RESPONSE')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > MAX_GLB_BYTES) {
          await reader.cancel()
          throw new HarnessError('The Meshy GLB exceeds the 256 MiB download limit.', 'MESHY_RESPONSE')
        }
        chunks.push(value)
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof HarnessError) throw error
      throw new HarnessError('The Meshy GLB download did not finish.', 'MESHY_REQUEST')
    } finally {
      reader.releaseLock()
    }
    const data = Buffer.concat(chunks, size)
    if (data.byteLength < 12 || data.toString('ascii', 0, 4) !== 'glTF') {
      throw new HarnessError('Meshy did not return a GLB file.', 'MESHY_RESPONSE')
    }
    return data
  }

  private create(path: string, args: Record<string, string>, signal: AbortSignal): Promise<MeshyTask> {
    return this.task(path, {
      method: 'POST',
      body: JSON.stringify({ ...args, ai_model: 'latest', should_texture: false, target_formats: ['glb'] }),
    }, signal)
  }

  private async task(path: string, init: RequestInit, signal: AbortSignal): Promise<MeshyTask> {
    const headers = {
      'authorization': `Bearer ${this.options.apiKey}`,
      'user-agent': USER_AGENT,
      'content-type': 'application/json',
    }
    const action = init.method === 'POST' ? 'create the task' : 'read the task'
    const response = await this.send(new URL(path, this.baseUrl), { ...init, headers }, signal, action)
    let body: unknown
    try {
      body = await response.json()
    } catch {
      signal.throwIfAborted()
      throw new HarnessError(`Meshy did not return readable JSON while trying to ${action}.`, 'MESHY_RESPONSE')
    }
    const task = taskBody.safeParse(body)
    if (!task.success) throw new HarnessError(`Meshy returned an invalid response while trying to ${action}.`, 'MESHY_RESPONSE')
    const delay = Number(response.headers.get('retry-after') ?? '5')
    const glb = task.data.output?.model_urls?.glb
    return {
      id: brandString<TaskId>(task.data.id),
      status: task.data.status,
      ...(glb === undefined ? {} : { glb }),
      retryAfterMs: Number.isInteger(delay) && delay >= 0 ? Math.min(delay, 2_147_483) * 1000 : 5000,
    }
  }

  private async send(url: URL, init: RequestInit, signal: AbortSignal, action: string): Promise<Response> {
    let response: Response
    try {
      response = await this.request(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.requestTimeoutMs)]),
      })
    } catch {
      signal.throwIfAborted()
      throw new HarnessError(`Could not ${action}: the Meshy request failed or timed out.`, 'MESHY_REQUEST')
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new HarnessError(`Could not ${action}: Meshy returned HTTP ${String(response.status)}.`, 'MESHY_REQUEST')
    }
    return response
  }
}
