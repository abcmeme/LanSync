# LanSync — 无服务器局域网文件共享与同步工具

支持 **macOS / Windows / Linux** 桌面三端的去中心化局域网文件传输与同步软件，基于 **Tauri 2 + Rust + React/TypeScript** 构建。

详细架构与协议说明见 [DESIGN.md](./DESIGN.md)。

## 核心特性

- **零登录、零服务器**：纯局域网 P2P 直连，开箱即用。
- **自动读取本机身份且可修改**：启动自动获取系统用户名与电脑名（`whoami`），支持在界面随时修改并立即广播，或一键恢复系统默认值。
- **共享码安全配对与加密**：
  - 仅局域网内输入**相同共享码**的设备互相发现并可访问。
  - 共享码不以明文广播；使用 `PBKDF2-HMAC-SHA256` 派生密钥，UDP 广播采用 `HMAC-SHA256` 鉴权，TCP 文件传输采用 64 KiB 分块 `ChaCha20-Poly1305` 流式加密并附带端到端 `SHA-256` 校验。
- **严格只读共享 + 单向拉取/备份**：
  - 对外共享的本地文件夹严格只读，服务端不暴露任何写/删接口，且具备规范路径穿越与符号链接越界防护。
  - 支持浏览对方共享目录树、单文件下载、勾选多文件/子目录同步、单目录同步、整机一键同步。
- **自动同步与增量跳过**：
  - 支持全局自动同步与单设备独立开关。
  - 本机共享目录文件变更通过 `notify` 实时更新 `catalog_rev` 并立即广播通知对端触发增量拉取，同时提供可调间隔（5s ~ 300s）定时轮询兜底。
  - 自动跳过本地已最新文件，冲突策略支持「覆盖本地旧版本」或「保留双份副本」。
- **实时同步进度与完成反馈**：
  - 实时显示总体进度百分比、当前传输文件进度、传输速率（MB/s）、预计剩余时间（ETA）、已完成/跳过/失败计数。
  - 支持随时取消任务、同步完成桌面通知、同步历史记录与一键打开本地目录。

## 开发与运行

### 环境要求

- Node.js 20+ (`npm`)
- Rust 1.80+ (`cargo`, `rustc`)
- Linux 额外需要 Tauri 系统依赖：`libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`

### 启动开发环境

```bash
npm install
npm run tauri dev
```

### 运行核心引擎测试（含多节点真实 UDP 广播与加密同步集成测试）

```bash
cargo test -p lansync-core
```

### 构建生产安装包

```bash
# 在当前系统构建原生安装包（macOS: .app/.dmg，Windows: .msi/.exe，Linux: .AppImage/.deb）
npm run tauri build
```

如需一次性构建 macOS (Apple Silicon & Intel) / Windows / Linux 全平台安装包，可直接推送 Git Tag（如 `v0.1.0`）或手动触发 `.github/workflows/release.yml`。
