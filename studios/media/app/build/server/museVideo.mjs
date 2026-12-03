import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const exec = promisify(execFile)
const endpoint = 'https://api.aisenyu.com/v1/videos'
const maxBytes = 100 * 1024 * 1024
const failed = message => Object.assign(new Error(message), { code: 'MEDIA_TASK_FAILED' })

function makePlan(request) {
  const seconds = request.duration ?? 10
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) throw failed('请选择 1 至 60 秒的视频时长')
  const ratio = request.ratio || 'auto'
  const resolution = (request.resolution || '720p').toLowerCase()
  if (!['auto', '16:9', '9:16', '1:1'].includes(ratio) || !['720p', '1080p'].includes(resolution)) throw failed('Muse 不支持所选画幅或分辨率')
  const images = (request.images || []).map(image => `data:${image.mimeType};base64,${image.data}`)
  const body = { model: 'muse-video', prompt: request.prompt, aspect_ratio: ratio, resolution, ...(images.length ? {images} : {}) }
  const parts = Array.from({length: Math.ceil(seconds / 10)}, (_, i) => ({ seconds: Math.min(10, seconds - 10*i), key: randomUUID() }))
  return { kind: 'muse-video-v1', body, parts }
}

async function readClip(response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes) throw failed('Muse 片段超过 100 MB')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks, size)
  if (bytes.toString('ascii', 4, 8) !== 'ftyp') throw new Error('Muse 下载未返回 MP4，请恢复原任务')
  return bytes
}

async function stitch(parts, tools, signal) {
  const dir = await mkdtemp(join(tmpdir(), 'toonflow-muse-'))
  const options = {cwd: dir, signal, windowsHide: true, maxBuffer: 1024 * 1024}
  const run = args => exec(tools.ffmpeg, ['-nostdin', '-loglevel', 'error', '-y', ...args], options)
  try {
    let width, height
    for (const [i, part] of parts.entries()) {
      const input = `source-${i}.mp4`
      await writeFile(join(dir, input), Buffer.from(part.clip.split(',')[1], 'base64'))
      const probe = await exec(tools.ffprobe, ['-v','error','-show_entries','stream=codec_type,width,height','-of','json',input], options)
      const streams = JSON.parse(probe.stdout).streams
      const video = streams.find(stream => stream.codec_type === 'video')
      if (!video) throw new Error(`第 ${i+1} 段没有视频轨道`)
      width ??= 2 * Math.floor(video.width / 2)
      height ??= 2 * Math.floor(video.height / 2)
      const audio = streams.some(stream => stream.codec_type === 'audio')
      // 固定画幅、帧率及音轨，补齐 Muse 允许的时长误差后再拼接。
      const vf = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,tpad=stop_mode=clone:stop_duration=${part.seconds}`
      await run(['-i',input,...(audio ? [] : ['-f','lavfi','-i','anullsrc=r=48000:cl=stereo']),'-map','0:v:0','-map',audio?'0:a:0':'1:a:0','-vf',vf,'-af','apad','-t',String(part.seconds),'-c:v','libx264','-pix_fmt','yuv420p','-preset','veryfast','-c:a','aac','-ar','48000','-ac','2',`part-${i}.mp4`])
    }
    await writeFile(join(dir,'list.txt'), parts.map((part,i) => `file 'part-${i}.mp4'\nduration ${part.seconds}`).join('\n'))
    await run(['-f','concat','-safe','1','-i','list.txt','-c','copy','-movflags','+faststart','result.mp4'])
    const out = join(dir,'result.mp4')
    if ((await stat(out)).size > maxBytes) throw new Error('成片超过工作室的 100 MB 上限')
    return await readFile(out)
  } finally { await rm(dir, {recursive:true, force:true}) }
}

export async function museVideo({request, checkpoint, save, signal, prepareTools, fetchRequest = fetch, wait = delay, merge = stitch}) {
  const apiKey = process.env.SUB2API_API_KEY?.trim()
  if (!apiKey) throw new Error('请在 Toonflow 服务环境中设置 SUB2API_API_KEY 后重启服务')
  const plan = checkpoint ?? makePlan(request)
  if (plan.kind !== 'muse-video-v1' || !plan.body || !Array.isArray(plan.parts) || !plan.parts.length || plan.parts.length > 6) throw new Error('Muse 任务记录无效')
  const tools = plan.parts.length > 1 ? await prepareTools(signal) : undefined
  const persist = () => save?.(structuredClone(plan))
  if (!checkpoint) await persist()
  async function call(path, init = {}, timeout = 30000) {
    const deadline = AbortSignal.timeout(timeout)
    return fetchRequest(endpoint + path, {...init, redirect:'error', headers:{Authorization:`Bearer ${apiKey}`, ...init.headers}, signal:signal ? AbortSignal.any([signal, deadline]) : deadline})
  }
  const pause = () => wait(3000, undefined, {signal})
  async function get(path, content = false) {
    for (;;) {
      let res
      try {
        res = await call(path, {}, content ? 120000 : 30000)
        if (res.ok) return content ? await readClip(res) : await res.json()
      } catch (err) {
        signal?.throwIfAborted()
        if (!(err instanceof TypeError || ['TimeoutError','AbortError'].includes(err.name))) throw err
      }
      if (res && !res.ok) {
        await res.body?.cancel()
        if (res.status === 410) throw failed('Muse 视频已过期清理，请核对原任务')
        if (![408,429,500,502,503,504].includes(res.status)) throw new Error(`查询 Muse 任务失败（HTTP ${res.status}）`)
      }
      await pause()
    }
  }
  for (const [i, part] of plan.parts.entries()) {
    signal?.throwIfAborted()
    if (part.clip) continue
    if (!part.id) {
      const body = {...plan.body, duration:part.seconds}
      if (plan.parts.length > 1) body.prompt += `\n这是连续视频的第 ${i+1}/${plan.parts.length} 段，表现第 ${i*10} 至 ${i*10+part.seconds} 秒的进展，保持主体和画风一致。`
      const res = await call('', {method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':part.key},body:JSON.stringify(body)})
      if (!res.ok) throw new Error(`第 ${i+1} 段提交返回 HTTP ${res.status}，恢复时沿用原幂等标识`)
      const {id} = await res.json()
      if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw new Error('Muse 回执缺少有效任务编号，请恢复原任务')
      part.id = id
      await persist()
    }
    const path = '/' + encodeURIComponent(part.id)
    for (;;) {
      const task = await get(path)
      if (task.status === 'completed') break
      if (['failed','cancelled','canceled','expired'].includes(task.status) || task.error?.code === 'task_outcome_unknown') throw failed(`第 ${i+1} 段（${part.id}）：${task.text || task.error?.message || task.failure_reason || task.status}`)
      if (!['queued','running','in_progress','pending','processing'].includes(task.status)) throw new Error(`Muse 返回未知状态：${task.status}`)
      await pause()
    }
    const bytes = await get(path + '/content', true)
    part.clip = 'data:video/mp4;base64,' + bytes.toString('base64')
    await persist()
  }
  const data = tools ? await merge(plan.parts, tools, signal) : Buffer.from(plan.parts[0].clip.split(',')[1], 'base64')
  return [{type:'binary', mediaType:'video', mimeType:'video/mp4', data}]
}
