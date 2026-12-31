import React, { useEffect, useRef } from "react";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  tone?: "default" | "primary" | "danger";
  dividerBefore?: boolean;
  onClick: () => void;
}

interface FileContextMenuProps {
  x: number;
  y: number;
  header?: string;
  items: ContextMenuItem[];
  onClose: () => void;
}

export const FileContextMenu: React.FC<FileContextMenuProps> = ({
  x,
  y,
  header,
  items,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const handleScroll = () => onClose();

    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleScroll);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleScroll);
    };
  }, [onClose]);

  // Clamp coordinates cleanly inside the viewport
  const menuWidth = 216;
  const approxHeight = items.length * 36 + (header ? 32 : 12);
  const left = Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - approxHeight - 8));

  return (
    <div
      ref={menuRef}
      style={{ left, top, width: menuWidth }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 rounded-xl bg-white/98 backdrop-blur-md border border-slate-200/90 shadow-xl shadow-slate-900/12 py-1.5 select-none"
    >
      {header && (
        <div className="px-3 py-1.5 text-[11px] font-medium text-slate-400 truncate border-b border-slate-100 mb-1">
          {header}
        </div>
      )}
      {items.map((item) => (
        <React.Fragment key={item.id}>
          {item.dividerBefore && <div className="my-1 border-t border-slate-100" />}
          <button
            type="button"
            onClick={() => {
              item.onClick();
              onClose();
            }}
            className={`w-full px-3 py-1.5 text-left text-[12.5px] font-medium flex items-center gap-2.5 transition-colors cursor-pointer ${
              item.tone === "danger"
                ? "text-rose-600 hover:bg-rose-50"
                : item.tone === "primary"
                ? "text-indigo-700 hover:bg-indigo-50"
                : "text-slate-700 hover:bg-slate-100/80"
            }`}
          >
            <span className="shrink-0 opacity-85">{item.icon}</span>
            <span className="truncate">{item.label}</span>
          </button>
        </React.Fragment>
      ))}
    </div>
  );
};
