# LanSync — 去中心化局域网文件共享与同步软件设计文档

## 1. 产品定位与核心目标

**LanSync** 是一款面向 **macOS / Windows / Linux** 桌面三端的去中心化局域网文件传输与同步工具（基于 **Tauri 2 + Rust + React/TypeScript**）：

- **零登录、零服务器**：无需账号注册，无需中心服务器，纯局域网 P2P 直连。
- **自动读取并可编辑本机身份**：首次启动自动读取操作系统用户名与主机/电脑名，界面随时可改。
- **共享码隔离与安全通信**：通过局域网共享码（Share Code）自动配对同组设备；共享码不以明文广播，而是派生鉴权密钥与流加密密钥，确保同局域网非授权设备既不可见也无法窃听或读取文件。
- **只读共享 + 单向拉取/备份**：每台设备对外以严格**只读**模式共享指定本地目录；同共享码设备可浏览对方目录树、单文件/文件夹点击同步、整机一键同步，也可开启**自动同步**（结合文件系统实时监听与定时轮询增量拉取），**绝不修改或删除对方电脑上的任何文件**。
- **实时同步进度与状态闭环**：全程展示实时进度百分比、传输速率、预计剩余时间（ETA）、当前传输文件、跳过/完成/失败统计、可随时取消、同步完成通知与历史记录。

---

## 2. 系统总体架构

```mermaid
flowchart LR
  subgraph UI["Frontend (React 19 + TS + Tailwind v4)"]
    PeersUI["局域网设备与远程浏览器"]
    SharesUI["本地只读共享与保存目录"]
    TransferUI["实时进度与同步历史"]
    SettingsUI["身份 / 共享码 / 自动同步设置"]
  end

  subgraph Bridge["Tauri 2 Bridge (src-tauri)"]
    Cmds["IPC Commands"]
    Evts["Event Emitter (10Hz throttled)"]
  end

  subgraph Core["Rust Core Engine (crates/lansync-core)"]
    Config["Config & OS Identity (whoami)"]
    Crypto["PBKDF2 + HMAC-SHA256 + ChaCha20-Poly1305"]
    Catalog["Local Catalog & FS Watcher (notify)"]
    Discovery["Multi-NIC UDP Broadcast Discovery"]
    Server["Read-Only Axum P2P File Server"]
    Client["Encrypted Streaming P2P Client"]
    SyncEng["Sync Engine & Auto-Sync Scheduler"]
  end

  UI <-->|invoke / listen| Bridge
  Bridge <--> Core
  Discovery <-->|UDP Broadcast :45872| LAN((局域网 LAN))
  Server <-->|TCP Encrypted Stream| LAN
  Client <-->|TCP Encrypted Stream| LAN
```

### 技术栈选型

| 层级 | 技术选型 | 选型理由 |
| --- | --- | --- |
| 桌面壳与跨平台打包 | **Tauri 2** | 原生系统 WebView，安装包体积小（约数 MB），天然支持 macOS (`.dmg`/`.app`)、Windows (`.msi`/`.exe`)、Linux (`.AppImage`/`.deb`) |
| 核心网络与同步引擎 | **Rust (`lansync-core`)** | 高性能异步 I/O (`tokio`)，内存安全，单线程极低占用，可独立进行多节点集成测试 |
| 局域网发现 | **UDP 广播 (`socket2` + `if-addrs`)** | 枚举所有活动 IPv4 网卡的定向子网广播地址与全局广播 `255.255.255.255`，兼容多网卡/macOS/Windows/Linux |
| 安全与加密 | **PBKDF2 + HMAC-SHA256 + ChaCha20-Poly1305** | 零证书配置，共享码不明文传输，支持大文件 64 KiB 分块流式认证加密 + 防截断/防重放 + SHA-256 端到端校验 |
| 文件变更监听 | **`notify` 跨平台 Watcher** | 监听本地共享目录变动，自动递增 `catalog_rev` 并立即广播触发对端增量自动同步 |
| 前端界面 | **React 19 + TypeScript + Tailwind CSS v4 + Lucide** | 现代桌面应用质感、高响应实时进度渲染 |

---

## 3. 核心协议设计

### 3.1 密钥派生（基于共享码）

用户输入共享码 `share_code` 后，本地缓存派生 64 字节密钥材料：

- `K = PBKDF2-HMAC-SHA256(password = share_code, salt = "lansync.v1.kdf.salt", iterations = 10_000)`
- `auth_key = K[0..32]`：用于 UDP 广播报文及 HTTP 请求头 HMAC-SHA256 鉴权。
- `enc_key  = K[32..64]`：用于每次 TCP/HTTP 响应流的对称加密派生。

### 3.2 UDP 广播发现协议（默认端口 `45872`）

每 2 秒（以及配置修改、本地目录变更、应用退出时）向所有活动非回环 IPv4 网卡的子网广播地址与 `255.255.255.255` 发送紧凑 JSON 报文：

```json
{
  "v": 1,
  "type": "announce",
  "node_id": "550e8400-e29b-41d4-a716-446655440000",
  "username": "alice",
  "device_name": "Alice-MacBook-Pro",
  "os": "macos",
  "tcp_port": 54321,
  "catalog_rev": 7,
  "share_count": 2,
  "file_count": 48,
  "total_bytes": 182930412,
  "nonce": "a3f9c1208b14e7d2",
  "ts": 1735558300,
  "mac": "<HMAC-SHA256(auth_key, canonical_payload)>"
}
```

- **接收校验**：忽略本机 `node_id`；校验时间戳偏移（±300s 容差）；使用常量时间比较验证 `mac`。**仅当共享码一致（`mac` 校验通过）时**，设备才会出现在局域网节点列表中。
- **离线检测**：超过 8 秒未收到心跳或收到 `"type": "bye"` 报文时，立即标记离线并移除。
- **同机多实例友好**：UDP 监听启用 `SO_REUSEADDR`（Unix 额外启用 `SO_REUSEPORT`），TCP 传输服务默认动态绑定可用端口并通过 UDP 广播通告 `tcp_port`。

### 3.3 点对点只读文件传输协议（TCP / HTTP + 流式分块加密）

服务端仅暴露只读 API，**不提供任何写、删、改接口**：

| 端点 | 方法 | 用途 |
| --- | --- | --- |
| `/api/v1/info` | `GET` | 节点身份、版本与共享统计 |
| `/api/v1/shares` | `GET` | 已启用的只读共享文件夹列表 |
| `/api/v1/tree?share_id=&path=` | `GET` | 浏览指定目录的直接子项（用于远程文件浏览器） |
| `/api/v1/manifest?share_id=` | `GET` | 递归文件清单（相对路径、大小、mtime，用于一键同步/自动同步增量比对） |
| `/api/v1/file?share_id=&path=` | `GET` | 流式读取单个文件内容（64 KiB 分块加密 + 尾部 SHA-256 校验帧） |

#### 请求鉴权头
- `X-LanSync-Node`：请求方 `node_id`
- `X-LanSync-Ts`：Unix 秒级时间戳
- `X-LanSync-Nonce`：16 字节随机十六进制数
- `X-LanSync-Sig`：`HMAC-SHA256(auth_key, METHOD + "\n" + URI + "\n" + NODE + "\n" + TS + "\n" + NONCE)`

#### 流式分块加密帧格式（防截断、防重排、恒定低内存）
由 `req_key = HMAC-SHA256(enc_key, "lansync:stream:v1:" || nonce)` 对响应体按每块最大 64 KiB 进行 `ChaCha20-Poly1305` 加密：

```text
Frame: [cipher_len: u32 LE][frame_type: u8][ciphertext + 16B Poly1305 tag]
  - Nonce (12B) = [0, 0, 0, 0] || chunk_index (u64 LE)
  - AAD   (9B)  = chunk_index (u64 LE) || frame_type (u8)
  - frame_type = 0: 明文数据块
  - frame_type = 1: 结束帧，明文固定为整份数据的 32 字节 SHA-256 摘要
```

#### 路径穿越防护
服务端对客户端传入的 `path` 严格拒绝 `..`、绝对路径与驱动器前缀，并在 `join` 后对真实路径执行 `canonicalize()` 断言必须位于共享目录规范根路径内部（彻底阻断符号链接越界读取）。

---

## 4. 同步策略设计（只读共享 + 单向拉取/备份）

1. **本地落盘目录结构**：
   `<download_dir>/<对端设备名_短ID>/<共享文件夹名>/<相对路径>`
   并对跨平台非法路径字符（如 Windows 的 `<>:"/\|?*`）做统一清洗，避免多设备或多系统间命名冲突。
2. **增量跳过判定**：
   - 本地存在同名文件且大小一致、修改时间误差在 ±2 秒内（兼容 FAT32/NTFS/APFS 精度），或匹配本地 `sync_index.json` 中记录的 `(peer_id, share_id, rel_path, size, remote_mtime_ms)` 时，自动跳过，不重复消耗带宽。
3. **冲突处理策略（可配置）**：
   - **覆盖本地旧版本（默认）**：对端文件更新时，先写入同目录 `.lansync.part` 临时文件，校验完整 SHA-256 后设置远端 `mtime` 并原子替换目标文件。
   - **保留双份副本**：保留本地已有文件，将新版本保存为 `文件名 (YYYYMMDD-HHMMSS).扩展名`。
4. **手动点击同步**：
   - 支持单文件点击下载、选中多文件/子文件夹同步、单个共享文件夹同步、以及设备级「一键同步」。
5. **自动同步（双驱动）**：
   - **变更即时驱动**：对端共享目录发生增改时，其 `notify` 监听器刷新 `catalog_rev` 并立即发送 UDP 广播；开启自动同步的本机检测到 `catalog_rev` 变化后自动触发增量拉取。
   - **定时兜底轮询**：按用户设定的间隔（默认 15 秒，可调 5s ~ 300s）检查启用了自动同步的在线设备，确保即使丢包也能可靠同步。
   - 支持**全局自动同步开关** + **单设备独立开关**。
6. **进度与取消机制**：
   - 实时计算全局与当前文件进度、平滑传输速率（B/s）、ETA、已同步/已跳过/失败文件数；
   - 支持随时取消正在运行的同步任务并自动清理 `.lansync.part` 残留文件。

---

## 5. 跨平台兼容性设计（macOS / Windows / Linux）

| 能力 | macOS | Windows | Linux |
| --- | --- | --- | --- |
| 自动获取用户名/电脑名 | `whoami` (OpenDirectory / `scutil`) | `whoami` (Win32 API) | `whoami` (`/etc/passwd`, `gethostname`) |
| 多网卡 UDP 广播 | `if-addrs` + `SO_REUSEADDR` + `SO_REUSEPORT` | `if-addrs` (IP Helper) + `SO_REUSEADDR` | `if-addrs` + `SO_REUSEADDR` + `SO_REUSEPORT` |
| 原生目录选择弹窗 | `tauri-plugin-dialog` (NSOpenPanel) | `tauri-plugin-dialog` (IFileDialog) | `tauri-plugin-dialog` (GTK / Portal) |
| 打开本地保存目录 | `tauri-plugin-opener` (Finder) | `tauri-plugin-opener` (Explorer) | `tauri-plugin-opener` (`xdg-open`) |
| 配置文件持久化路径 | `~/Library/Application Support/com.lansync.desktop/` | `%APPDATA%\com.lansync.desktop\` | `~/.config/com.lansync.desktop/` |
| 安装包产物 | `.dmg` / `.app` | `.msi` / `.exe` (NSIS) | `.AppImage` / `.deb` |
