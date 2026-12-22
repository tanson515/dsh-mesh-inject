# dsh-mesh-inject 变更记录

日期为 Asia/Shanghai（UTC+8）。

## 1.1.0 — 2026-12-22

- 首次发布到 npm 与 DSH 插件市场（移除 `private`，补齐包元数据）。
- 路由接入 DSH 宿主准入：注册时声明 `auth: 'required'`，handler 只接受 owner Peer；要求 DSH `>=0.2.3`。
- 保留 `POST /dsh-mesh/inject` 与只读 `GET /dsh-mesh/session-tail` 的路径和请求/响应格式不变。

## 1.0.0 — 2026-12-07

- 首个版本：向指定 DSH 会话投递消息（支持桌面会话），附带会话 tail 调试端点。
