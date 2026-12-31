import React from "react";
import { CheckSquare, Download, RotateCw, Square } from "lucide-react";
import type { ItemSyncVisual, UnifiedItem } from "../types";
import { formatBytes } from "../utils/format";
import { FileItemIcon, OwnerTagBadge, SyncStatusIndicator } from "./FileBadges";

interface FileBrowserGridProps {
  items: UnifiedItem[];
  showOwnerTags: boolean;
  selectedKeys: Set<string>;
  getItemVisual: (item: UnifiedItem) => ItemSyncVisual;
  onToggleSelect: (key: string) => void;
  onOpenItem: (item: UnifiedItem) => void;
  onSyncItem: (item: UnifiedItem, force?: boolean) => void;
  onItemContextMenu: (e: React.MouseEvent, item: UnifiedItem) => void;
}

export const FileBrowserGrid: React.FC<FileBrowserGridProps> = ({
  items,
  showOwnerTags,
  selectedKeys,
  getItemVisual,
  onToggleSelect,
  onOpenItem,
  onSyncItem,
  onItemContextMenu,
}) => {
  return (
    <div className="p-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
      {items.map((item) => {
        const checked = selectedKeys.has(item.key);
        const vis = getItemVisual(item);
        const isFailed = vis.state === "failed";
        return (
          <div
            key={item.key}
            onClick={() => onOpenItem(item)}
            onContextMenu={(e) => onItemContextMenu(e, item)}
            className={`group relative rounded-2xl border p-3.5 flex flex-col items-center text-center transition-all cursor-pointer ${
              checked
                ? "bg-indigo-50/50 border-indigo-400 shadow-xs"
                : isFailed
                ? "bg-rose-50/30 border-rose-200 hover:border-rose-400 hover:bg-rose-50/60 hover:shadow-xs"
                : "bg-white border-slate-200/80 hover:border-indigo-300 hover:bg-slate-50/60 hover:shadow-xs"
            }`}
          >
            {item.source === "peer" && (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSelect(item.key);
                  }}
                  className={`absolute top-2.5 left-2.5 p-0.5 rounded transition-opacity cursor-pointer ${
                    checked
                      ? "opacity-100 text-indigo-600"
                      : "opacity-0 group-hover:opacity-100 text-slate-400 hover:text-indigo-600"
                  }`}
                >
                  {checked ? (
                    <CheckSquare className="w-4 h-4" />
                  ) : (
                    <Square className="w-4 h-4" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSyncItem(item, isFailed || vis.state === "synced");
                  }}
                  title={
                    isFailed
                      ? "同步失败 · 点击重试"
                      : vis.state === "synced"
                      ? "重新同步（强制覆盖）"
                      : item.isDir
                      ? "同步整个目录"
                      : "点击同步此文件"
                  }
                  className={`absolute top-2.5 right-2.5 p-1.5 rounded-lg border shadow-2xs transition-all cursor-pointer ${
                    isFailed
                      ? "opacity-100 bg-rose-50 border-rose-200 text-rose-600 hover:bg-rose-600 hover:text-white"
                      : "opacity-0 group-hover:opacity-100 bg-white border-slate-200 text-indigo-600 hover:bg-indigo-600 hover:text-white"
                  }`}
                >
                  {isFailed || vis.state === "synced" ? (
                    <RotateCw className="w-3.5 h-3.5" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                </button>
              </>
            )}

            {showOwnerTags && (
              <div className="mb-2 max-w-[130px]">
                <OwnerTagBadge
                  source={item.source}
                  ownerId={item.ownerId}
                  ownerName={item.ownerName}
                />
              </div>
            )}

            <div className={showOwnerTags ? "mb-2" : "mt-1.5 mb-2.5"}>
              <FileItemIcon name={item.name} isDir={item.isDir} large />
            </div>

            <div
              className="text-[12.5px] font-medium text-slate-800 truncate w-full"
              title={item.name}
            >
              {item.name}
            </div>

            <div className="text-[11px] text-slate-400 mt-0.5">
              {item.isDir
                ? item.isShareRoot && item.size > 0
                  ? formatBytes(item.size)
                  : "文件夹"
                : formatBytes(item.size)}
            </div>

            <div className="mt-2.5 w-full flex justify-center min-h-[16px] items-center">
              <SyncStatusIndicator visual={vis} compact />
            </div>
          </div>
        );
      })}
    </div>
  );
};
