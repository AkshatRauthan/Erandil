import { useState } from 'react';
import {
  ArrowDownUp,
  ArrowUpRight,
  Bookmark,
  Brush,
  ChevronRight,
  Circle,
  Download,
  Eye,
  EyeOff,
  Flag,
  GitCommitHorizontal,
  Highlighter,
  Lock,
  Minus,
  MousePointer,
  Percent,
  Ruler,
  SeparatorVertical,
  Smile,
  Square,
  StickyNote,
  Trash2,
  TrendingDown,
  TrendingUp,
  Type,
  Undo2,
  Unlock,
} from 'lucide-react';
import {
  EMOJI_CATEGORIES,
  STUDY_COLORS,
  type DrawingTool,
} from '../../types/chartStudy';

interface ChartDrawingToolbarProps {
  activeTool: DrawingTool;
  onSelectTool: (tool: DrawingTool) => void;
  activeColor: string;
  onSelectColor: (color: string) => void;
  activeEmoji: string;
  onSelectEmoji: (emoji: string) => void;
  studiesLocked: boolean;
  onToggleLocked: () => void;
  studiesHidden: boolean;
  onToggleHidden: () => void;
  drawingCount: number;
  onUndo: () => void;
  onClearAll: () => void;
  onExportJson: () => void;
}

interface SubToolItem {
  id: DrawingTool;
  label: string;
  icon: typeof MousePointer;
}

interface CategoryItem {
  key: string;
  label: string;
  icon: typeof MousePointer;
  tools: SubToolItem[];
}

const CATEGORIES: CategoryItem[] = [
  {
    key: 'lines',
    label: 'Trendlines & Fib',
    icon: TrendingUp,
    tools: [
      { id: 'trendline', label: 'Trendline (2 pts)', icon: TrendingUp },
      { id: 'ray', label: 'Extended Ray (2 pts)', icon: GitCommitHorizontal },
      { id: 'hline', label: 'Horizontal S/R Line', icon: Minus },
      { id: 'vline', label: 'Vertical Session Line', icon: SeparatorVertical },
      { id: 'fib', label: 'Fib Retracement (2 pts)', icon: Percent },
    ],
  },
  {
    key: 'shapes',
    label: 'Brushes & Shapes',
    icon: Brush,
    tools: [
      { id: 'brush', label: 'Freehand Brush', icon: Brush },
      { id: 'highlighter', label: 'Highlighter', icon: Highlighter },
      { id: 'rect', label: 'Rectangle / Zone (2 pts)', icon: Square },
      { id: 'circle', label: 'Circle / Ellipse (2 pts)', icon: Circle },
      { id: 'arrow', label: 'Arrow Callout (2 pts)', icon: ArrowUpRight },
    ],
  },
  {
    key: 'projection',
    label: 'Long / Short R:R',
    icon: ArrowDownUp,
    tools: [
      { id: 'long_pos', label: 'Long Position (R:R)', icon: TrendingUp },
      { id: 'short_pos', label: 'Short Position (R:R)', icon: TrendingDown },
    ],
  },
  {
    key: 'annotations',
    label: 'Notes & Candle Markers',
    icon: Type,
    tools: [
      { id: 'note', label: 'Text Note / Tag', icon: StickyNote },
      { id: 'marker_buy', label: 'Buy Signal Marker', icon: Bookmark },
      { id: 'marker_sell', label: 'Sell Signal Marker', icon: TrendingDown },
      { id: 'marker_flag', label: 'Study Flag Marker', icon: Flag },
    ],
  },
];

export function ChartDrawingToolbar({
  activeTool,
  onSelectTool,
  activeColor,
  onSelectColor,
  activeEmoji,
  onSelectEmoji,
  studiesLocked,
  onToggleLocked,
  studiesHidden,
  onToggleHidden,
  drawingCount,
  onUndo,
  onClearAll,
  onExportJson,
}: ChartDrawingToolbarProps) {
  const [emojiCatId, setEmojiCatId] = useState<string>(EMOJI_CATEGORIES[0].id);
  const [flyout, setFlyout] = useState<{
    key: string;
    top: number;
    left: number;
  } | null>(null);
  const [lastByCat, setLastByCat] = useState<Record<string, DrawingTool>>({
    lines: 'trendline',
    shapes: 'rect',
    projection: 'long_pos',
    annotations: 'note',
  });

  const openFlyout = (key: string, el: HTMLElement) => {
    if (flyout?.key === key) {
      setFlyout(null);
      return;
    }
    const r = el.getBoundingClientRect();
    setFlyout({ key, top: Math.min(r.top, window.innerHeight - 240), left: r.right + 6 });
  };

  const activeCategory = CATEGORIES.find((c) => c.key === flyout?.key);

  return (
    <aside className="relative z-20 flex w-11 shrink-0 flex-col items-center justify-between overflow-y-auto border-r border-[#1E2433] bg-[#0F131C] py-2 select-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div className="flex flex-col items-center gap-1.5">
        {/* Select / Crosshair */}
        <button
          type="button"
          title="Select / Crosshair (Esc)"
          onClick={() => {
            onSelectTool('select');
            setFlyout(null);
          }}
          className={`flex h-8 w-8 items-center justify-center rounded transition-colors ${
            activeTool === 'select'
              ? 'bg-[#3B82F6]/25 text-[#60A5FA] ring-1 ring-[#3B82F6]/60'
              : 'text-[#A0AAB8] hover:bg-[#171C28] hover:text-[#EAECEF]'
          }`}
        >
          <MousePointer className="h-[19px] w-[19px]" />
        </button>

        {/* Grouped Flyout Categories */}
        {CATEGORIES.map((cat) => {
          const isCatActive = cat.tools.some((t) => t.id === activeTool);
          const currentId = isCatActive ? activeTool : lastByCat[cat.key];
          const CurrentIcon =
            cat.tools.find((t) => t.id === currentId)?.icon ?? cat.icon;
          return (
            <button
              key={cat.key}
              type="button"
              title={`${cat.label} (click for tools)`}
              onClick={(e) => openFlyout(cat.key, e.currentTarget)}
              className={`relative flex h-8 w-8 items-center justify-center rounded transition-colors ${
                isCatActive
                  ? 'bg-[#3B82F6]/25 text-[#60A5FA] ring-1 ring-[#3B82F6]/60'
                  : 'text-[#A0AAB8] hover:bg-[#171C28] hover:text-[#EAECEF]'
              }`}
            >
              <CurrentIcon className="h-[19px] w-[19px]" />
              <ChevronRight className="absolute bottom-0.5 right-0.5 h-2.5 w-2.5 opacity-60" />
            </button>
          );
        })}

        {/* Emojis & Stickers */}
        <button
          type="button"
          title="Stickers & Emojis"
          onClick={(e) => openFlyout('emoji', e.currentTarget)}
          className={`relative flex h-8 w-8 items-center justify-center rounded transition-colors ${
            activeTool === 'emoji'
              ? 'bg-[#3B82F6]/25 text-[#60A5FA] ring-1 ring-[#3B82F6]/60'
              : 'text-[#A0AAB8] hover:bg-[#171C28] hover:text-[#EAECEF]'
          }`}
        >
          {activeTool === 'emoji' ? (
            <span className="text-base leading-none">{activeEmoji}</span>
          ) : (
            <Smile className="h-[19px] w-[19px]" />
          )}
          <ChevronRight className="absolute bottom-0.5 right-0.5 h-2.5 w-2.5 opacity-60" />
        </button>

        {/* Measure (Ruler) */}
        <button
          type="button"
          title="Measure Price / % / Bars (2 pts)"
          onClick={() => {
            onSelectTool('measure');
            setFlyout(null);
          }}
          className={`flex h-8 w-8 items-center justify-center rounded transition-colors ${
            activeTool === 'measure'
              ? 'bg-[#3B82F6]/25 text-[#60A5FA] ring-1 ring-[#3B82F6]/60'
              : 'text-[#A0AAB8] hover:bg-[#171C28] hover:text-[#EAECEF]'
          }`}
        >
          <Ruler className="h-[19px] w-[19px]" />
        </button>

        {/* Color Swatch */}
        <button
          type="button"
          title="Study Color"
          onClick={(e) => openFlyout('color', e.currentTarget)}
          className="mt-0.5 flex h-8 w-8 items-center justify-center rounded border-t border-[#1E2433] pt-1 hover:bg-[#171C28]"
        >
          <span
            className="h-4 w-4 rounded-full border border-white/40"
            style={{ backgroundColor: activeColor }}
          />
        </button>
      </div>

      {/* Bottom Controls: Lock, Hide, Undo, Export, Clear */}
      <div className="mt-1 flex flex-col items-center gap-1 border-t border-[#1E2433] pt-1.5">
        <button
          type="button"
          title={studiesLocked ? 'Unlock Drawings' : 'Lock All Drawings'}
          onClick={onToggleLocked}
          className={`flex h-7 w-8 items-center justify-center rounded transition-colors ${
            studiesLocked
              ? 'bg-[#F59E0B]/20 text-[#F59E0B] ring-1 ring-[#F59E0B]/50'
              : 'text-[#A0AAB8] hover:bg-[#171C28] hover:text-[#EAECEF]'
          }`}
        >
          {studiesLocked ? (
            <Lock className="h-[17px] w-[17px]" />
          ) : (
            <Unlock className="h-[17px] w-[17px]" />
          )}
        </button>
        <button
          type="button"
          title={studiesHidden ? 'Show All Studies' : 'Hide All Studies'}
          onClick={onToggleHidden}
          className={`flex h-7 w-8 items-center justify-center rounded transition-colors ${
            studiesHidden
              ? 'bg-[#3B82F6]/20 text-[#60A5FA] ring-1 ring-[#3B82F6]/50'
              : 'text-[#A0AAB8] hover:bg-[#171C28] hover:text-[#EAECEF]'
          }`}
        >
          {studiesHidden ? (
            <EyeOff className="h-[17px] w-[17px]" />
          ) : (
            <Eye className="h-[17px] w-[17px]" />
          )}
        </button>
        <button
          type="button"
          title="Undo Last Study"
          disabled={drawingCount === 0 || studiesLocked}
          onClick={onUndo}
          className="flex h-7 w-8 items-center justify-center rounded text-[#A0AAB8] hover:bg-[#171C28] hover:text-[#EAECEF] disabled:opacity-30"
        >
          <Undo2 className="h-[17px] w-[17px]" />
        </button>
        <button
          type="button"
          title="Export Symbol Studies (JSON)"
          disabled={drawingCount === 0}
          onClick={onExportJson}
          className="flex h-7 w-8 items-center justify-center rounded text-[#A0AAB8] hover:bg-[#171C28] hover:text-[#EAECEF] disabled:opacity-30"
        >
          <Download className="h-[17px] w-[17px]" />
        </button>
        <button
          type="button"
          title={`Clear All Studies (${drawingCount})`}
          disabled={drawingCount === 0 || studiesLocked}
          onClick={onClearAll}
          className="flex h-7 w-8 items-center justify-center rounded text-[#A0AAB8] hover:bg-[#F23645]/15 hover:text-[#F23645] disabled:opacity-30"
        >
          <Trash2 className="h-[17px] w-[17px]" />
        </button>
      </div>

      {/* Fixed Flyout Menus (never clipped by rail scroll) */}
      {flyout && activeCategory && (
        <div
          style={{ top: flyout.top, left: flyout.left }}
          className="fixed z-50 w-52 rounded-md border border-[#1E2433] bg-[#12161F] p-1.5 shadow-2xl"
        >
          <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
            {activeCategory.label}
          </div>
          {activeCategory.tools.map((tool) => {
            const Icon = tool.icon;
            const selected = activeTool === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => {
                  setLastByCat((p) => ({ ...p, [activeCategory.key]: tool.id }));
                  onSelectTool(tool.id);
                  setFlyout(null);
                }}
                className={`flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left text-xs transition-colors ${
                  selected
                    ? 'bg-[#3B82F6] text-white'
                    : 'text-[#EAECEF] hover:bg-[#171C28]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{tool.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {flyout?.key === 'emoji' && (
        <div
          style={{
            top: Math.min(flyout.top, window.innerHeight - 360),
            left: flyout.left,
          }}
          className="fixed z-50 flex w-[320px] flex-col rounded-md border border-[#1E2433] bg-[#12161F] shadow-2xl"
        >
          {/* Category Icon Tabs */}
          <div className="flex items-center justify-between border-b border-[#1E2433] px-2 py-1.5">
            {EMOJI_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                title={cat.label}
                onClick={() => setEmojiCatId(cat.id)}
                className={`flex h-7 w-9 items-center justify-center rounded text-base transition-colors ${
                  emojiCatId === cat.id
                    ? 'bg-[#3B82F6]/20 ring-1 ring-[#3B82F6]/60'
                    : 'opacity-70 hover:bg-[#171C28] hover:opacity-100'
                }`}
              >
                {cat.icon}
              </button>
            ))}
          </div>

          {/* Active Category Label */}
          <div className="px-3 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
            {EMOJI_CATEGORIES.find((c) => c.id === emojiCatId)?.label}
          </div>

          {/* 8-Column Scrollable Emoji Grid */}
          <div className="grid max-h-[260px] grid-cols-8 gap-1 overflow-y-auto px-2 pb-2.5">
            {(
              EMOJI_CATEGORIES.find((c) => c.id === emojiCatId)?.emojis ??
              EMOJI_CATEGORIES[0].emojis
            ).map((em) => (
              <button
                key={em}
                type="button"
                onClick={() => {
                  onSelectEmoji(em);
                  onSelectTool('emoji');
                  setFlyout(null);
                }}
                className={`flex h-8 w-8 items-center justify-center rounded text-xl transition-transform hover:scale-115 hover:bg-[#171C28] ${
                  activeTool === 'emoji' && activeEmoji === em
                    ? 'bg-[#3B82F6]/25 ring-1 ring-[#3B82F6]'
                    : ''
                }`}
              >
                {em}
              </button>
            ))}
          </div>
        </div>
      )}

      {flyout?.key === 'color' && (
        <div
          style={{ top: flyout.top, left: flyout.left }}
          className="fixed z-50 flex items-center gap-1.5 rounded-md border border-[#1E2433] bg-[#12161F] p-2 shadow-2xl"
        >
          {STUDY_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => {
                onSelectColor(c);
                setFlyout(null);
              }}
              className={`h-5 w-5 rounded-full border transition-transform hover:scale-110 ${
                activeColor === c ? 'border-white scale-110' : 'border-white/20'
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
        </div>
      )}
    </aside>
  );
}
