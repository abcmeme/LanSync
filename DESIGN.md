# LanSync 架构与协议设计文档

## 1. 产品定位

**LanSync** 是一款面向 **macOS / Windows / Linux** 桌面三端的去中心化局域网文件共享与同步应用（基于 **Tauri 2 + Rust + React 19 / TypeScript**）：

- **零登录、零服务器**：纯局域网 P2P 直连，强制绕过系统代理。
- **自动本机身份 + 随时可改**：启动通过 `whoami` 自动获取系统用户名与电脑名，支持随时修改并立即广播或恢复默认值。
- **共享码隔离与全链路加密**：基于共享码派生鉴权密钥与流加密密钥，不同共享码设备彼此完全不可见、不可访问。
- **只读共享 + 单向拉取/备份**：对外严格只读，服务端不暴露任何写/删接口；本地同步位置默认在单一共享文件夹内，按 `<共享文件夹>/<对方电脑名>/...` 隔离存放，并通过隐藏标记 `.lansync-synced` 彻底防止回环重传。
- **极简双 Tab 交互**：
  - **局域网**：左侧依次展示「我的共享」「全部共享（聚合本机与全部在线电脑，带彩色来源小标签）」「局域网电脑」；右侧支持 **图标 / 列表** 视图切换、单文件同步指示（本机蓝点 / 已同步绿点 / 未同步灰点 / 同步中小进度条）及底部文件进度条。
  - **系统设置**：统一管理单一共享文件夹、共享码、自动同步开关与策略、本机身份与网络状态。

---

## 2. 系统架构

```mermaid
flowchart LR
  subgraph UI["Frontend (React 19 + TypeScript + Tailwind v4)"]
    LanUI["局域网（我的共享 / 全部共享 / 电脑列表 + 图标/列表 + 底部进度条）"]
    SettingsUI["系统设置（共享文件夹 / 共享码 / 自动同步 / 身份 / 网络）"]
  end

  subgraph Bridge["Tauri 2 Bridge (src-tauri)"]
    Cmds["IPC Commands"]
    Evts["Event Bridge"]
  end

  subgraph Core["Rust Core Engine (crates/lansync-core)"]
    Config["Config & OS Identity (whoami)"]
    Crypto["PBKDF2 + HMAC-SHA256 + ChaCha20-Poly1305"]
    Catalog["Single Shared Catalog, Path Guard & Anti-Loop"]
    Discovery["Multi-NIC UDP Broadcast (:45872)"]
    Server["Read-Only Axum P2P Server (:45873)"]
    Client["No-Proxy Streaming Decrypt Client"]
    SyncEng["Incremental Sync Engine & Auto-Sync Scheduler"]
  end

  UI <-->|invoke / listen| Bridge
  Bridge <--> Core
  Discovery <-->|UDP Broadcast| LAN((局域网 LAN))
  Server <-->|TCP Encrypted Stream| LAN
  Client <-->|TCP Encrypted Stream| LAN
```

---

## 3. 安全与通信协议

### 3.1 密钥派生

基于用户设置的共享码 `share_code` 本地缓存派生 64 字节密钥材料：

- `K = PBKDF2-HMAC-SHA256(password = share_code, salt = "lansync.v1.kdf.salt", iterations = 10_000)`
- `auth_key = K[0..32]`：用于 UDP 广播报文及 HTTP 请求头 `HMAC-SHA256` 鉴权。
- `enc_key  = K[32..64]`：用于派生每次 TCP/HTTP 响应流的对称加密密钥。

### 3.2 多网卡 UDP 广播发现（默认端口 `45872`）

- 枚举本机活动非回环 IPv4 网卡（自动过滤链路本地 `169.254.0.0/16` 与 Clash/TUN 虚拟网卡 `198.18.0.0/15`、`utun*`），向各子网定向广播地址及 `255.255.255.255` 定时发送紧凑 JSON 心跳包（每 2 秒一次，变更/启停时立即发送）。
- 启用 `SO_REUSEADDR`（Unix 额外启用 `SO_REUSEPORT`），退出时发送 `"type": "bye"` 报文通知立即离线，超过 9 秒无心跳自动摘除。
- 报文附带随机 `nonce`、时间戳（±300s 时钟偏移容差）与 `HMAC-SHA256` 签名；仅验签通过的同共享码节点进入在线列表。

### 3.3 点对点只读加密传输（默认端口 `45873`，冲突自动回退）

服务端仅暴露只读端点：

| 端点 | 方法 | 说明 |
| --- | --- | --- |
| `/api/v1/info` | `GET` | 节点身份、系统与目录统计 |
| `/api/v1/shares` | `GET` | 已启用的对外共享目录信息 |
| `/api/v1/tree?share_id=&path=` | `GET` | 列出目录直接子项（本地端额外标注每个文件的 `synced` 与 `local_path`） |
| `/api/v1/manifest?share_id=&path=` | `GET` | 递归文件清单（用于增量比对与一键/自动同步） |
| `/api/v1/file?share_id=&path=` | `GET` | 64 KiB 分块流式加密读取单个文件 |

#### 流式分块认证加密帧格式

每次请求由随机 `X-LanSync-Nonce` 派生唯一会话密钥 `req_key = HMAC-SHA256(enc_key, "lansync:stream:v1:" || nonce)`，按每块最多 64 KiB 执行 `ChaCha20-Poly1305` 加密：

```text
Frame: [cipher_len: u32 LE][frame_type: u8][ciphertext + 16B Poly1305 tag]
  - Nonce (12B) = [0, 0, 0, 0] || chunk_index (u64 LE)
  - AAD   (9B)  = chunk_index (u64 LE) || frame_type (u8)
  - frame_type = 0: 明文数据块
  - frame_type = 1: 结束帧，明文为整份文件的 32 字节 SHA-256 摘要（防截断、防篡改）
```

#### 安全防护
- **路径穿越与符号链接防护**：服务端拒绝 `..`、绝对路径、驱动器前缀与空字节，并对解析后路径执行 `canonicalize()` 断言位于共享根目录内。
- **强制绕过系统代理**：客户端使用 `reqwest::Client::builder().no_proxy()`，彻底避免局域网流量误走 Clash/Surge 等代理。
- **macOS 本地网络权限**：`src-tauri/Info.plist` 声明 `NSLocalNetworkUsageDescription` 与 `NSAllowsLocalNetworking = true`。

---

## 4. 单一共享文件夹与防循环同步机制

1. **统一目录布局**：
   - 本机配置单一共享文件夹（默认 `~/LanSync`），本地同步保存目录默认与共享文件夹一致。
   - 同步下来的对端文件自动存放在 `<共享文件夹>/<对方电脑名>/<相对路径>`。
2. **防回环重传**：
   - 写入目标对端目录前自动创建隐藏标记文件 `.lansync-synced`。
   - 对外只读扫描（`scan_folder_stats` / `list_share_tree` / `build_share_manifest`）以及「我的共享」视图均自动跳过包含 `.lansync-synced` 的目录。
   - 目录版本 `catalog_rev` 基于对外共享文件的真实内容指纹（相对路径 + 大小 + mtime 的 SHA-256）计算，写入他人同步目录不会引起 `catalog_rev` 误增或无效广播。
3. **增量跳过与原子落盘**：
   - 比对本地文件大小、远端 `mtime`（±2 秒容差）及本地 `sync_index.json`，一致则直接跳过。
   - 下载先写入同目录 `.lansync.part` 临时文件，校验完整 SHA-256 并同步远端 `mtime` 后原子替换目标文件；支持「覆盖本地旧版本（默认）」与「保留双份历史副本」两种冲突策略。

---

## 5. 跨平台支持矩阵

| 能力 | macOS | Windows | Linux |
| --- | --- | --- | --- |
| 自动读取用户名/电脑名 | `whoami` | `whoami` | `whoami` |
| 多网卡 UDP 广播 | `if-addrs` + `SO_REUSEPORT` | `if-addrs` + `SO_REUSEADDR` | `if-addrs` + `SO_REUSEPORT` |
| 原生文件/目录弹窗 | `tauri-plugin-dialog` | `tauri-plugin-dialog` | `tauri-plugin-dialog` |
| 打开本地目录/文件 | Finder (`tauri-plugin-opener`) | Explorer (`tauri-plugin-opener`) | `xdg-open` (`tauri-plugin-opener`) |
| 配置持久化目录 | `~/Library/Application Support/com.lansync.desktop/` | `%APPDATA%\com.lansync.desktop\` | `~/.config/com.lansync.desktop/` |
| 发行安装包 | `.dmg` (`aarch64` / `x64`) | `-setup.exe` / `.msi` | `.deb` / `.AppImage` / `.rpm` |
