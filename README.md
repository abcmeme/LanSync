<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" height="96" alt="LanSync Logo" />

# LanSync

**无需登录 · 无需服务器 · 跨平台局域网加密只读文件共享与同步工具**

[![Release](https://img.shields.io/github/v/release/abcmeme/LanSync?style=flat-square&color=4f46e5)](https://github.com/abcmeme/LanSync/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/abcmeme/LanSync/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/abcmeme/LanSync/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)](./LICENSE)
[![Platforms](https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20Linux-0ea5e9?style=flat-square)](https://github.com/abcmeme/LanSync/releases)

<br />

<img src="docs/screenshot.png" alt="LanSync 界面预览" width="840" />

</div>

---

## 简介

**LanSync** 基于 **Tauri 2 + Rust + React 19 / TypeScript** 构建，面向 **macOS / Windows / Linux** 桌面三端。  
打开即用：通过 **UDP 多网卡广播**自动发现同一局域网内共享码一致的电脑，端到端加密浏览对方只读共享文件，并支持单文件点击下载、批量同步与文件变更即时自动同步。

## 核心特性

- **零登录、零服务器**：纯局域网 P2P 直连，不依赖公网或第三方中继，强制绕过系统代理直连内网。
- **自动读取并可编辑本机身份**：首次启动自动读取操作系统用户名与电脑名（`whoami`），支持在「系统设置」随时自定义并立即广播，或一键恢复系统默认值。
- **共享码安全隔离 + 全链路加密**：
  - 共享码绝不明文传输；通过 `PBKDF2-HMAC-SHA256` 派生鉴权密钥与加密密钥。
  - UDP 心跳包携带随机 `nonce` 与 `HMAC-SHA256` 签名，**仅同共享码设备互相可见并可访问**。
  - TCP 文件传输采用 **64 KiB 分块 `ChaCha20-Poly1305` 流式认证加密**（大文件恒定低内存，防篡改/防截断）+ 尾部 **SHA-256 完整性校验**。
- **极简双 Tab 桌面界面**：
  - **局域网**：左侧依次展示 **「我的共享」**、**「全部共享」**（聚合本机 + 所有在线电脑，每个文件/文件夹带有彩色来源小标签）与 **「局域网电脑」** 单机列表；右侧支持 **图标 / 列表** 视图切换。
  - **单文件实时状态与底部进度条**：每个文件直观显示 **本机蓝点 / 已同步绿点 / 未同步灰点 / 同步中小进度条**；开启自动同步或正在传输时，页面底部直接显示实时文件进度条、传输速率与预计剩余时间（ETA）。
  - **系统设置**：统一收纳单一共享文件夹、共享码、自动同步开关与间隔、冲突策略、本机身份与网络状态。
- **严格只读共享 + 防循环备份**：
  - 服务端不暴露任何写/删接口，规范化路径校验彻底阻断 `..` 路径穿越与符号链接越界读取。
  - 本地同步保存目录默认位于共享文件夹内（`<共享文件夹>/<对方电脑名>/...`），通过 `.lansync-synced` 隐藏标记与内容指纹 `catalog_rev` 彻底防止多机互开自动同步时出现无限回环重传。

---

## 下载与安装

前往 **[GitHub Releases](https://github.com/abcmeme/LanSync/releases)** 下载对应系统的安装包：

| 系统 | 推荐安装包 | 说明 |
| --- | --- | --- |
| **macOS（Apple Silicon M1–M4）** | `LanSync_*_aarch64.dmg` | 双击拖入 `Applications` |
| **macOS（Intel）** | `LanSync_*_x64.dmg` | 双击拖入 `Applications` |
| **Windows（Win10 / Win11）** | `LanSync_*_x64-setup.exe` / `.msi` | 双击运行安装向导 |
| **Linux（Ubuntu / Debian）** | `LanSync_*_amd64.deb` | `sudo dpkg -i LanSync_*.deb` |
| **Linux（通用 / Fedora）** | `LanSync_*_amd64.AppImage` / `.rpm` | `chmod +x *.AppImage` 后直接运行 |

> **macOS 首次打开提示说明**
> 1. 开源社区构建不含 Apple 付费公证签名，如提示「无法验证开发者 / 已损坏」，在终端执行一次即可：
>    ```bash
>    xattr -cr /Applications/LanSync.app
>    ```
> 2. macOS 15+ 首次连接局域网电脑时，请在弹窗点击允许，或在 **系统设置 → 隐私与安全性 → 本地网络** 中开启 **LanSync**。

---

## 架构与目录结构

详细协议与架构设计请参阅 **[DESIGN.md](./DESIGN.md)**。

```text
LanSync/
├── crates/lansync-core/       # 纯 Rust 核心引擎（无 GUI 依赖，可独立测试）
│   ├── src/
│   │   ├── config.rs          # 配置持久化与跨平台系统身份检测 (whoami)
│   │   ├── crypto.rs          # PBKDF2 + HMAC-SHA256 + ChaCha20-Poly1305 流式加密
│   │   ├── protocol.rs        # UDP 广播报文、HTTP DTO 与实时事件协议
│   │   ├── catalog.rs         # 本地只读目录索引、路径穿越防护与防回环过滤
│   │   ├── discovery.rs       # 多网卡 UDP 广播与虚拟 TUN 网卡过滤
│   │   ├── server.rs          # Axum 只读加密 P2P 文件服务端
│   │   ├── client.rs          # 绕过系统代理 (.no_proxy) 的流式解密客户端
│   │   ├── sync_engine.rs     # 增量比对、冲突策略、原子写入与进度统计
│   │   └── engine.rs          # LanSyncEngine 总控（含 notify 监听与自动同步调度）
│   └── tests/
│       └── integration_test.rs # 多节点真实 UDP 广播与端到端加密同步集成测试
├── src-tauri/                 # Tauri 2 桌面桥接、权限配置与 macOS Info.plist
├── src/                       # React 19 + TypeScript + Tailwind CSS v4 前端
│   ├── components/
│   │   ├── Sidebar.tsx        # 极简双 Tab 导航栏（局域网 / 系统设置）
│   │   ├── LanFilesView.tsx   # 局域网文件工作台主容器
│   │   ├── LanSidebar.tsx     # 我的共享 / 全部共享 / 局域网电脑列表
│   │   ├── FileBrowserGrid.tsx  # 文件图标视图（带来源小标签与同步状态）
│   │   ├── FileBrowserTable.tsx # 文件列表视图
│   │   ├── FileBadges.tsx     # 文件图标、来源标签与状态圆点/小进度条
│   │   ├── BottomSyncBar.tsx  # 底部实时文件进度条
│   │   ├── SettingsView.tsx   # 系统设置（共享文件夹/共享码/自动同步/身份）
│   │   └── ToastContainer.tsx # 同步完成与状态通知
│   ├── utils/                 # 格式化与来源标签配色工具
│   ├── api.ts                 # Tauri IPC 与事件封装
│   └── types.ts               # 前后端共享类型定义
└── .github/workflows/
    ├── ci.yml                 # PR / main 自动检查（tsc / fmt / clippy / test）
    └── release.yml            # Tag 自动并行编译并发布 macOS / Windows / Linux
```

---

## 本地开发与构建

### 环境要求

- **Node.js 20+**（`npm`）
- **Rust 1.85+**（`cargo`、`rustc`）
- **Linux 额外依赖**：
  ```bash
  sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
  ```

### 常用命令

```bash
# 安装前端依赖
npm install

# 启动 Tauri 桌面端开发热重载
npm run tauri dev

# 运行 Rust 单元测试 + 多节点真实 UDP 广播与加密同步集成测试
cargo test --workspace

# 代码格式与静态检查
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
npm run build

# 在当前平台构建生产安装包
npm run tauri build
```

---

## 开源协议

本项目基于 **[MIT License](./LICENSE)** 开源，欢迎提交 Issue 与 Pull Request。
