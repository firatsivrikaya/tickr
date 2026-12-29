import { newId } from '../chart/drawings';
import { parseSymbol, type Market, type SymbolInfo } from '../data/symbols';
import { formatSymbolList, parseSymbolList, resolveSymbols, symbolLookup, type ResolvedSymbols } from '../data/symbolList';
import { download } from '../export';
import { saveFlags, WATCHLIST_COLUMNS, type WatchlistColumn, type WatchlistData } from '../store';
import { copyText, showContextMenu, type MenuItem } from './contextMenu';
import { toast } from './notify';
export { followDrag } from './watchlistDrag';
import { transfer } from './watchlistDrag';
import { FLAGGED, type SortKey, type Watchlist } from './watchlist';

const COLUMN_NAMES: Record<SortKey, string> = {
  symbol: 'Symbol',
  price: 'Last price',
  change: 'Change',
  changePct: 'Change %',
  volume: 'Volume',
  extended: 'Extended hours %',
  cap: 'Market cap',
  pe: 'P/E',
  yield: 'Dividend yield',
};

function toggleColumn(watchlist: Watchlist, column: WatchlistColumn) {
  const { columns } = watchlist.opts;
  watchlist.chooseColumns(columns.includes(column) ? columns.filter((c) => c !== column) : [...columns, column]);
}

export function showListsMenu(watchlist: Watchlist, at: DOMRect) {
  const { sort } = watchlist;
  showContextMenu(at.right - 200, at.bottom + 4, [
    {
      label: 'Columns',
      submenu: () =>
        WATCHLIST_COLUMNS.map((c) => ({
          label: COLUMN_NAMES[c],
          checked: watchlist.chosen.includes(c),
          ...(watchlist.chosen.includes(c) && !watchlist.shown.includes(c) ? { hint: 'Widen the sidebar' } : {}),
          action: () => toggleColumn(watchlist, c),
        })),
    },
    {
      label: 'Sort by',
      submenu: () => [
        { label: 'My own order', checked: !sort, action: () => watchlist.setSort(null) },
        'separator',
        ...watchlist.sortable.map((key) => ({
          label: COLUMN_NAMES[key],
          checked: sort?.key === key,
          ...(sort?.key === key ? { hint: sort.dir === 1 ? 'Ascending' : 'Descending' } : {}),
          action: () => watchlist.setSort({ key, dir: sort?.key === key ? (sort.dir === 1 ? -1 : 1) : key === 'symbol' ? 1 : -1 }),
        })),
      ],
    },
    { label: 'Performance…', action: () => watchlist.opts.openPerformance() },
    { label: 'News…', action: () => watchlist.opts.openNews() },
    { label: 'Earnings and dividends…', action: () => watchlist.opts.openCalendar() },
    'separator',
    { label: 'Import from a text file…', action: () => pickLists(watchlist.feed, (lists) => addLists(watchlist, lists)) },
    {
      label: 'Export every list',
      disabled: !watchlist.lists.some((l) => l.symbols.length),
      action: () => exportLists(watchlist.lists),
    },
  ]);
}

export function showListMenu(watchlist: Watchlist, list: WatchlistData, at: DOMRect) {
  const { lists, opts } = watchlist;
  if (list.id === FLAGGED) {
    showContextMenu(at.left, at.bottom + 4, [
      { label: 'Performance…', action: () => opts.openPerformance(FLAGGED) },
      { label: 'News…', action: () => opts.openNews(FLAGGED) },
      { label: 'Flag a symbol…', action: () => opts.pickSymbol((s) => watchlist.setFlag(s, watchlist.lastFlag)) },
      { label: 'Remove all flags', danger: true, action: () => clearFlags(watchlist) },
    ]);
    return;
  }
  const place = lists.indexOf(list);
  showContextMenu(at.left, at.bottom + 4, [
    { label: 'Add symbol…', action: () => opts.pickSymbol((s) => watchlist.addTo(list.id, s)) },
    { label: 'Performance…', disabled: list.symbols.length === 0, action: () => opts.openPerformance(list.id) },
    { label: 'News…', disabled: list.symbols.length === 0, action: () => opts.openNews(list.id) },
    { label: 'Alert on this list…', disabled: list.symbols.length === 0, action: () => opts.alertOnList(list) },
    { label: 'Alert on its earnings and news…', disabled: list.symbols.length === 0, action: () => opts.alertOnNews(list) },
    { label: 'Export as a text file', disabled: list.symbols.length === 0, action: () => exportLists([list]) },
    { label: 'Rename…', action: () => void renameList(watchlist, list) },
    { label: 'Move up', disabled: place === 0, action: () => moveList(watchlist, list, -1) },
    { label: 'Move down', disabled: place === lists.length - 1, action: () => moveList(watchlist, list, 1) },
    'separator',
    { label: 'New list…', action: () => void watchlist.newList() },
    { label: `Delete ${list.name}`, danger: true, disabled: lists.length === 1, action: () => deleteList(watchlist, list) },
  ]);
}

export function showRowMenu(watchlist: Watchlist, list: WatchlistData, symbol: string, x: number, y: number) {
  const flagged = list.id === FLAGGED;
  const others = watchlist.lists.filter((l) => l.id !== list.id);
  const transferTo = (copy: boolean): MenuItem => ({
    label: copy ? 'Copy to' : 'Move to',
    submenu: () => [
      ...others.map((l) => ({
        label: l.name,
        disabled: l.symbols.includes(symbol),
        action: () => transfer(watchlist, symbol, list.id, l.id, copy),
      })),
      ...(others.length ? ['separator' as const] : []),
      { label: 'New list…', action: () => void watchlist.newList(symbol, copy ? null : list) },
    ],
  });
  showContextMenu(x, y, [
    { label: 'Open chart', action: () => watchlist.opts.onSelect(symbol) },
    { label: 'Copy symbol', action: () => copyText(parseSymbol(symbol).ticker) },
    watchlist.flagMenu(symbol),
    'separator',
    ...(flagged ? [] : [transferTo(false)]),
    transferTo(true),
    'separator',
    {
      label: flagged ? 'Remove flag' : `Remove from ${list.name}`,
      hint: 'Del',
      danger: !flagged,
      action: () => watchlist.removeSymbol(list, symbol),
    },
  ]);
}

function clearFlags(watchlist: Watchlist) {
  const before = watchlist.flags;
  const set = (flags: typeof before) => {
    watchlist.flags = flags;
    saveFlags(flags);
    watchlist.render();
  };
  set({});
  watchlist.opts.undo('Removed all flags', () => set({ ...before, ...watchlist.flags }));
}

function moveList(watchlist: Watchlist, list: WatchlistData, dir: -1 | 1) {
  const { lists } = watchlist;
  const at = lists.indexOf(list);
  const to = at + dir;
  if (to < 0 || to >= lists.length) {
    return;
  }
  [lists[at], lists[to]] = [lists[to], lists[at]];
  watchlist.changed();
}

async function renameList(watchlist: Watchlist, list: WatchlistData) {
  const name = await watchlist.opts.prompt('Rename watchlist', list.name);
  if (name) {
    list.name = name;
    watchlist.changed();
  }
}

function deleteList(watchlist: Watchlist, list: WatchlistData) {
  const at = watchlist.lists.indexOf(list);
  watchlist.lists = watchlist.lists.filter((l) => l !== list);
  if (watchlist.activeId === list.id) {
    watchlist.activeId = watchlist.lists[Math.min(at, watchlist.lists.length - 1)].id;
  }
  watchlist.changed();
  watchlist.opts.undo(`Deleted watchlist ${list.name}`, () => {
    if (watchlist.lists.includes(list)) {
      return;
    }
    watchlist.lists.splice(Math.min(at, watchlist.lists.length), 0, list);
    watchlist.changed();
  });
}

export function addLists(watchlist: Watchlist, found: Found[]) {
  const added = found.map((l) => ({ ...l, id: newId() }));
  watchlist.lists.push(...added);
  watchlist.activeId = added[0].id;
  watchlist.changed();
  document.querySelector(`[data-list="${added[0].id}"]`)?.scrollIntoView({ block: 'nearest' });
  watchlist.opts.undo(`Imported ${added.map((l) => `${l.name} (${l.symbols.length})`).join(', ')}`, () => {
    watchlist.lists = watchlist.lists.filter((l) => !added.includes(l));
    if (!watchlist.lists.some((l) => l.id === watchlist.activeId)) {
      watchlist.activeId = watchlist.lists[0].id;
    }
    watchlist.changed();
  });
}

function exportLists(lists: WatchlistData[]) {
  const name = lists.length === 1 ? lists[0].name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Watchlist' : 'Watchlists';
  download(`${name}.txt`, new Blob([`${formatSymbolList(lists)}\n`], { type: 'text/plain' }));
}

type Found = Pick<WatchlistData, 'name' | 'symbols'>;
interface CryptoSearch {
  searchMarket?(market: Market, query: string): Promise<SymbolInfo[]>;
}

export function pickLists(feed: CryptoSearch, add: (lists: Found[]) => void) {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.txt,.csv,text/plain' });
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) {
      void importFile(file, feed, add).catch((e: unknown) => toast('Couldn’t import', e instanceof Error ? e.message : String(e)));
    }
  });
  input.click();
}

async function importFile(file: File, feed: CryptoSearch, add: (lists: Found[]) => void) {
  const sections = parseSymbolList(await file.text());
  const lookup = symbolLookup((pair) => feed.searchMarket?.('crypto', pair) ?? Promise.resolve([]));
  const resolved = await resolveSymbols(sections.flatMap((s) => s.symbols), lookup);
  const lists = sections
    .map((s) => ({
      name: s.name ?? (file.name.replace(/\.\w+$/, '') || 'Imported'),
      symbols: [...new Set(s.symbols.flatMap((entry) => resolved.ids.get(entry) ?? []))],
    }))
    .filter((l) => l.symbols.length);
  if (lists.length) {
    add(lists);
  }
  if (resolved.unknown.length || resolved.unchecked.length) {
    report(resolved);
  } else if (!lists.length) {
    toast('Nothing to import', `${file.name} has no symbols in it.`);
  }
}

function report({ ids, unknown, unchecked }: ResolvedSymbols) {
  const dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog wl-report' });
  const left = unknown.length + unchecked.length;
  dialog.setAttribute('aria-label', 'Symbols left out');
  dialog.innerHTML =
    '<h3 class="is-title"></h3><div class="is-body"><p></p><textarea readonly rows="5" aria-label="Symbols left out"></textarea></div>' +
    '<footer class="is-footer"><span class="spacer"></span><button class="btn primary">Close</button></footer>';
  dialog.querySelector('h3')!.textContent = `${left} of ${ids.size + left} symbols left out`;
  dialog.querySelector('p')!.textContent = [
    ...(unknown.length ? ['tickr has no symbol by these names.'] : []),
    ...(unchecked.length ? [`${unchecked.length === left ? 'These' : unchecked.join(', ')} couldn’t be checked: their market can’t be reached, or US stocks aren’t connected.`] : []),
  ].join(' ');
  dialog.querySelector('textarea')!.value = [...unknown, ...unchecked].join(', ');
  dialog.querySelector('button')!.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
