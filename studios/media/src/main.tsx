import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'

interface Status { id: string; title: string; url: string; entryUrl: string; source: string; ready: boolean; startupError?: string }
const id = location.pathname.split('/').filter(Boolean)[1]
const title = id === 'media' ? 'AI短剧工作台' : 'AI剧工作台'
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800'

/** 直接嵌入原应用，服务不可用时显示明确状态并提供重新连接入口。 */
function LaunchApp() {
  const [status, setStatus] = useState<Status>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const appFrame = useRef<HTMLIFrameElement>(null)
  const [connectionRun, setConnectionRun] = useState(0)
  const refresh = () => setConnectionRun(value => value + 1)

  useEffect(() => {
    const controller = new AbortController()
    let retryTimer: ReturnType<typeof setTimeout>
    let attempts = 0
    setLoading(true)
    setError('')

    async function checkStatus() {
      attempts += 1
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
        const response = await fetch('/studio-projects/integrations', { signal, cache: 'no-store' })
        if (!response.ok) throw new Error('无法读取工作室应用状态。')
        const results: Status[] = await response.json()
        const current = results.find(item => item.id === id)
        if (!current || !['http:', 'https:'].includes(new URL(current.url).protocol)) throw new Error('应用连接配置无效。')
        if (controller.signal.aborted) return
        setStatus(current)
        // 启动期间串行检查，服务报告错误时立即停止等待。
        if (!current.ready && !current.startupError && attempts < 10) {
          retryTimer = setTimeout(checkStatus, 2000)
          return
        }
      } catch (cause) {
        if (controller.signal.aborted) return
        setStatus(undefined)
        setError(cause instanceof Error ? cause.message : '应用连接失败。')
      }
      setLoading(false)
    }

    void checkStatus()
    return () => {
      controller.abort()
      clearTimeout(retryTimer)
    }
  }, [connectionRun])
  useEffect(() => {
    if (id !== 'media' || !status?.ready) return
    const appOrigin = new URL(status.url).origin
    const pending = new Set<string>()
    const receive = (event: MessageEvent) => {
      const data = event.data
      if (event.source === window.parent && event.origin === location.origin && ['dsh:studio:resume', 'dsh:studio:state'].includes(data?.type)) {
        appFrame.current?.contentWindow?.postMessage(data, appOrigin)
      } else if (event.source === appFrame.current?.contentWindow && event.origin === appOrigin && ['dsh:studio:discuss', 'dsh:studio:session'].includes(data?.type)
        && typeof data.requestId === 'string' && /^[a-f0-9-]{36}$/.test(data.requestId)
        && (data.type === 'dsh:studio:session' || (typeof data.text === 'string' && data.text.trim() && data.text.length <= 100000))) {
        if (pending.size >= 64) pending.delete(pending.values().next().value!)
        pending.add(data.requestId)
        window.parent.postMessage({ type: data.type, requestId: data.requestId, channelId: data.channelId, text: data.text, action: data.action, directory: data.directory, canvasId: data.canvasId, modelChoice: data.modelChoice }, location.origin)
      } else if (event.source === window.parent && event.origin === location.origin && ['dsh:studio:discussionResult', 'dsh:studio:sessionResult'].includes(data?.type) && pending.delete(data.requestId)) {
        appFrame.current?.contentWindow?.postMessage(data, appOrigin)
      }
    }
    window.addEventListener('message', receive)
    return () => { window.removeEventListener('message', receive); pending.clear() }
  }, [status])
  return <div data-studio-loading={loading ? 'true' : 'false'} className="relative flex h-screen flex-col overflow-hidden">
    {status?.ready && id !== 'media' && <details className="absolute right-28 top-3 z-10 text-sm">
      <summary aria-label="工作台菜单" className={button + ' list-none shadow-sm'}>⋯</summary>
      <nav aria-label="工作台操作" className="absolute right-0 mt-1 flex w-44 flex-col gap-1 rounded-xl border border-slate-200 bg-white p-2 shadow-lg dark:border-slate-700 dark:bg-slate-900">
        <button className={button} disabled={loading} onClick={refresh}>重新连接</button>
        <a className={button} href={status.url + (id === 'film' ? '/drama' : '/#/home')} target="_blank" rel="noreferrer">独立打开 ↗</a>
        {id === 'media' && <a className={button} href="/studio-projects/media?legacy=1">旧选题数据</a>}
      </nav>
    </details>}
    {status?.ready ? <iframe data-studio-app ref={appFrame} title={title + '原应用'} src={status.entryUrl} className="min-h-0 w-full flex-1 border-0 bg-white" allow="clipboard-read; clipboard-write; fullscreen; autoplay" /> :
      <main className="grid min-h-0 flex-1 place-items-center overflow-auto p-6"><section className="max-w-xl rounded-2xl border border-slate-200 bg-white p-7 dark:border-slate-800 dark:bg-slate-900">
        <h1 aria-live="polite" className="text-xl font-semibold">{loading ? '正在打开' + title : '工作台暂未连接'}</h1>
        <p className="mt-3 break-words text-sm leading-7 text-slate-500">{loading ? '正在等待 Toonflow 服务就绪，就绪后会自动打开工作台。' : '请在控制台的工作室列表查看 Toonflow 服务状态，再重新连接。'}{(error || status?.startupError) && <span className="mt-1 block text-xs">{error || status?.startupError}</span>}</p>
        <button className={button + ' mt-4'} disabled={loading} onClick={refresh}>重新连接</button>
        <details className="mt-5 text-sm"><summary className="font-medium">启动帮助</summary><p className="mt-3 text-sm leading-6 text-slate-500">工作室库 0.1.20 及以上版本会自动启动本机服务。启动失败时，可在控制台的工作室列表查看原因并点击「启动」。使用远程服务时，请检查配置的 Toonflow 地址和服务状态。</p></details>
      </section></main>}
  </div>
}
createRoot(document.getElementById('root')!).render(<LaunchApp />)
