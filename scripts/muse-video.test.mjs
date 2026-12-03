import test from 'node:test'
import assert from 'node:assert/strict'
import { museVideo } from '../app/build/server/museVideo.mjs'

const fixture = Buffer.from('000000186674797069736F6D', 'hex')
const options = {request:{prompt:'湖面日出',duration:25}, prepareTools:async()=>({}), wait:async()=>{}}
process.env.SUB2API_API_KEY = 'local-test'

test('断线后沿用幂等键并续查原任务，片段按顺序合成', async () => {
  let checkpoint, lost = true, polled = 0
  const posts = [], downloaded = []
  const ctx = {...options, save:async state=>{checkpoint=state}, fetchRequest: async (url, init) => {
    if (init.method === 'POST') {
      posts.push([init.headers['Idempotency-Key'],init.body]); const id = posts.length === 1 ? 'muse_1' : 'muse_'+posts.length
      return Response.json({id},{status:202})
    }
    if (url.endsWith('/content')) { downloaded.push(url); return new Response(fixture) }
    if (posts.length === 2 && lost) { lost=false; throw new Error('模拟服务重启') }
    if (++polled === 1) return new Response('',{status:503})
    if (polled < 240) return Response.json({status:'running'})
    return Response.json({status:'completed'})
  }, merge:async parts=>{assert.deepEqual(parts.map(p=>p.seconds),[10,10,5]);return fixture}}
  await assert.rejects(museVideo(ctx),/模拟服务重启/)
  assert.ok(checkpoint.parts[0].clip);assert.equal(checkpoint.parts[1].id,'muse_2')
  await museVideo({...ctx,checkpoint})
  assert.equal(posts.length,3); assert.equal(downloaded.length,3);assert.equal(new Set(posts.map(p=>p[0])).size,3)
})

test('提交回执丢失时使用相同幂等键和请求体',async()=>{
  let checkpoint; const posts=[]
  const ctx={...options,request:{prompt:'单段',duration:6},save:async state=>{checkpoint=state},fetchRequest:async(url,init)=>{
    if(init.method==='POST'){posts.push([init.headers['Idempotency-Key'],init.body]);if(posts.length===1)throw new Error('回执中断');return Response.json({id:'m1'})}
    return url.endsWith('/content')?new Response(fixture):Response.json({status:'completed'})
  }}
  await assert.rejects(museVideo(ctx),/回执中断/);await museVideo({...ctx,checkpoint});assert.deepEqual(posts[0],posts[1])
})

test('供应商失败或文件已清理时停止，不提交下一段', async()=>{
  for(const expired of [true,false]){
    let posts=0
    await assert.rejects(museVideo({...options, fetchRequest:async(url,init)=>{
      if(init.method==='POST'){posts++;return Response.json({id:'m1'})}
      if(url.endsWith('/content'))return new Response(null,{status:410})
      return Response.json(expired?{status:'completed'}:{status:'failed',text:'模型拒绝'})
    }}),{code:'MEDIA_TASK_FAILED'});assert.equal(posts,1)
  }
})
