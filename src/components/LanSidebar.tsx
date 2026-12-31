import React from "react";
import { HardDrive, Layers, Loader2, Radio, RefreshCw, User } from "lucide-react";
import type { LocalNodeStatus, PeerInfo, SidebarScope } from "../types";
import { formatBytes, formatOsLabel } from "../utils/format";
import { getOwnerTagStyle } from "../utils/tags";
import { PeerOsIcon } from "./FileBadges";

interface LanSidebarProps {
  status: LocalNodeStatus | null;
  peers: PeerInfo[];
  scope: SidebarScope;
  totalAllFilesCount: number;
  onSelectScope: (scope: SidebarScope) => void;
  onRefreshBroadcast: () => void;
  onPeerContextMenu: (e: React.MouseEvent, peer: PeerInfo) => void;
}

export const LanSidebar: React.FC<LanSidebarProps> = ({
  status,
  peers,
  scope,
  totalAllFilesCount,
  onSelectScope,
  onRefreshBroadcast,
  onPeerContextMenu,
}) => {
  return (
    <div className="w-64 shrink-0 border-r border-slate-200/80 bg-slate-50/50 flex flex-col overflow-hidden select-none">
      {/* Pinned Views: 我的共享 & 全部共享 */}
      <div className="p-2.5 space-y-1.5 border-b border-slate-200/70">
        <button
          type="button"
          onClick={() => onSelectScope({ kind: "mine" })}
          className={`w-full text-left rounded-xl p-2.5 border transition-all cursor-pointer ${
            scope.kind === "mine"
              ? "bg-white border-indigo-300 shadow-2xs ring-2 ring-indigo-500/10"
              : "bg-transparent border-transparent hover:bg-white/80 hover:border-slate-200/80"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                  scope.kind === "mine"
                    ? "bg-indigo-50 text-indigo-600"
                    : "bg-slate-200/60 text-slate-600"
                }`}
              >
                <HardDrive className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-slate-900 truncate">我的共享</div>
                <div className="text-[11px] text-slate-400 truncate">
                  {status?.total_shared_files ?? 0} 文件 ·{" "}
                  {formatBytes(status?.total_shared_bytes ?? 0)}
                </div>
              </div>
            </div>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                status?.shared_folder_enabled
                  ? "bg-indigo-50 text-indigo-600"
                  : "bg-amber-50 text-amber-700"
              }`}
            >
              {status?.shared_folder_enabled ? "本机" : "已暂停"}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSelectScope({ kind: "all" })}
          className={`w-full text-left rounded-xl p-2.5 border transition-all cursor-pointer ${
            scope.kind === "all"
              ? "bg-white border-indigo-300 shadow-2xs ring-2 ring-indigo-500/10"
              : "bg-transparent border-transparent hover:bg-white/80 hover:border-slate-200/80"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                  scope.kind === "all"
                    ? "bg-indigo-50 text-indigo-600"
                    : "bg-slate-200/60 text-slate-600"
                }`}
              >
                <Layers className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-slate-900 truncate">全部共享</div>
                <div className="text-[11px] text-slate-400 truncate">
                  本机 + {peers.length} 台电脑
                </div>
              </div>
            </div>
            <span className="px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold bg-slate-100 text-slate-600 shrink-0">
              {totalAllFilesCount}
            </span>
          </div>
        </button>
      </div>

      {/* Individual LAN Peers */}
      <div className="px-4 py-2.5 flex items-center justify-between">
        <span className="text-[11.5px] font-semibold text-slate-500">
          局域网电脑 ({peers.length})
        </span>
        <button
          type="button"
          onClick={onRefreshBroadcast}
          title="立即发送 UDP 广播刷新发现"
          className="p-1 rounded-md text-slate-400 hover:text-indigo-600 hover:bg-slate-200/60 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-1.5">
        {peers.length === 0 ? (
          <div className="mx-1 mt-1 rounded-xl border border-dashed border-slate-200 bg-white/60 p-4 text-center">
            <div className="relative mx-auto w-9 h-9 flex items-center justify-center mb-2">
              <span className="absolute inset-0 rounded-full bg-indigo-400/20 animate-radar" />
              <Radio className="relative w-4 h-4 text-indigo-500" />
            </div>
            <div className="text-[12px] font-medium text-slate-600">正在搜索同组电脑...</div>
            <div className="text-[11px] text-slate-400 mt-1 font-mono truncate">
              共享码：{status?.share_code || "未设置"}
            </div>
          </div>
        ) : (
          peers.map((peer) => {
            const active = scope.kind === "peer" && scope.peerId === peer.node_id;
            const tagStyle = getOwnerTagStyle("peer", peer.node_id);
            return (
              <button
                key={peer.node_id}
                type="button"
                onClick={() => onSelectScope({ kind: "peer", peerId: peer.node_id })}
                onContextMenu={(e) => onPeerContextMenu(e, peer)}
                className={`w-full text-left rounded-xl p-2.5 border transition-all cursor-pointer ${
                  active
                    ? "bg-white border-indigo-300 shadow-2xs ring-2 ring-indigo-500/10"
                    : "bg-transparent border-transparent hover:bg-white/80 hover:border-slate-200/80"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                        active
                          ? "bg-indigo-50 text-indigo-600"
                          : "bg-slate-200/60 text-slate-600"
                      }`}
                    >
                      <PeerOsIcon os={peer.os} className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-slate-900 truncate">
                        {peer.device_name}
                      </div>
                      <div className="flex items-center gap-1 text-[11px] text-slate-500 truncate">
                        <User className="w-2.5 h-2.5 shrink-0" />
                        <span className="truncate">{peer.username}</span>
                        <span className="text-slate-300">·</span>
                        <span>{formatOsLabel(peer.os)}</span>
                      </div>
                    </div>
                  </div>

                  {peer.is_syncing ? (
                    <Loader2 className="w-3.5 h-3.5 text-indigo-600 animate-spin shrink-0" />
                  ) : (
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${tagStyle.dot}`}
                      title="在线"
                    />
                  )}
                </div>

                <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400">
                  <span className="font-mono">{peer.ip}</span>
                  <span>
                    {peer.file_count} 文件 · {formatBytes(peer.total_bytes)}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
