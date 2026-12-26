import { describe, expect, it, vi } from 'vitest'
import { MeshyApi } from '../src/api.ts'

const signal = new AbortController().signal
const GLB_URL = 'https://assets.meshy.ai/tasks/model.glb?signature=fixture'
const GLB = Buffer.from('glTF01020304', 'ascii')

function response(status: string, output: unknown = null): Response {
  return Response.json({ id: 'task-42', status, output }, { headers: { 'retry-after': '0' } })
}

describe('Meshy API v2', () => {
  it('sends authenticated creates, polls the shared Tasks endpoint, and downloads without credentials', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response('PENDING'))
      .mockResolvedValueOnce(response('IN_PROGRESS'))
      .mockResolvedValueOnce(response('SUCCEEDED', { model_urls: { glb: GLB_URL } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(GLB)))
      .mockResolvedValueOnce(response('PENDING'))
    const api = new MeshyApi({ apiKey: 'fixture-key', baseUrl: 'https://example.test', fetch })
    const text = await api.createTextTo3DTask('stone chest', signal)
    const completed = await api.pollTaskUntilDone(text, 1000, signal)
    expect(completed).toMatchObject({ status: 'SUCCEEDED', glb: GLB_URL })
    expect(await api.downloadGlb(completed.glb, signal)).toEqual(GLB)
    await api.createImageTo3DTask('https://example.test/stone.png', signal)
    const requests = fetch.mock.calls.map(([url, init]) => ({
      url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      method: init?.method, headers: new Headers(init?.headers), body: init?.body,
    }))
    expect(requests.map(item => item.url)).toEqual([
      'https://example.test/openapi/v2/text-to-3d', 'https://example.test/openapi/v2/tasks/task-42',
      'https://example.test/openapi/v2/tasks/task-42', GLB_URL, 'https://example.test/openapi/v2/image-to-3d',
    ])
    expect(requests.map(item => item.method)).toEqual(['POST', 'GET', 'GET', undefined, 'POST'])
    expect(requests.map(item => item.headers.get('user-agent'))).toEqual(Array.from({ length: 5 }, () => 'WASD-Engine/1.3.1'))
    expect(requests.map(item => item.headers.get('authorization'))).toEqual(['Bearer fixture-key', 'Bearer fixture-key', 'Bearer fixture-key', null, 'Bearer fixture-key'])
    const defaults = { ai_model: 'latest', should_texture: false, target_formats: ['glb'] }
    expect(requests[0]?.body).toBe(JSON.stringify({ prompt: 'stone chest', ...defaults }))
    expect(requests[4]?.body).toBe(JSON.stringify({ image_url: 'https://example.test/stone.png', ...defaults }))
  })

  it('does not retry rejected creates and does not expose response body contents', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ message: 'fixture-key' }, { status: 401 }))
    const api = new MeshyApi({ apiKey: 'fixture-key', fetch })
    await expect(api.createTextTo3DTask('chest', signal)).rejects.toThrow('Could not create the task: Meshy returned HTTP 401.')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['FAILED', 'CANCELED', 'SUCCEEDED'])('reports final %s without a GLB', async (status) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response(status))
    const api = new MeshyApi({ apiKey: 'fixture-key', fetch })
    const task = await api.createTextTo3DTask('chest', signal)
    await expect(api.pollTaskUntilDone(task, 1000, signal)).rejects.toThrow(status === 'SUCCEEDED' ? 'returned no GLB' : `ended with status ${status}`)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('times out before the next poll and respects caller cancellation', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ id: 'task-42', status: 'PENDING' }))
    const api = new MeshyApi({ apiKey: 'fixture-key', fetch })
    const task = await api.createTextTo3DTask('chest', signal)
    await expect(api.pollTaskUntilDone(task, 10, signal)).rejects.toThrow('task-42; it may still be running')
    const stop = new AbortController()
    stop.abort(new Error('Caller stopped'))
    await expect(api.pollTaskUntilDone(task, 1000, stop.signal)).rejects.toThrow('Caller stopped')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('rejects unsupported download hosts, empty downloads and invalid status JSON', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null))
      .mockResolvedValueOnce(Response.json({ id: 'task-42', status: 'OTHER' }))
    const api = new MeshyApi({ apiKey: 'fixture-key', fetch })
    await expect(api.downloadGlb('https://example.test/model.glb', signal)).rejects.toThrow('unexpected GLB download URL')
    await expect(api.downloadGlb(GLB_URL, signal)).rejects.toThrow('empty GLB')
    await expect(api.createTextTo3DTask('chest', signal)).rejects.toThrow('invalid response')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
