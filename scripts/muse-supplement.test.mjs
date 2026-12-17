import test from 'node:test'
import assert from 'node:assert/strict'
import { museSupplement } from '../app/build/server/museSupplement.mjs'

const options = { wait: async () => {} }
process.env.SUB2API_IMAGE_API_KEY = 'test-image-key'
process.env.SUB2API_TTS_API_KEY = 'test-tts-key'

test('生图收到回执后续查原任务，处理临时查询失败与参考图', async () => {
  let checkpoint
  let queries = 0
  const ctx = { ...options, model: 'muse-image', request: { prompt: '场景', images: [{ mimeType: 'image/png', data: 'AAAA' }] },
    save: async data => { checkpoint = data }, fetchRequest: async (url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer test-image-key')
      if (init.method === 'POST') {
        assert.equal(checkpoint.id, undefined)
        assert.equal(new URL(url).search, '?async=1')
        assert.deepEqual(JSON.parse(init.body).images, ['data:image/png;base64,AAAA'])
        return Response.json({ id: 'image_1', poll_url: '/v1/images/tasks/image_1' }, { status: 202 })
      }
      assert.ok(url.endsWith('/v1/images/tasks/image_1'))
      if (++queries === 1) throw new Error('工作室停止')
      if (queries === 2) return new Response(null, { status: 503 })
      return Response.json({ status: 'succeeded', response: { data: [{ b64_json: 'AAAA' }] } })
    } }
  await assert.rejects(museSupplement(ctx), /工作室停止/)
  assert.equal(checkpoint.id, 'image_1')
  assert.deepEqual(await museSupplement({ ...ctx, checkpoint, request: undefined }), [{ type: 'base64', mediaType: 'image', data: 'AAAA' }])
})

test('生图回执丢失时禁止自动重提', async () => {
  const ctx = { ...options, model: 'muse-image', checkpoint: { kind: 'muse-image' }, fetchRequest: async () => assert.fail('禁止重提') }
  await assert.rejects(museSupplement(ctx), /核对 AISenyu 任务历史/)
})

test('配音按原幂等键恢复提交，仅在完成后下载 WAV', async () => {
  let checkpoint
  const posts = []
  const wav = Buffer.from('524946460400000057415645', 'hex')
  const ctx = { ...options, model: 'local-tts', request: { text: '你好', language: 'chinese' },
    save: async data => { checkpoint = data }, fetchRequest: async (url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer test-tts-key')
      if (init.method === 'POST') {
        posts.push([init.headers['Idempotency-Key'], init.body])
        if (posts.length === 1) throw new Error('回执丢失')
        assert.deepEqual(posts[0], posts[1])
        assert.equal(JSON.parse(init.body).voice, 'news_man')
        return Response.json({ id: 'tts_1' }, { status: 202 })
      }
      if (url.endsWith('/content')) return new Response(wav)
      return Response.json({ status: 'completed' })
    } }
  await assert.rejects(museSupplement(ctx), /回执丢失/)
  const [asset] = await museSupplement({ ...ctx, checkpoint, request: undefined })
  assert.equal(asset.mimeType, 'audio/wav')
  assert.deepEqual(asset.data, wav)
})
