# dsh-mesh-inject

[DeepSeek Harness](https://github.com/deepseek-ai) 的 Host 插件：给外部程序开一个
「往指定 DSH 会话投递消息」的 HTTP 入口。配合 [agent-mesh](../agent-mesh) 使用，
让别的 agent 能在你指定的 DSH 桌面会话里继续工作。

## 解决什么问题

DSH 的会话绑定 agent preset：

- `dsh headless --session-id` 只能续 headless 自己创建的会话；
- 桌面会话运行在 `cordis` preset 下，一次性 runner 不组合它，直接拒绝：
  `runs under agent preset "cordis", which the one-shot runner does not compose`；
- `--profile desktop` 被 Electron 独占，CLI 也进不去。

但宿主里的 `sessionController.prompt` 不挑 preset——GUI 输入框走的就是它。
本插件把它暴露成 HTTP，于是桌面会话也能被外部投递消息、继续干活。

## 安装

需要 DSH `>= 0.2.3`。

从 npm 或插件市场（Discover / dshmarket）安装：

```sh
dsh plugin add dsh-mesh-inject
```

或从 GitHub 安装：

```sh
dsh plugin add github:tanson515/dsh-mesh-inject
```

在 DSH 里安装本地目录：**设置 → 插件 → 添加插件**，选择本仓库目录；
或由 agent 用 `plugin_manager install_bundle` 指向该目录。安装后插件行显示「Mesh 会话投递」。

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

| 字段 | 说明 |
|---|---|
| `sessionId` | 目标会话 id（DSH 会话目录名，形如 `session-<uuid>`） |
| `message` | 投递的文本 |
| `mode` | `queue`（默认，排队到下一条用户消息）或 `steer`（插话） |
| `wait` | 为真时等这一轮跑完，把最后一条助手回复放进 `text` |
| `timeoutMs` | `wait` 的超时，默认 300000，夹取范围 1000–3600000 |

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

等待超时仍算投递成功：`text` 为空、`waitTimeout: true`、`waitError` 说明原因。

`wait` 的匹配按投递内容**严格相等**：短时间内重复投递同一段文本时，会匹配到最后一条；需要区分请给每条消息加唯一前缀。

## 只读调试端点

```
GET /dsh-mesh/session-tail?sessionId=session-…&limit=8
```

返回该会话表面事件的 `type/seq/text` 与最近结构事件，便于确认消息是否被处理、轮次是否结束。

## 实现要点

- `ctx.webServer.register({ kind: 'exact', path, handler })` 注册路由
- `ctx.sessionController.prompt(request, signal)` 投递（第二个参数必须是 `AbortSignal`）
- `ctx.sessionQuery.readSurface(sessionId)` 读消息；会话日志里 `system-reminder`、runtime memory
  等也以 `user/message` 出现，因此等待时按**消息内容**匹配自己投递的那条

## 安全

- 需要 DSH `>= 0.2.3`：路由声明 `auth: 'required'`，由 DSH WebServer 的准入检查拦截未认证请求，并在 handler 中只允许 owner Peer
- 路由跟随 DSH 的 Web 服务，默认只听 `127.0.0.1`
- 不做额外应用层 token：外部 agent-mesh 调用需要携带已认证的 DSH 会话凭据（否则返回 401/403）；跨机暴露前请自行加 TLS/反代和鉴权

## License

MIT
