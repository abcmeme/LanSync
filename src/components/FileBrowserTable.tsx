import React from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckSquare,
  Download,
  FolderOpen,
  RotateCw,
  Square,
} from "lucide-react";
import type { ItemSyncVisual, SortDirection, SortField, UnifiedItem } from "../types";
import { formatBytes, formatDateTime } from "../utils/format";
import { FileItemIcon, OwnerTagBadge, SyncStatusIndicator } from "./FileBadges";

interface FileBrowserTableProps {
  items: UnifiedItem[];
  isViewingLocal: boolean;
  showOwnerTags: boolean;
  selectedKeys: Set<string>;
  allSelectableChecked: boolean;
  sortField: SortField;
  sortDir: SortDirection;
  onToggleSort: (field: SortField) => void;
  getItemVisual: (item: UnifiedItem) => ItemSyncVisual;
  onToggleSelect: (key: string) => void;
  onToggleSelectAll: () => void;
  onOpenItem: (item: UnifiedItem) => void;
  onSyncItem: (item: UnifiedItem, force?: boolean) => void;
  onOpenLocalPath: (path: string) => void;
  onItemContextMenu: (e: React.MouseEvent, item: UnifiedItem) => void;
}

function SortIcon({
  active,
  dir,
}: {
  active: boolean;
  dir: SortDirection;
}) {
  if (!active) {
    return <ArrowUpDown className="w-3 h-3 text-slate-300 group-hover/th:text-slate-500 shrink-0" />;
  }
  return dir === "asc" ? (
    <ArrowUp className="w-3 h-3 text-indigo-600 shrink-0" />
  ) : (
    <ArrowDown className="w-3 h-3 text-indigo-600 shrink-0" />
  );
}

export const FileBrowserTable: React.FC<FileBrowserTableProps> = ({
  items,
  isViewingLocal,
  showOwnerTags,
  selectedKeys,
  allSelectableChecked,
  sortField,
  sortDir,
  onToggleSort,
  getItemVisual,
  onToggleSelect,
  onToggleSelectAll,
  onOpenItem,
  onSyncItem,
  onOpenLocalPath,
  onItemContextMenu,
}) => {
  return (
    <table className="w-full text-left border-collapse">
      <thead className="sticky top-0 bg-slate-50/95 backdrop-blur-xs border-b border-slate-200/80 text-[11.5px] font-semibold text-slate-500 select-none">
        <tr>
          {!isViewingLocal && (
            <th className="w-10 pl-5 py-2.5">
              <button
                type="button"
                onClick={onToggleSelectAll}
                className="text-slate-400 hover:text-indigo-600 cursor-pointer flex items-center"
                title="全选可同步项"
              >
                {allSelectableChecked ? (
                  <CheckSquare className="w-4 h-4 text-indigo-600" />
                ) : (
                  <Square className="w-4 h-4" />
                )}
              </button>
            </th>
          )}
          <th className={`py-2.5 ${isViewingLocal ? "pl-5 pr-2" : "px-2"}`}>
            <button
              type="button"
              onClick={() => onToggleSort("name")}
              className={`group/th inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer ${
                sortField === "name" ? "text-indigo-700" : ""
              }`}
              title="按名称排序"
            >
              <span>名称</span>
              <SortIcon active={sortField === "name"} dir={sortDir} />
            </button>
          </th>
          {showOwnerTags && <th className="py-2.5 px-3 w-36">来源</th>}
          <th className="py-2.5 px-3 w-28">状态</th>
          <th className="py-2.5 px-3 w-24 text-right">
            <button
              type="button"
              onClick={() => onToggleSort("size")}
              className={`group/th inline-flex items-center justify-end gap-1 ml-auto hover:text-slate-900 cursor-pointer ${
                sortField === "size" ? "text-indigo-700" : ""
              }`}
              title="按文件大小排序"
            >
              <span>大小</span>
              <SortIcon active={sortField === "size"} dir={sortDir} />
            </button>
          </th>
          <th className="py-2.5 px-3 w-40 text-right">
            <button
              type="button"
              onClick={() => onToggleSort("mtime")}
              className={`group/th inline-flex items-center justify-end gap-1 ml-auto hover:text-slate-900 cursor-pointer ${
                sortField === "mtime" ? "text-indigo-700" : ""
              }`}
              title="按修改时间排序"
            >
              <span>修改时间</span>
              <SortIcon active={sortField === "mtime"} dir={sortDir} />
            </button>
          </th>
          <th className="py-2.5 pr-5 pl-3 w-24 text-right">操作</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100 text-[13px]">
        {items.map((item) => {
          const checked = selectedKeys.has(item.key);
          const vis = getItemVisual(item);
          return (
            <tr
              key={item.key}
              onContextMenu={(e) => onItemContextMenu(e, item)}
              className={`group transition-colors ${
                checked
                  ? "bg-indigo-50/50"
                  : vis.state === "failed"
                  ? "bg-rose-50/35 hover:bg-rose-50/70"
                  : "hover:bg-slate-50/90"
              }`}
            >
              {!isViewingLocal && (
                <td className="pl-5 py-2.5">
                  {item.source === "peer" ? (
                    <button
                      type="button"
                      onClick={() => onToggleSelect(item.key)}
                      className="text-slate-400 hover:text-indigo-600 cursor-pointer flex items-center"
                    >
                      {checked ? (
                        <CheckSquare className="w-4 h-4 text-indigo-600" />
                      ) : (
                        <Square className="w-4 h-4" />
                      )}
                    </button>
                  ) : (
                    <span className="inline-block w-4" />
                  )}
                </td>
              )}
              <td className={`py-2.5 max-w-[260px] ${isViewingLocal ? "pl-5 pr-2" : "px-2"}`}>
                <button
                  type="button"
                  onClick={() => onOpenItem(item)}
                  className="flex items-center gap-2.5 text-left w-full min-w-0 cursor-pointer"
                >
                  <FileItemIcon name={item.name} isDir={item.isDir} />
                  <span
                    className={`truncate ${
                      item.isDir
                        ? "font-medium text-slate-900 group-hover:text-indigo-700"
                        : "text-slate-700"
                    }`}
                    title={item.name}
                  >
                    {item.name}
                  </span>
                </button>
              </td>
              {showOwnerTags && (
                <td className="py-2.5 px-3">
                  <OwnerTagBadge
                    source={item.source}
                    ownerId={item.ownerId}
                    ownerName={item.ownerName}
                  />
                </td>
              )}
              <td className="py-2.5 px-3">
                <SyncStatusIndicator visual={vis} />
              </td>
              <td className="py-2.5 px-3 text-right font-mono text-[12px] text-slate-500">
                {item.isDir ? "文件夹" : formatBytes(item.size)}
              </td>
              <td className="py-2.5 px-3 text-right font-mono text-[11.5px] text-slate-400">
                {item.mtimeMs > 0 ? formatDateTime(item.mtimeMs) : "-"}
              </td>
              <td className="py-2.5 pr-5 pl-3 text-right">
                {item.source === "local" ? (
                  item.localPath && (
                    <button
                      type="button"
                      onClick={() => item.localPath && onOpenLocalPath(item.localPath)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors cursor-pointer"
                    >
                      <FolderOpen className="w-3 h-3" />
                      打开
                    </button>
                  )
                ) : vis.state === "failed" ? (
                  <button
                    type="button"
                    onClick={() => onSyncItem(item, true)}
                    title={vis.error ? `失败原因：${vis.error}` : "点击重试"}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium text-rose-700 bg-rose-50 hover:bg-rose-600 hover:text-white transition-colors cursor-pointer"
                  >
                    <RotateCw className="w-3 h-3" />
                    重试
                  </button>
                ) : vis.state === "synced" && item.localPath && !item.isDir ? (
                  <button
                    type="button"
                    onClick={() => item.localPath && onOpenLocalPath(item.localPath)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-3 h-3" />
                    打开
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSyncItem(item)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium text-indigo-700 bg-indigo-50/80 hover:bg-indigo-600 hover:text-white transition-colors cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    同步
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};
