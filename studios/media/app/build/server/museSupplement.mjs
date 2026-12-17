import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const origin = 'https://api.aisenyu.com'
const maxBytes = 100 * 1024 * 1024
const failed = message => Object.assign(new Error(message), { code: 'MEDIA_TASK_FAILED' })

function imageBody(request) {
  const images = (request.images ?? []).map(image => `data:${image.mimeType};base64,${image.data}`)
  return { model: 'muse-image', prompt: request.prompt, n: 1, response_format: 'url', ...(images.length ? { images } : {}) }
}

function speechBody(request) {
  if (request.audios?.length || request.images?.length) throw failed('local-tts 仅支持文字配音')
  if ([...request.text.replace(/\s/g, '')].length > 1000) throw failed('每次配音最多支持 1000 个非空白字符')
  const language = request.language || 'auto'
  if (!['auto', 'chinese', 'english', 'japanese', 'korean'].includes(language)) throw failed('请选择 auto、chinese、english、japanese 或 korean')
  return { model: 'local-tts', voice: request.voice || 'news_man', text: request.text, language }
}

async function readWav(response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes) throw failed('配音文件超过 100 MB')
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks, size)
  if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') throw failed('配音下载结果不是 WAV 文件')
  return [{ type: 'binary', mediaType: 'audio', mimeType: 'audio/wav', data }]
}

export async function museSupplement({ model, request, checkpoint, save, signal, fetchRequest = fetch, wait = delay }) {
  const isImage = model === 'muse-image'
  if (!isImage && model !== 'local-tts') throw failed('不支持的 AISenyu 模型')
  const apiKey = (isImage ? process.env.SUB2API_IMAGE_API_KEY : process.env.SUB2API_TTS_API_KEY)?.trim()
    || process.env.SUB2API_API_KEY?.trim()
  if (!apiKey) throw failed('请为 AISenyu 服务配置对应分组的密钥并重启 Toonflow')
  const submitPath = isImage ? '/v1/images/generations?async=1' : '/v1/audio/tts/tasks'
  const taskPrefix = isImage ? '/v1/images/tasks/' : '/v1/audio/tts/tasks/'
  const state = checkpoint ? { ...checkpoint } : { kind: model, ...(isImage ? {} : { key: randomUUID(), body: speechBody(request) }) }
  if (state.kind !== model) throw failed('任务模型与恢复记录不匹配')

  const call = (path, init = {}, timeout = 30000) => {
    const deadline = timeout ? AbortSignal.timeout(timeout) : undefined
    const requestSignal = signal && deadline ? AbortSignal.any([signal, deadline]) : signal ?? deadline
    return fetchRequest(origin + path, { ...init, redirect: 'error', signal: requestSignal,
      headers: { Authorization: `Bearer ${apiKey}`, ...init.headers } })
  }
  const pause = () => wait(3000, undefined, { signal })
  async function get(path, read, timeout) {
    for (;;) {
      let response
      try {
        response = await call(path, {}, timeout)
        if (response.ok) return await read(response)
      } catch (error) {
        signal?.throwIfAborted()
        if (!(error instanceof TypeError || error.name === 'TimeoutError')) throw error
      }
      if (response && !response.ok) {
        await response.body?.cancel()
        if (response.status === 410) throw failed('生成文件已过期')
        if (![408, 429, 500, 502, 503, 504].includes(response.status)) throw new Error(`查询任务失败（HTTP ${response.status}）`)
      }
      await pause()
    }
  }

  if (!state.id) {
    // 生图接口不保证幂等，失去回执时锁住原任务，避免再次扣费。
    if (isImage && checkpoint) throw failed('生图提交回执未保存，请先核对 AISenyu 任务历史')
    const body = isImage ? imageBody(request) : state.body
    await save?.({ ...state })
    const headers = { 'Content-Type': 'application/json' }
    if (!isImage) headers['Idempotency-Key'] = state.key
    const response = await call(submitPath, { method: 'POST', headers, body: JSON.stringify(body) }, isImage ? 0 : 30000)
    if (response.status !== 202) {
      await response.body?.cancel()
      const message = `提交任务失败（HTTP ${response.status}）`
      if ([400, 401, 402, 403, 404, 422].includes(response.status)) throw failed(message)
      throw new Error(message)
    }
    const { id, poll_url: pollUrl } = await response.json()
    if (typeof id !== 'string' || !/^[\w-]{1,200}$/.test(id)) throw new Error('提交回执缺少任务编号，请核对 AISenyu 任务历史')
    const expected = taskPrefix + id
    const receiptUrl = new URL(isImage && pollUrl ? pollUrl : expected, origin)
    if (receiptUrl.origin !== origin || receiptUrl.pathname !== expected || receiptUrl.search || receiptUrl.hash) throw new Error('供应商返回了无效的查询地址')
    state.id = id
    state.pollPath = receiptUrl.pathname
    if (!isImage) delete state.body
    await save?.({ ...state })
  }

  const path = taskPrefix + state.id
  if (!/^[\w-]{1,200}$/.test(state.id) || state.pollPath !== path) throw failed('恢复记录中的任务编号无效')
  for (;;) {
    const job = await get(path, response => response.json())
    if (job.status === (isImage ? 'succeeded' : 'completed')) {
      if (!isImage) return get(`${path}/content`, readWav, 120000)
      const output = job.data?.[0] ?? job.response?.data?.[0]
      if (output?.url) return [{ type: 'url', mediaType: 'image', url: output.url }]
      if (output?.b64_json) return [{ type: 'base64', mediaType: 'image', data: output.b64_json }]
      throw failed('生图任务已结束，接口未返回图片')
    }
    if (['failed', 'cancelled', 'canceled', 'expired'].includes(job.status)) {
      throw failed(job.last_error || job.response?.error?.message || job.error_code || job.error?.message || `任务已结束（${job.status}）`)
    }
    if (!['queued', 'running'].includes(job.status)) throw new Error(`未知任务状态（${job.status}）`)
    await pause()
  }
}
