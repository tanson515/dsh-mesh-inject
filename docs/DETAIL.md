# Mesh 会话投递

给外部程序（主要是 agent-mesh）开一个往指定 DSH 会话投递消息的 HTTP 入口。

## 为什么需要

`dsh headless --session-id` 只能续 headless 自己创建的会话。桌面会话运行在 `cordis` agent preset 下，
一次性 runner 不组合该 preset，CLI 也无法接管 desktop profile。宿主的 `sessionController.prompt`
不挑 preset，因此由插件把这条能力暴露成 HTTP。

## 用法

```
POST http://127.0.0.1:3560/dsh-mesh/inject
content-type: application/json

{
  "sessionId": "session-8f2c…",
  "message": "继续把测试跑完",
  "mode": "queue",
  "wait": true,
  "timeoutMs": 300000
}
```

`mode` 可选 `queue`（默认，排队到下一条用户消息）或 `steer`（插话，打断当前轮）。
`wait` 为真时，投递后等该会话把这一轮跑完，把最后一条助手回复放进 `text`；`timeoutMs` 默认 300000，夹取范围 1000–3600000。

成功返回：

```json
{
  "ok": true,
  "requestId": "mesh_…",
  "sessionId": "session-…",
  "mode": "queue",
  "result": { "accepted": true },
  "text": "测试已跑完，全部通过。",
  "waitTimeout": false,
  "waitError": null
}
```

- `wait:false` 时 `text` 为空、`waitTimeout` 为 false。
- 等待超时：`text` 为空、`waitTimeout:true`、`waitError` 说明原因（但仍算投递成功）。
- 缺字段返回 400，注入失败返回 500（`error: "inject-failed"` 与 `message`）。

## 只读调试端点

```
GET /dsh-mesh/session-tail?sessionId=session-…&limit=8
```

返回该会话表面事件的 `type/seq/text` 与最近结构事件，便于排查投递是否被处理、轮次是否结束。

## 限制

- `wait` 只等“我们这条消息所在轮次”结束：会话空闲、表面日志里能找到与投递内容相同的 user/message、
  且其后有 assistant 回复。队列里排着别人的消息时不会误取上一轮结果。
- 会话必须存在；不存在的 id 会返回 500。
- 路由跟随 DSH 的 Web 服务，仅本机回环可达。
- 需要 DSH `>= 0.2.3`；路由使用 `auth: 'required'` 并只允许 owner Peer，未认证调用返回 401/403。
