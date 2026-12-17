import type { UTCTimestamp } from 'lightweight-charts';

export type DrawingTool =
  | 'select'
  | 'trendline'
  | 'ray'
  | 'hline'
  | 'vline'
  | 'fib'
  | 'rect'
  | 'circle'
  | 'arrow'
  | 'brush'
  | 'highlighter'
  | 'long_pos'
  | 'short_pos'
  | 'measure'
  | 'note'
  | 'emoji'
  | 'marker_buy'
  | 'marker_sell'
  | 'marker_flag';

export interface StudyPoint {
  time: UTCTimestamp;
  price: number;
}

export interface ChartDrawing {
  id: string;
  tool: Exclude<DrawingTool, 'select'>;
  points: StudyPoint[];
  color: string;
  label?: string;
  emoji?: string;
  createdAt: number;
}

export type CustomIndicatorType = 'ema' | 'sma' | 'bb' | 'supertrend';

export interface CustomIndicatorConfig {
  id: string;
  type: CustomIndicatorType;
  period: number;
  multiplier?: number;
  color: string;
  visible: boolean;
}

export const STUDY_COLORS = [
  '#3B82F6', // Blue
  '#089981', // Bull Green
  '#F23645', // Bear Red
  '#F59E0B', // Amber
  '#A855F7', // Purple
  '#EC4899', // Pink
  '#EAECEF', // White
] as const;

export interface EmojiCategory {
  id: string;
  label: string;
  icon: string;
  emojis: string[];
}

export const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: 'smiles',
    label: 'Smiles & People',
    icon: '😀',
    emojis: [
      '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣',
      '😊', '😇', '🙂', '😉', '😍', '🥰', '😘', '😋',
      '😛', '😜', '🤪', '🤨', '🧐', '🤓', '😎', '🥳',
      '😏', '😒', '😞', '😔', '😟', '😕', '🙁', '😣',
      '😖', '😫', '😩', '🥺', '😢', '😭', '😤', '😠',
      '😡', '🤬', '🤯', '😳', '🥵', '🥶', '😱', '😨',
      '😰', '😥', '😓', '🤗', '🤔', '🤭', '🤫', '🤥',
      '😶', '😐', '😑', '😬', '🙄', '😯', '😴', '🤤',
      '😷', '🤒', '🤕', '🤑', '🤠', '😈', '🤡', '👻',
      '💀', '👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘',
      '🤙', '👈', '👉', '👆', '👇', '☝️', '✋', '👏',
      '🙌', '🤝', '🙏', '💪', '👀', '🧠',
    ],
  },
  {
    id: 'animals',
    label: 'Bulls, Bears & Nature',
    icon: '🐂',
    emojis: [
      '🐂', '🐻', '🦁', '🐯', '🐺', '🦊', '🦈', '🦅',
      '🦉', '🐝', '🦋', '🐢', '🐍', '🐉', '🐳', '🐬',
      '🔥', '⚡', '💥', '✨', '🌟', '🌈', '☀️', '🌙',
      '🌊', '🌪️', '❄️', '🍀', '🌲', '🌵', '🍄', '🌹',
    ],
  },
  {
    id: 'travel',
    label: 'Rockets & Places',
    icon: '🚀',
    emojis: [
      '🚀', '🛸', '✈️', '🛩️', '🚁', '🏎️', '🚂', '🚢',
      '⛵', '⚓', '🗺️', '🧭', '🏔️', '🌋', '🏦', '🏛️',
      '🏗️', '🏭', '🗼', '🗽', '🌍', '🌐', '🛰️', '⏳',
    ],
  },
  {
    id: 'objects',
    label: 'Trading & Objects',
    icon: '💡',
    emojis: [
      '💰', '💵', '💴', '💶', '💷', '💸', '💳', '💎',
      '📈', '📉', '📊', '📋', '📌', '📍', '✏️', '🖊️',
      '🔍', '🔎', '🔐', '🔒', '🔓', '🔑', '💡', '🔔',
      '📣', '📢', '🎯', '🏆', '🥇', '🥈', '🥉', '🎖️',
      '⚙️', '🛠️', '⚖️', '🧲', '🧪', '💣', '🧨', '🛡️',
    ],
  },
  {
    id: 'symbols',
    label: 'Signals & Symbols',
    icon: '⚠️',
    emojis: [
      '✅', '❌', '❎', '⚠️', '🚫', '🛑', '⛔', '⭕',
      '❗', '❓', '‼️', '⁉️', '💯', '🔴', '🟠', '🟡',
      '🟢', '🔵', '🟣', '⚫', '⚪', '🔺', '🔻', '🔸',
      '🔹', '⬆️', '⬇️', '↗️', '↘️', '➡️', '⬅️', '🔄',
    ],
  },
  {
    id: 'flags',
    label: 'Flags',
    icon: '🏁',
    emojis: [
      '🏁', '🚩', '🏴', '🏳️', '🇮🇳', '🇺🇸', '🇬🇧', '🇪🇺',
      '🇯🇵', '🇸🇬', '🇦🇪', '🇨🇦', '🇦🇺', '🇨🇭', '🇭🇰', '🇰🇷',
    ],
  },
];

export const STUDY_EMOJIS = EMOJI_CATEGORIES.flatMap((c) => c.emojis);

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;
