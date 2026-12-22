/**
 * dsh-mesh-inject — 给外部 agent 开一个「往指定 DSH 会话投递消息」的入口。
 *
 * 背景：`dsh headless --session-id` 只能续 headless 自己建的会话；桌面会话跑在
 * `cordis` agent preset 下，一次性 runner 不组合它，CLI 也无法接管 desktop profile。
 * 但宿主里的 `sessionController.prompt` 不挑 preset——GUI 输入框走的就是它。
 *
 * 用法：
 *   POST /dsh-mesh/inject
 *   { "sessionId": "session-…", "message": "…", "mode": "queue" | "steer",
 *     "wait": true, "timeoutMs": 300000 }
 *   返回 { ok, requestId, sessionId, mode, result, text, waitTimeout, waitError }
 *   `wait` 为真时：投递后等该会话跑完这一轮，把最后一条助手回复放进 `text`。
 *
 * 安全：路由挂在 DSH 自己的回环 Web 服务上（默认 127.0.0.1），由 DSH
 * WebServer 的 auth:'required' 准入拦住未认证请求，并只允许 owner Peer。
 */

const PATH = '/dsh-mesh/inject'
const MAX_BODY = 1024 * 1024
const DEFAULT_WAIT_MS = 300_000
const POLL_MS = 1500

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function rejectNonOwner(res, peer) {
  if (peer?.principal?.kind === 'owner') return false
  sendJson(res, 403, { error: 'forbidden' })
  return true
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch (error) {
        reject(new Error('invalid JSON body: ' + error.message))
      }
    })
    req.on('error', reject)
  })
}

function newRequestId() {
  return 'mesh_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10)
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function textOfMessage(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (typeof part === 'string') parts.push(part)
    else if (part && part.type === 'text' && typeof part.text === 'string') parts.push(part.text)
  }
  return parts.join('\n').trim()
}

/** 表面事件（surface）里消息的位置：可能是 data.message，也可能 data 本身就是消息。 */
function textOfEvent(event) {
  const data = event?.data ?? event?.payload
  return textOfMessage(data?.message ?? data)
}

/**
 * 等「我们这条」消息被处理完：会话空闲、表面日志里最后一条 user/message 是我们这条、
 * 且它之后出现了 assistant 回复。队列里排着别的消息时不会被上一轮结果误判。
 * 返回该轮最后一条助手回复文本；超时抛错。
 */
async function waitForOurTurn(ctx, sessionId, message, timeoutMs) {
  const started = Date.now()
  const expected = message.trim()
  // sessionController.state(request, signal) 的第二个参数必须是 AbortSignal。
  const controller = new AbortController()
  const guard = setTimeout(() => controller.abort(), timeoutMs + 5000)
  try {
    for (;;) {
      if (controller.signal.aborted) throw new Error('aborted')
      if (Date.now() - started > timeoutMs) throw new Error('wait timeout after ' + timeoutMs + 'ms')
      const state = await ctx.sessionController.state({ sessionId }, controller.signal)
      const busy = Boolean(state?.running) || Boolean(state?.queue && state.queue.length)
      if (!busy) {
        const snapshot = await ctx.sessionQuery.readSurface(sessionId)
        const events = Array.isArray(snapshot?.events) ? snapshot.events : []
        // 会话表面里，system-reminder / mnem 之类也会以 user/message 出现，
        // 所以按「内容等于我们这条」定位，不能用最后一条用户消息。
        let userSeq = null
        for (const event of events) {
          if (event?.type !== 'user/message') continue
          if (textOfEvent(event) === expected) userSeq = event.seq
        }
        if (userSeq != null) {
          let reply = ''
          for (const event of events) {
            if (event?.type !== 'assistant/message') continue
            if (event.seq != null && event.seq <= userSeq) continue
            const candidate = textOfEvent(event)
            if (candidate) reply = candidate
          }
          if (reply) return reply
        }
      }
      await delay(POLL_MS)
    }
  } finally {
    clearTimeout(guard)
  }
}

export const inject = ['webServer', 'sessionController', 'sessionQuery']

export function apply(ctx) {
  // 只读调试端点：返回会话最近若干事件的类型/seq/文本，便于排查 wait 匹配。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-mesh/session-tail',
        auth: 'required',
        async handler(req, res, peer) {
          if (rejectNonOwner(res, peer)) return
          try {
            const url = new URL(req.url, 'http://127.0.0.1')
            const sessionId = String(url.searchParams.get('sessionId') || '').trim()
            const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 8, 1), 50)
            if (!sessionId) {
              sendJson(res, 400, { error: 'sessionId is required' })
              return
            }
            const snapshot = await ctx.sessionQuery.readSurface(sessionId)
            const events = Array.isArray(snapshot?.events) ? snapshot.events : []
            const tail = events.slice(-limit).map((event) => ({
              type: event?.type,
              seq: event?.seq,
              text: textOfEvent(event),
            }))
            // 事件日志（结构事件）另取一份，帮助排查消息落在哪里。
            let logTail = []
            try {
              const log = await ctx.sessionQuery.readSession(sessionId)
              logTail = (log?.events || []).slice(-Math.min(limit, 12)).map((event) => ({
                type: event?.type,
                seq: event?.seq,
                raw: JSON.stringify(event?.data ?? event?.payload ?? null).slice(0, 600),
              }))
            } catch {
              /* optional */
            }
            sendJson(res, 200, { ok: true, sessionId, total: events.length, tail, logTail })
          } catch (error) {
            sendJson(res, 500, { error: 'tail-failed', message: String(error?.message || error) })
          }
        },
      }),
    'dsh-mesh-inject: GET /dsh-mesh/session-tail',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: PATH,
        auth: 'required',
        async handler(req, res, peer) {
          if (rejectNonOwner(res, peer)) return
          if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'POST' })
            res.end()
            return
          }
          try {
            const body = await readBody(req)
            const sessionId = String(body.sessionId || '').trim()
            const message = String(body.message || '').trim()
            if (!sessionId || !message) {
              sendJson(res, 400, { error: 'sessionId and message are required' })
              return
            }
            const mode = body.mode === 'steer' ? 'steer' : 'queue'
            const wait = body.wait === true
            const waitMs = Math.min(
              Math.max(Number(body.timeoutMs) || DEFAULT_WAIT_MS, 1000),
              3_600_000,
            )
            const requestId = newRequestId()
            // sessionController.prompt 的第二个参数是 AbortSignal，必须传，否则内部读 undefined。
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), 30000)
            let result
            try {
              result = await ctx.sessionController.prompt(
                {
                  requestId,
                  sessionId,
                  mode,
                  content: [{ type: 'text', text: message }],
                  clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                },
                controller.signal,
              )
            } finally {
              clearTimeout(timer)
            }

            let text = ''
            let waitTimeout = false
            let waitError = null
            if (wait) {
              try {
                text = await waitForOurTurn(ctx, sessionId, message, waitMs)
              } catch (error) {
                waitTimeout = true
                waitError = String(error?.message || error)
              }
            }

            sendJson(res, 200, {
              ok: true,
              requestId,
              sessionId,
              mode,
              result: result ?? null,
              text,
              waitTimeout,
              waitError,
            })
          } catch (error) {
            const message = String(error?.message || error)
            try {
              ctx.logger?.warn?.(new Error('dsh-mesh-inject: ' + message))
            } catch {
              /* logging must never break the response */
            }
            sendJson(res, 500, { error: 'inject-failed', message })
          }
        },
      }),
    'dsh-mesh-inject: POST ' + PATH,
  )
}
