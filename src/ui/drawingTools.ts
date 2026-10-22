import type { Tool } from '../chart/drawings';
import type { ToolGroup } from '../store';
import { showContextMenu, type MenuItem } from './contextMenu';
import { $, press } from './dom';

interface ToolInfo {
  label: string;
  key: string;
  icon: string;
  section?: string;
}

// The first tool of each section of a group's menu names it, as TradingView groups its tools.
const TOOL_GROUPS: Record<ToolGroup, Partial<Record<Tool, ToolInfo>>> = {
  cursor: {
    cursor: { section: 'Cursors', label: 'Cross', key: 'Esc', icon: '<path d="M8 1.5v13M1.5 8h13" />' },
    dot: { label: 'Dot', key: '', icon: '<circle cx="8" cy="8" r="2.2" class="fill" />' },
    arrowcursor: { label: 'Arrow', key: '', icon: '<path d="M3 2v11l3-3 2 5 2-1-2-5h4z" />' },
    demo: { label: 'Demonstration', key: '', icon: '<circle cx="8" cy="8" r="6" stroke-opacity="0.5" /><circle cx="8" cy="8" r="2" class="fill" />' },
    zoom: { section: 'Tools', label: 'Zoom in (drag across the bars)', key: '', icon: '<circle cx="6.5" cy="6.5" r="4.5" /><path d="M10 10l4.5 4.5M4.5 6.5h4M6.5 4.5v4" />' },
    eraser: { label: 'Eraser', key: '', icon: '<path d="M6 14h8M2.5 10.5 9 4l4 4-6 6H5.5z" /><path d="M5.5 7.5l4 4" />' },
  },
  line: {
    trend: { section: 'Lines', label: 'Trend line', key: 'Alt+T', icon: '<path d="M2.5 13.5 13.5 2.5" /><circle cx="2.5" cy="13.5" r="1.5" /><circle cx="13.5" cy="2.5" r="1.5" />' },
    ray: { label: 'Ray', key: '', icon: '<path d="M3 13 14 2" /><circle cx="3" cy="13" r="1.5" /><path d="M10.5 2H14v3.5" />' },
    infoline: { label: 'Info line', key: '', icon: '<path d="M2 14 9 7" /><circle cx="2" cy="14" r="1.3" /><circle cx="9" cy="7" r="1.3" /><rect x="9.5" y="1.5" width="5" height="4" rx="0.8" />' },
    extended: { label: 'Extended line', key: '', icon: '<path d="M1 15 15 1" /><circle cx="5.5" cy="10.5" r="1.4" /><circle cx="10.5" cy="5.5" r="1.4" />' },
    trendangle: { label: 'Trend angle', key: '', icon: '<path d="M2 13 13 4M2 13h12" /><path d="M8 13a6 6 0 0 0-1.2-3.6" />' },
    arrow: { label: 'Arrow', key: 'Alt+W', icon: '<path d="M2.5 13.5 13 3" /><path d="M7.5 3H13v5.5" />' },
    hline: { label: 'Horizontal line', key: 'Alt+H', icon: '<path d="M1 8h14" /><circle cx="8" cy="8" r="1.5" />' },
    hray: { label: 'Horizontal ray', key: 'Alt+J', icon: '<path d="M4.5 8H15" /><circle cx="3" cy="8" r="1.5" />' },
    vline: { label: 'Vertical line', key: 'Alt+V', icon: '<path d="M8 1v14" /><circle cx="8" cy="8" r="1.5" />' },
    crossline: { label: 'Cross line', key: '', icon: '<path d="M8 1v14M1 8h14" /><circle cx="8" cy="8" r="1.5" />' },
    channel: { section: 'Channels', label: 'Parallel channel', key: 'Alt+P', icon: '<path d="M1.5 11 11 3.5M5 14.5l9.5-7.5" /><circle cx="1.5" cy="11" r="1.2" /><circle cx="11" cy="3.5" r="1.2" />' },
    flattop: { label: 'Flat top/bottom', key: '', icon: '<path d="M1.5 4h13M1.5 13 14.5 7" /><circle cx="1.5" cy="13" r="1.2" /><circle cx="14.5" cy="7" r="1.2" />' },
    regression: { label: 'Regression trend', key: '', icon: '<path d="M1.5 6 14.5 1.5M1.5 14.5 14.5 10" /><path d="M1.5 10.2 14.5 5.8" stroke-dasharray="1.5 1.5" />' },
    disjoint: { label: 'Disjoint channel', key: '', icon: '<path d="M1.5 9 14.5 3M1.5 11l13 3" /><circle cx="1.5" cy="9" r="1.2" /><circle cx="14.5" cy="3" r="1.2" />' },
    pitchfork: { section: 'Pitchforks', label: 'Pitchfork', key: '', icon: '<circle cx="2.2" cy="9" r="1.3" /><path d="M3.5 9H6M6 4v10M6 4h8M6 9h8M6 14h8" />' },
    schiff: { label: 'Schiff pitchfork', key: '', icon: '<circle cx="2.2" cy="11" r="1.3" /><path d="M3.5 10.3 6 9M6 4v10M6 4h8M6 9h8M6 14h8" />' },
    modschiff: { label: 'Modified Schiff pitchfork', key: '', icon: '<circle cx="3.5" cy="11.5" r="1.3" /><path d="M4.5 10.6 6 9M6 4v10M6 4h8M6 9h8M6 14h8" />' },
  },
  pattern: {
    xabcd: { section: 'Chart patterns', label: 'XABCD pattern', key: '', icon: '<path d="M1.5 13 4.5 3l3 6 3-4 4 9" /><path d="M1.5 13 7.5 9" stroke-dasharray="1.5 1.5" />' },
    cypher: { label: 'Cypher pattern', key: '', icon: '<path d="M1.5 12 5 4l3 5 3-7 3.5 10" /><path d="M1.5 12 8 9" stroke-dasharray="1.5 1.5" />' },
    headshoulders: { label: 'Head and shoulders', key: '', icon: '<path d="M1 13 3.5 7 6 10l2-7 2 7 2.5-3 2.5 6" /><path d="M1 10h14" stroke-dasharray="1.5 1.5" />' },
    abcd: { label: 'ABCD pattern', key: '', icon: '<path d="M2 13 6 4l3 5 5-7" /><path d="M2 13l7-4" stroke-dasharray="1.5 1.5" />' },
    trianglepattern: { label: 'Triangle pattern', key: '', icon: '<path d="M1.5 3 5 13l3.5-7 3 4" /><path d="M1.5 3 14 9M5 13l9-4" stroke-dasharray="1.5 1.5" />' },
    threedrives: { label: 'Three drives pattern', key: '', icon: '<path d="M1 14 4 9l1.5 2L9 6l1.5 2L14 2" />' },
    elliottimpulse: { section: 'Elliott waves', label: 'Elliott impulse wave (12345)', key: '', icon: '<path d="M1 14 4 9l2 2.5 3-7.5 2 3L15 2" />' },
    elliottcorrection: { label: 'Elliott correction wave (ABC)', key: '', icon: '<path d="M1.5 3 6 11l3-4 5 7" />' },
    elliotttriangle: { label: 'Elliott triangle wave (ABCDE)', key: '', icon: '<path d="M1 2 4 13 7 4l2.5 7.5L12 6l3 4" />' },
    elliottdouble: { label: 'Elliott double combo wave (WXY)', key: '', icon: '<path d="M1.5 3 6 10l3-4 5 8" />' },
    elliotttriple: { label: 'Elliott triple combo wave (WXYXZ)', key: '', icon: '<path d="M1 2 4 8l2-2 3 5 2-2 4 5" />' },
    cyclic: { section: 'Cycles', label: 'Cyclic lines', key: '', icon: '<path d="M2 2v12M6 2v12M10 2v12M14 2v12" />' },
    timecycles: { label: 'Time cycles', key: '', icon: '<path d="M1 12a3.5 3.5 0 0 1 7 0 3.5 3.5 0 0 1 7 0M1 12h14" />' },
    sineline: { label: 'Sine line', key: '', icon: '<path d="M1 8c2-6 4-6 5 0s3 6 5 0 3-6 4 0" />' },
  },
  shape: {
    rect: { section: 'Shapes', label: 'Rectangle', key: 'Alt+B', icon: '<rect x="2.5" y="4" width="11" height="8" rx="1" />' },
    rotrect: { label: 'Rotated rectangle', key: '', icon: '<path d="M2 9.5 9.5 2l4.5 4.5L6.5 14z" />' },
    circle: { label: 'Circle', key: '', icon: '<circle cx="8" cy="8" r="5.8" />' },
    ellipse: { label: 'Ellipse', key: '', icon: '<ellipse cx="8" cy="8" rx="6" ry="4.2" />' },
    triangle: { label: 'Triangle', key: '', icon: '<path d="M8 3 14 13H2z" />' },
    path: { label: 'Path', key: '', icon: '<path d="M2 13 6 6l4 5 4-8" /><path d="M11.5 3.5 14 3l.3 2.6" />' },
    polyline: { label: 'Polyline', key: '', icon: '<path d="M2 12 5 4l5 6 4-7" /><circle cx="2" cy="12" r="1.2" /><circle cx="14" cy="3" r="1.2" />' },
    arc: { label: 'Arc', key: '', icon: '<path d="M2 12a6.5 6.5 0 0 1 12 0" />' },
    curve: { label: 'Curve', key: '', icon: '<path d="M2 13Q8 0 14 13" />' },
    doublecurve: { label: 'Double curve', key: '', icon: '<path d="M1.5 13C5 0 11 16 14.5 3" />' },
    brush: { section: 'Brushes and arrows', label: 'Brush', key: '', icon: '<path d="M2 12.5c2-4 3.5 1.5 6-2s3.5-5.5 6-6.5" />' },
    highlighter: { label: 'Highlighter', key: '', icon: '<path d="M2 11c3-3 5 1 8-2s3-4 4-5" stroke-width="3.2" stroke-opacity="0.45" />' },
    arrowmarker: { label: 'Arrow marker', key: '', icon: '<path d="M2 12.5 9 5.5 7 4h6.5v6.5L12 8.5 5 15.5z" class="fill" />' },
    arrowup: { label: 'Arrow mark up', key: '', icon: '<path d="M8 2 13 8H10v6H6V8H3z" class="fill" />' },
    arrowdown: { label: 'Arrow mark down', key: '', icon: '<path d="M8 14 3 8h3V2h4v6h3z" class="fill" />' },
  },
  fib: {
    fib: {
      section: 'Fibonacci',
      label: 'Fibonacci retracement',
      key: 'Alt+F',
      icon: '<path d="M2 3h12M2 6.5h12M2 9.5h12M2 13h12" /><path d="M3 13 13 3" stroke-dasharray="1.5 1.5" />',
    },
    fibext: {
      label: 'Trend-based Fibonacci extension',
      key: '',
      icon: '<path d="M6 2.5h8M6 5.5h8M6 8.5h8" /><path d="M1.5 14 4.5 9l3 4" stroke-dasharray="1.5 1.5" />',
    },
    fibchannel: { label: 'Fib channel', key: '', icon: '<path d="M1.5 9 12 3M1.5 11.5 12 5.5M1.5 14 12 8" /><circle cx="14" cy="2" r="1.2" />' },
    fibtimezone: { label: 'Fib time zone', key: '', icon: '<path d="M2 2v12M4 2v12M6.5 2v12M10.5 2v12" />' },
    fibfan: { label: 'Fib speed resistance fan', key: '', icon: '<path d="M2 14 14 2M2 14 14 6M2 14 14 10M2 14 10 2M2 14 6 2" />' },
    fibtime: { label: 'Trend-based fib time', key: '', icon: '<path d="M8 2v12M11 2v12M14.5 2v12" /><path d="M1.5 12 4 6l3 5" stroke-dasharray="1.5 1.5" />' },
    fibcircles: { label: 'Fib circles', key: '', icon: '<circle cx="8" cy="8" r="2.5" /><circle cx="8" cy="8" r="4.5" /><circle cx="8" cy="8" r="6.5" />' },
    fibspiral: { label: 'Fib spiral', key: '', icon: '<path d="M8.5 8.5a1 1 0 0 1-1.5-1.3 2.4 2.4 0 0 1 3.4 2.5 4 4 0 0 1-5.2 3A5.6 5.6 0 0 1 3 5a6.5 6.5 0 0 1 11.5 3" />' },
    fibarcs: { label: 'Fib speed resistance arcs', key: '', icon: '<path d="M14 13a3 3 0 0 0-6 0M14 13a6 6 0 0 0-12 0" /><path d="M14 13 3 4" />' },
    fibwedge: { label: 'Fib wedge', key: '', icon: '<path d="M2 13 14 3M2 13h12" /><path d="M8 13a6 6 0 0 0-1.4-3.8M12 13a10 10 0 0 0-2.4-6.4" />' },
    pitchfan: { label: 'Pitchfan', key: '', icon: '<path d="M2 9 14 2M2 9l12 3.5M2 9l12 6.5M14 2v13.5" />' },
    gannbox: { section: 'Gann', label: 'Gann box', key: '', icon: '<rect x="2" y="2" width="12" height="12" /><path d="M5 2v12M8 2v12M11 2v12M2 5h12M2 8h12M2 11h12" stroke-width="0.8" />' },
    gannsquare: { label: 'Gann square', key: '', icon: '<rect x="2" y="2" width="12" height="12" /><path d="M2 14 14 2M2 2l12 12" />' },
    gannfixed: { label: 'Gann square fixed', key: '', icon: '<rect x="2" y="2" width="12" height="12" /><path d="M2 14 14 2M2 14l12-6M2 14 8 2" /><path d="M2 8a6 6 0 0 1 6 6" />' },
    gannfan: { label: 'Gann fan', key: '', icon: '<path d="M2 14 14 2M2 14 14 8M2 14l12-1M2 14 8 2M2 14 3.5 2" />' },
  },
  measure: {
    forecast: { section: 'Forecasting', label: 'Position forecast', key: '', icon: '<path d="M2.5 12 13 4" /><circle cx="2.5" cy="12" r="1.5" /><circle cx="13" cy="4" r="1.5" /><path d="M9 14h5" />' },
    barspattern: { label: 'Bars pattern', key: '', icon: '<path d="M3 5v7M6 3v6M9 6v7M12 4v6M2 7h1M6 7h1M8 9h1M12 6h1" />' },
    ghostfeed: { label: 'Ghost feed', key: '', icon: '<path d="M3 8v5M6 5v6M9 6v5M12 2v6" stroke-dasharray="1.5 1" /><path d="M2 11 7 6l3 2 4-5" />' },
    sector: { label: 'Sector', key: '', icon: '<path d="M3 13 13 5M3 13h10a10 10 0 0 0 0-8" />' },
    measure: { section: 'Measurers', label: 'Measure (or Shift+drag)', key: 'Alt+M', icon: '<path d="M8 2v12M5 5l3-3 3 3M5 11l3 3 3-3" />' },
    pricerange: { label: 'Price range', key: '', icon: '<path d="M8 4v10M5.5 6.5 8 4l2.5 2.5M3 2h10M3 14h10" />' },
    daterange: { label: 'Date range', key: '', icon: '<path d="M4 8h10M11.5 5.5 14 8l-2.5 2.5M2 3v10M14 3v10" />' },
    datepricerange: { label: 'Date and price range', key: '', icon: '<rect x="2" y="2" width="12" height="12" rx="1" /><path d="M8 4.5v7M4.5 8h7" />' },
    vprofile: { section: 'Volume', label: 'Fixed range volume profile', key: '', icon: '<path d="M2 2v12M2 4h5M2 6.5h9M2 9h12M2 11.5h7" />' },
    anchoredvp: { label: 'Anchored volume profile', key: '', icon: '<path d="M3 2v12M3 4h4M3 6.5h8M3 9h11M3 11.5h6" /><circle cx="3" cy="14" r="1.4" />' },
    avwap: { label: 'Anchored VWAP', key: '', icon: '<path d="M3 12c3-1 4-6.5 7-6.5s3 2 4 1.5" /><circle cx="2.4" cy="12.4" r="1.4" />' },
  },
  note: {
    text: { section: 'Text and notes', label: 'Text note', key: 'Alt+N', icon: '<path d="M3 3.5h10M8 3.5V13M6 13h4" />' },
    callout: { label: 'Callout', key: '', icon: '<path d="M2.5 3h11v7H7l-3.5 3.5V10h-1z" /><path d="M5 5.5h6M5 7.7h4" />' },
    pricenote: { label: 'Price note', key: '', icon: '<path d="M2.5 13.5 7 9" /><circle cx="2.5" cy="13.5" r="1.3" /><rect x="6" y="3" width="8.5" height="5.5" rx="1" />' },
    pin: { label: 'Pin', key: '', icon: '<path d="M8 15V9" /><circle cx="8" cy="5.5" r="3.5" class="fill" />' },
    signpost: { label: 'Signpost', key: '', icon: '<path d="M8 15V7" /><rect x="3" y="1.5" width="10" height="5.5" rx="1" />' },
    pricelabel: { label: 'Price label', key: '', icon: '<path d="M3 4h10v6H7l-2.5 3.5V10H3z" /><path d="M5.5 7h5" />' },
    comment: { label: 'Comment', key: '', icon: '<path d="M3 2.5h10a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H6.5L3.5 14v-3.5H3A1.5 1.5 0 0 1 1.5 9V4A1.5 1.5 0 0 1 3 2.5z" />' },
    table: { label: 'Table', key: '', icon: '<rect x="1.5" y="3" width="13" height="10" rx="1" /><path d="M1.5 6.5h13M1.5 9.8h13M6 3v10M10.5 3v10" />' },
    flag: { label: 'Flag mark', key: '', icon: '<path d="M4 14.5V2" /><path d="M4 2.5h9l-2 3 2 3H4" class="fill" />' },
    image: { section: 'Content', label: 'Image', key: '', icon: '<rect x="1.5" y="2.5" width="13" height="11" rx="1" /><circle cx="5.5" cy="6" r="1.3" /><path d="M1.5 12 6 8.5l3 2.5 2.5-2 3 2.5" />' },
    icon: { label: 'Icon (emoji)', key: '', icon: '<circle cx="8" cy="8" r="6.3" /><path d="M5.5 9.8a3 3 0 0 0 5 0" /><circle cx="6" cy="6.6" r=".6" class="fill" /><circle cx="10" cy="6.6" r=".6" class="fill" />' },
  },
};
const GROUPS = Object.keys(TOOL_GROUPS) as ToolGroup[];
export const groupOf = (tool: Tool) => GROUPS.find((g) => tool in TOOL_GROUPS[g]);
export const toolInfo = (tool: Tool) => {
  const group = groupOf(tool);
  return group ? TOOL_GROUPS[group][tool] : undefined;
};
export const TOOLS = GROUPS.flatMap((g) => Object.entries(TOOL_GROUPS[g]) as [Tool, ToolInfo][]);
export const toolIcon = (tool: Tool) => {
  const icon = toolInfo(tool)?.icon;
  if (icon) {
    return `<svg viewBox="0 0 16 16" aria-hidden="true">${icon}</svg>`;
  }
  return document.querySelector(`#tools [data-tool="${tool}"] svg`)?.outerHTML ?? '';
};
export const SHORTCUTS: Record<string, Tool> = {
  KeyT: 'trend',
  KeyH: 'hline',
  KeyJ: 'hray',
  KeyV: 'vline',
  KeyF: 'fib',
  KeyB: 'rect',
  KeyM: 'measure',
  KeyN: 'text',
  KeyW: 'arrow',
  KeyP: 'channel',
  KeyL: 'long',
  KeyK: 'short',
};
// Phone drawing: the rail is hidden on small screens, so its essentials live in a bottom sheet.
const DRAW_SHEET_TOOLS: [Tool, string][] = [
  ['hline', 'Horizontal line'],
  ['trend', 'Trend line'],
  ['ray', 'Ray'],
  ['hray', 'Horizontal ray'],
  ['fib', 'Fib retracement'],
  ['long', 'Long position'],
  ['short', 'Short position'],
  ['text', 'Text'],
  ['callout', 'Callout'],
];

export interface DrawingToolsOptions {
  groupTools: () => Record<ToolGroup, Tool>;
  select: (tool: Tool) => void;
  alert: () => void;
  clear: () => void;
}

// The drawing rail, with a tool per group that its menu changes, and the phone's drawing sheet.
export class DrawingTools {
  private readonly rail = $('#tools');
  private readonly sheet = $<HTMLDialogElement>('#draw-sheet');

  constructor(private readonly opts: DrawingToolsOptions) {
    for (const b of this.rail.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
      b.addEventListener('click', () => opts.select(b.dataset.tool as Tool));
    }
    for (const pick of this.rail.querySelectorAll<HTMLButtonElement>('[data-pick]')) {
      pick.addEventListener('click', () => {
        const r = pick.getBoundingClientRect();
        const tools = TOOL_GROUPS[pick.dataset.pick as ToolGroup];
        showContextMenu(
          r.right + 6,
          r.top - 22,
          (Object.keys(tools) as Tool[]).flatMap((tool): MenuItem[] => {
            const { label, key, section } = tools[tool]!;
            const item = { label, hint: key, icon: toolIcon(tool), action: () => opts.select(tool) };
            return section ? [{ heading: section }, item] : [item];
          }),
        );
      });
    }
    this.sheet.querySelector('.draw-tools')!.replaceChildren(
      ...DRAW_SHEET_TOOLS.map(([tool, label]) => {
        const button = document.createElement('button');
        button.className = 'draw-tool';
        button.dataset.tool = tool;
        button.innerHTML = `${toolIcon(tool)}<span></span>`;
        button.querySelector('span')!.textContent = label;
        return button;
      }),
    );
    this.sheet.addEventListener('click', (e) => this.onSheetClick(e));
  }

  render(activeTool: Tool) {
    const groupTools = this.opts.groupTools();
    for (const b of this.rail.querySelectorAll<HTMLButtonElement>('[data-group]')) {
      const tool = groupTools[b.dataset.group as ToolGroup];
      const info = toolInfo(tool);
      if (!info) {
        continue;
      }
      b.dataset.tool = tool;
      b.title = info.key ? `${info.label} (${info.key})` : info.label;
      b.innerHTML = toolIcon(tool);
    }
    for (const b of this.rail.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
      press(b, b.dataset.tool === activeTool);
    }
  }

  openSheet() {
    this.sheet.showModal();
  }

  private onSheetClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    const tool = target.closest<HTMLElement>('[data-tool]')?.dataset.tool as Tool | undefined;
    const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (target === this.sheet || act === 'close') {
      this.sheet.close();
    } else if (tool) {
      this.sheet.close();
      this.opts.select(tool);
    } else if (act === 'alert') {
      this.sheet.close();
      this.opts.alert();
    } else if (act === 'clear') {
      this.sheet.close();
      this.opts.clear();
    }
  }
}
