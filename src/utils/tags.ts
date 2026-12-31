export interface OwnerTagStyle {
  pill: string;
  dot: string;
}

const LOCAL_TAG_STYLE: OwnerTagStyle = {
  pill: "bg-indigo-50 text-indigo-700 border-indigo-200/80",
  dot: "bg-indigo-500",
};

const PEER_TAG_PALETTES: OwnerTagStyle[] = [
  { pill: "bg-sky-50 text-sky-700 border-sky-200/80", dot: "bg-sky-500" },
  { pill: "bg-amber-50 text-amber-700 border-amber-200/80", dot: "bg-amber-500" },
  { pill: "bg-violet-50 text-violet-700 border-violet-200/80", dot: "bg-violet-500" },
  { pill: "bg-teal-50 text-teal-700 border-teal-200/80", dot: "bg-teal-500" },
  { pill: "bg-rose-50 text-rose-700 border-rose-200/80", dot: "bg-rose-500" },
  { pill: "bg-orange-50 text-orange-700 border-orange-200/80", dot: "bg-orange-500" },
];

/** Deterministically assigns a readable pastel badge color per LAN peer node ID. */
export function getOwnerTagStyle(source: "local" | "peer", ownerId: string): OwnerTagStyle {
  if (source === "local") return LOCAL_TAG_STYLE;
  let hash = 0;
  for (let i = 0; i < ownerId.length; i++) {
    hash = (hash * 31 + ownerId.charCodeAt(i)) >>> 0;
  }
  return PEER_TAG_PALETTES[hash % PEER_TAG_PALETTES.length];
}
