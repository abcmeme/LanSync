import React from "react";
import { Laptop, Monitor, Radio, Settings, Terminal, User } from "lucide-react";
import type { LocalNodeStatus } from "../types";

export type NavTab = "lan" | "settings";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  status: LocalNodeStatus | null;
  peerCount: number;
  isSyncing: boolean;
}

function OsIcon({ os, className = "w-4 h-4" }: { os: string; className?: string }) {
  const lower = os.toLowerCase();
  if (lower === "macos") return <Laptop className={className} />;
  if (lower === "linux") return <Terminal className={className} />;
  return <Monitor className={className} />;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  status,
  peerCount,
  isSyncing,
}) => {
  return (
    <aside className="w-48 shrink-0 bg-white border-r border-slate-200/80 flex flex-col select-none">
      {/* Brand Header */}
      <div className="px-4 pt-5 pb-4 flex items-center gap-2.5">
        <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-600 to-blue-500 flex items-center justify-center shadow-sm shadow-indigo-500/25 text-white shrink-0">
          <Radio className="w-4.5 h-4.5" />
        </div>
        <div className="min-w-0">
          <div className="text-[15px] font-semibold tracking-tight text-slate-900 leading-tight">
            LanSync
          </div>
          <div className="text-[11px] text-slate-400 truncate">局域网只读传书</div>
        </div>
      </div>

      {/* Strictly 2 Tabs: 局域网 + 系统设置 */}
      <nav className="flex-1 px-2.5 py-2 space-y-1">
        <button
          type="button"
          onClick={() => onSelectTab("lan")}
          className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-[13.5px] font-medium transition-all cursor-pointer ${
            activeTab === "lan"
              ? "bg-indigo-50 text-indigo-700 shadow-2xs"
              : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Radio
              className={`w-4 h-4 ${
                activeTab === "lan" ? "text-indigo-600" : "text-slate-400"
              }`}
            />
            <span>局域网</span>
          </span>
          <span className="flex items-center gap-1.5">
            {isSyncing && (
              <span
                className="w-2 h-2 rounded-full bg-indigo-500 animate-pulse"
                title="正在同步"
              />
            )}
            <span
              className={`inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-semibold ${
                activeTab === "lan"
                  ? "bg-indigo-100 text-indigo-700"
                  : "bg-slate-100 text-slate-500"
              }`}
            >
              {peerCount}
            </span>
          </span>
        </button>

        <button
          type="button"
          onClick={() => onSelectTab("settings")}
          className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-[13.5px] font-medium transition-all cursor-pointer ${
            activeTab === "settings"
              ? "bg-indigo-50 text-indigo-700 shadow-2xs"
              : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Settings
              className={`w-4 h-4 ${
                activeTab === "settings" ? "text-indigo-600" : "text-slate-400"
              }`}
            />
            <span>系统设置</span>
          </span>
          {status?.auto_sync_enabled && (
            <span
              className="w-2 h-2 rounded-full bg-emerald-500"
              title="自动同步已开启"
            />
          )}
        </button>
      </nav>

      {/* Compact Local Node Info Footer */}
      <div className="p-2.5 border-t border-slate-200/80 bg-slate-50/60">
        <button
          type="button"
          onClick={() => onSelectTab("settings")}
          title="前往系统设置"
          className="w-full text-left rounded-xl bg-white border border-slate-200/80 hover:border-indigo-200 p-2.5 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
              <OsIcon os={status?.os ?? "macos"} className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-semibold text-slate-800 truncate">
                {status?.device_name ?? "加载中..."}
              </div>
              <div className="flex items-center gap-1 text-[10.5px] text-slate-400 truncate">
                <User className="w-2.5 h-2.5 shrink-0" />
                <span className="truncate">{status?.username ?? "..."}</span>
              </div>
            </div>
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                status?.discovery_active && status?.share_code
                  ? "bg-emerald-500"
                  : "bg-amber-400"
              }`}
            />
          </div>
        </button>
      </div>
    </aside>
  );
};
