import './style.css';
import { initTheme } from './theme';
import trophySpriteUrl from './assets/trophy.svg?url&no-inline';
import type { Item, Kind, PublicState } from './model';
import { PetStrokeCounter } from './pet-strokes';
import { peroteiReaction } from './perotei';
import { achievementStorageKey, achievementStore, type Achievements } from './achievement-storage';
import { Game, ACHIEVEMENTS } from './game';
import type { AchievementDefinition, AchievementId } from './achievements';
import { recommend, sample, resetSolver, type Recommendation } from './solver-client';
import { SolverError, solverErrorDetail } from './solver-error';

import { PRESETS, getPreset, STRATEGY_NAMES, type Preset } from './presets';
import { updateSettings } from './settings';

type Mode = 'helper' | 'duel';
type Draft = { cells: number[]; kind: Kind | 'empty' | null };

const settings = updateSettings();
initTheme(settings.theme);

const appElement = document.querySelector<HTMLElement>('#app');
if (!appElement) throw Error('App element missing');
const app = appElement;
const dialogElement = document.querySelector<HTMLDialogElement>('#achievements-dialog');
const listElement = document.querySelector<HTMLDivElement>('#achievement-list');
const badgeElement = document.querySelector<HTMLImageElement>('#achievement-badge');
const menuElement = document.querySelector<HTMLDetailsElement>('#top-menu');
const helperButtonElement = document.querySelector<HTMLButtonElement>('#helper-tab');
const duelButtonElement = document.querySelector<HTMLButtonElement>('#duel-tab');
const presetDialogElement = document.querySelector<HTMLDialogElement>('#preset-dialog');
const presetOptionsElement = document.querySelector<HTMLElement>('#preset-options');
const appStatusElement = document.querySelector<HTMLElement>('#app-status');
const achievementStatusElement = document.querySelector<HTMLElement>('#achievement-status');
if (
  !dialogElement ||
  !listElement ||
  !badgeElement ||
  !menuElement ||
  !helperButtonElement ||
  !duelButtonElement ||
  !presetDialogElement ||
  !presetOptionsElement ||
  !appStatusElement ||
  !achievementStatusElement
)
  throw Error('Static UI element missing');
const achievementsDialog = dialogElement;
const achievementList = listElement;
const achievementBadge = badgeElement;
const tickerElement = document.querySelector<HTMLDivElement>('#achievement-ticker');
if (!tickerElement) throw Error('Achievement ticker missing');
const achievementTicker = tickerElement;
const achievementQueue: AchievementDefinition[] = [];
let tickerBusy = false;
const topMenu = menuElement;
const helperButton = helperButtonElement;
const duelButton = duelButtonElement;
const presetDialog = presetDialogElement;
const presetOptions = presetOptionsElement;
const appStatus = appStatusElement;
const achievementStatus = achievementStatusElement;
presetDialog.addEventListener('close', () => document.querySelector<HTMLElement>('#preset-select')?.focus());
presetOptions.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-preset]');
  if (!button?.dataset.preset) return;
  presetDialog.close();
  if (button.dataset.preset !== preset.id) selectPreset(button.dataset.preset);
  updateSettings({ presetId: preset.id });
});
achievementsDialog.addEventListener('close', () => {
  topMenu.querySelector<HTMLElement>('summary')?.focus();
});
let preset = getPreset(settings.presetId);
let sizes = preset.kinds.map(({ width, height }) => `${height}×${width}`);
let limits = preset.kinds.map(({ count }) => count);
let widths = preset.kinds.map(({ width }) => width);
let heights = preset.kinds.map(({ height }) => height);
const emptyState = (): PublicState => ({ opened: [], items: [] });
let mode: Mode = 'helper';
let helper = emptyState();
const helperHistory: PublicState[] = [];
let selected: number | null = null;
const boardCursor = { helper: 0, duel: 0 };
let draft: Draft | null = null;
let manualShape = false;
let kind: Kind | 'empty' = 'empty';
let anchor = 0;
let rotated = false;
let advice: Recommendation | null = null;
let adviceBusy = false;
let adviceError = '';
let feedback = '';
let invalid = false;
let game: Game | null = null;
let gameBusy = false;
let gameError = '';
let cpuPhrase = '';
let cpuMood: 'normal' | 'excited' | 'sad' = 'normal';
let cancelPetting = () => {};
let refreshPetting = () => {};
let showCpuBoard = false;
let continuing = false;
let adviceRequest = 0;
let duelRequest = 0;
let gestureActive = false;
let pendingRender = false;
let showBoardWithDraft = false;

function label(cell: number): string {
  return `${'abcdefghi'[cell % 9]}${5 - Math.floor(cell / 9)}`;
}
function cloneState(state: PublicState): PublicState {
  return { opened: [...state.opened], items: state.items.map((item) => ({ kind: item.kind, cells: [...item.cells] })) };
}
function findItem(state: PublicState, cell: number): Item | undefined {
  return state.items.find((item) => item.cells.includes(cell));
}
function dims(itemKind: Kind, turn = rotated): [number, number] {
  return turn ? [heights[itemKind], widths[itemKind]] : [widths[itemKind], heights[itemKind]];
}
function rect(topLeft: number, width: number, height: number): number[] {
  if (topLeft < 0 || topLeft > 44 || (topLeft % 9) + width > 9 || Math.floor(topLeft / 9) + height > 5) return [];
  return Array.from({ length: width * height }, (_, i) => topLeft + Math.floor(i / width) * 9 + (i % width));
}
function setHelper(next: PublicState, message = '') {
  helperHistory.push(cloneState(helper));
  helper = next;
  selected = null;
  draft = null;
  invalid = false;
  feedback = message;
  void updateAdvice();
}
async function updateAdvice(retrying = false) {
  if (mode !== 'helper' || (retrying && adviceBusy)) return;
  const request = ++adviceRequest;
  if (adviceBusy || retrying) resetSolver();
  const state = cloneState(helper);
  const presetId = preset.id;
  adviceBusy = true;
  advice = null;
  if (!retrying) adviceError = '';
  render();
  try {
    const next = await recommend(state, presetId);
    if (request !== adviceRequest) return;
    invalid = !next.valid;
    advice = next;
    adviceError = '';
  } catch (error) {
    if (request !== adviceRequest) return;
    invalid = false;
    advice = null;
    adviceError = solverErrorDetail(error) || '計算できませんでした。';
  } finally {
    if (request === adviceRequest) {
      adviceBusy = false;
      render();
    }
  }
}
function shapeKind(start: number, end: number): Kind | null {
  const rows = Math.abs(Math.floor(start / 9) - Math.floor(end / 9)) + 1;
  const columns = Math.abs((start % 9) - (end % 9)) + 1;
  const found = preset.kinds.findIndex(
    ({ width, height, count }) =>
      count > 0 && ((rows === height && columns === width) || (rows === width && columns === height)),
  );
  return found < 0 ? null : (found as Kind);
}
function draftProblem(): string {
  if (!draft) return '';
  if (draft.kind === null || !draft.cells.length) return 'この長方形は選択中のプリセットの備品の形ではありません。';
  if (selected === null || !draft.cells.includes(selected)) return '選んだマスを含む形にしてください。';
  if (draft.cells.some((cell) => helper.opened.includes(cell))) return '記録済みのマスと重なっています。';
  const itemKind = draft.kind;
  if (itemKind !== 'empty' && helper.items.filter((item) => item.kind === itemKind).length >= limits[itemKind])
    return `${sizes[itemKind]} は ${limits[itemKind]} 個までです。`;
  return '';
}
function draftFromForm() {
  if (selected === null) return;
  const hit = selected;
  if (kind === 'empty') draft = { cells: [hit], kind: 'empty' };
  else {
    const [width, height] = dims(kind);
    if (!rect(anchor, width, height).includes(hit))
      anchor = Array.from({ length: 45 }, (_, i) => i).find((i) => rect(i, width, height).includes(hit)) ?? 0;
    draft = { cells: rect(anchor, width, height), kind };
  }
  render();
}
function confirmDraft() {
  if (!draft || draftProblem()) return;
  const pending = draft;
  manualShape = false;
  kind = 'empty';
  setHelper({
    opened: [...helper.opened, ...pending.cells],
    items:
      pending.kind === 'empty' || pending.kind === null
        ? helper.items
        : [...helper.items, { kind: pending.kind, cells: pending.cells }],
  });
}
function correctSelected() {
  if (selected === null) return;
  const item = findItem(helper, selected);
  if (item) {
    const itemCells = new Set(item.cells);
    setHelper(
      {
        opened: helper.opened.filter((cell) => !itemCells.has(cell)),
        items: helper.items.filter((entry) => entry !== item),
      },
      '備品とその開封記録を消しました。正しい形で入力し直せます。',
    );
  } else if (helper.opened.includes(selected)) {
    setHelper({ ...helper, opened: helper.opened.filter((cell) => cell !== selected) }, '開封記録を消しました。');
  }
}
function undo() {
  const previous = helperHistory.pop();
  if (!previous) return;
  helper = previous;
  advice = null;
  invalid = false;
  selected = null;
  draft = null;
  feedback = '直前の入力を取り消しました。';
  updateAdvice();
}
function resetHelper() {
  if (!helper.opened.length && !helper.items.length) return;
  setHelper(emptyState(), '新しい盤面を始めました。誤操作なら「ひとつ戻す」で復元できます。');
}
function duelBoardLocked(): boolean {
  if (mode !== 'duel') return false;
  if (!game || gameBusy) return true;
  const player = game.player;
  return (
    player.finished ||
    player.items.length === preset.itemCount ||
    (game.result !== 'playing' && !(game.result === 'loss' && continuing))
  );
}
function selectedAnchor(cell: number) {
  if (duelBoardLocked()) return;
  boardCursor[mode] = cell;
  selected = cell;
  if (mode === 'helper') {
    kind = 'empty';
    manualShape = false;
    draft = { cells: [cell], kind: 'empty' };
    showBoardWithDraft = true;
  }
  render();
}
function boardCell(
  state: PublicState,
  cell: number,
  recommendation: number | null = null,
  index?: number,
  readOnly = false,
  disabled = false,
): string {
  const item = findItem(state, cell);
  const itemNumber = item ? state.items.indexOf(item) + 1 : 0;
  const opened = state.opened.includes(cell);
  const preview = mode === 'helper' && !readOnly && draft?.cells.includes(cell);
  const classes = [
    'cell',
    item ? `item-${opened ? 'open' : 'known'} kind-${item.kind}` : opened ? 'empty' : '',
    recommendation === cell ? 'recommended' : '',
    preview ? 'draft' : '',
    preview && draftProblem() ? 'draft-invalid' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const status = item
    ? `${sizes[item.kind]}、${mode === 'helper' && !readOnly ? '' : `備品${itemNumber}、`}${opened ? '開封済み' : '位置が判明・未開封'}`
    : opened
      ? '空・開封済み'
      : '未開封';
  const content =
    index !== undefined
      ? index
      : item
        ? readOnly
          ? item.kind === 0
            ? '━'
            : item.kind === 1
              ? '▦'
              : '▰'
          : itemNumber
        : opened
          ? '·'
          : '';
  const tag = readOnly ? 'div' : 'button';
  return `<${tag} ${readOnly ? '' : `type="button" tabindex="${!disabled && boardCursor[mode] === cell ? 0 : -1}" ${disabled ? 'disabled' : ''}`} class="${classes}" data-cell="${cell}" style="grid-row:${Math.floor(cell / 9) + 1};grid-column:${(cell % 9) + 1}" aria-label="${label(cell)}、${status}${preview ? '、確定前の選択' : ''}${recommendation === cell ? '、おすすめ' : ''}${index === undefined ? '' : `、${index}${readOnly ? '手目' : '番目'}`}" ${readOnly ? '' : `aria-pressed="${selected === cell}"`}>${content}</${tag}>`;
}
function itemBoundaries(state: PublicState): string {
  return state.items
    .map((item, index) => {
      const rows = item.cells.map((cell) => Math.floor(cell / 9));
      const columns = item.cells.map((cell) => cell % 9);
      const top = Math.min(...rows);
      const left = Math.min(...columns);
      return `<div class="item-boundary kind-${item.kind}" data-item-index="${index}" style="grid-row:${top + 1}/span ${Math.max(...rows) - top + 1};grid-column:${left + 1}/span ${Math.max(...columns) - left + 1}" aria-hidden="true"></div>`;
    })
    .join('');
}
function boardCoordinates(): string {
  return `<div class="board-ranks" aria-hidden="true">${[5, 4, 3, 2, 1].map((rank) => `<span>${rank}</span>`).join('')}</div><div class="board-files" aria-hidden="true">${Array.from('abcdefghi', (file) => `<span>${file}</span>`).join('')}</div>`;
}
function renderBoard(state: PublicState, target: string, recommendation: number | null = null): string {
  const numbers = new Map<number, number>();
  if (mode === 'helper') {
    let order = 0;
    const counted = new Set<Item>();
    for (const cell of state.opened) {
      const item = findItem(state, cell);
      if (item) {
        if (counted.has(item)) continue;
        counted.add(item);
        order++;
        for (const itemCell of item.cells) numbers.set(itemCell, order);
      } else numbers.set(cell, ++order);
    }
  }
  const locked = duelBoardLocked();
  const guidance =
    mode === 'helper'
      ? '数字は確定順・備品は全体で1件'
      : gameBusy
        ? '対戦を進めています…'
        : game?.player.items.length === preset.itemCount &&
            !game.player.finished &&
            (game.result === 'playing' || (game.result === 'loss' && continuing))
          ? '判明済みのマスは回収ボタンで開封'
          : game?.result !== 'playing'
            ? '対戦結果を確認してください'
            : 'タップしてマスを選択';
  return `<div class="board-frame"><div class="board-coordinates">${boardCoordinates()}<div class="board${mode === 'helper' ? ' helper-board' : ''}" id="${target}" role="group" aria-label="a〜i列・1〜5段の盤面" ${locked ? '' : 'aria-describedby="board-keys"'}>${Array.from({ length: 45 }, (_, i) => boardCell(state, i, recommendation, numbers.get(i), false, locked)).join('')}${itemBoundaries(state)}</div></div><div class="board-foot" ${mode === 'duel' && gameBusy ? 'id="duel-progress" tabindex="-1"' : ''}>${guidance}${locked ? '' : '<span id="board-keys">矢印キーで移動、Enter またはスペースで選択</span>'}</div></div>`;
}
function renderCpuBoard(): string {
  if (!game || game.result === 'playing' || !showCpuBoard) return '';
  const currentGame = game;
  const board = currentGame.reveal();
  const state = { opened: currentGame.cpu.opened, items: board };
  return `<div class="cpu-board-wrap"><p class="cpu-board-label">ペロ帝の開封順</p><div class="board-frame"><div class="board-coordinates">${boardCoordinates()}<div class="board cpu-board" role="group" aria-label="ペロ帝が開けた順番の盤面">${Array.from({ length: 45 }, (_, i) => boardCell(state, i, null, state.opened.includes(i) ? state.opened.indexOf(i) + 1 : undefined, true)).join('')}${itemBoundaries(state)}</div></div></div></div>`;
}
function renderShape(shape: Preset['kinds'][number], kind: number): string {
  return `<span class="item-shape kind-${kind}" style="--shape-columns:${shape.width}" aria-hidden="true">${'<i></i>'.repeat(shape.width * shape.height)}</span>`;
}
function presetDescription(entry: Preset): string {
  return entry.kinds.map(({ width, height, count }) => `縦${height}×横${width}が${count}個`).join('、');
}
function renderPresetShapes(entry: Preset): string {
  return `<span class="preset-shapes" aria-hidden="true">${entry.kinds.map((shape, i) => `<span class="preset-item"><span class="preset-item-figure">${renderShape(shape, i)}<b>× ${shape.count}</b></span><small>${shape.height}×${shape.width}</small></span>`).join('')}</span>`;
}
function preparePresetPicker(): void {
  const resetNote = presetDialog.querySelector<HTMLElement>('#preset-reset-note');
  const hasRecords =
    helperHistory.length > 0 || draft !== null || (game?.round ?? 0) > 0 || (game !== null && gameBusy);
  if (resetNote) resetNote.hidden = !hasRecords;
  presetOptions.innerHTML = PRESETS.map(
    (entry) =>
      `<button type="button" class="preset-option" data-preset="${entry.id}" ${entry.id === preset.id ? 'autofocus' : ''} aria-pressed="${entry.id === preset.id}" aria-label="${presetDescription(entry)}">${renderPresetShapes(entry)}<span class="preset-option-footer">${entry.itemCount}個・${entry.area}マス</span></button>`,
  ).join('');
}
function renderInventory(state: PublicState): string {
  return `<div class="inventory">${limits.map((limit, i) => `<div class="inventory-row">${renderShape(preset.kinds[i], i)}<span>${sizes[i]} の備品</span><b>${state.items.filter((item) => item.kind === i).length} / ${limit}</b></div>`).join('')}</div><progress class="progress" value="${state.items.length}" max="${preset.itemCount}" aria-label="備品の発見状況">${state.items.length} / ${preset.itemCount}</progress>`;
}
function showNextAchievement(): void {
  const entry = achievementQueue.shift();
  if (!entry) {
    tickerBusy = false;
    return;
  }
  tickerBusy = true;
  achievementTicker.dataset.achievementId = String(entry.id);
  achievementTicker.innerHTML = `<svg class="trophy-svg ${entry.medal}" aria-hidden="true"><use href="${trophySpriteUrl}#trophy-symbol"></use></svg>`;
  const text = document.createElement('span');
  text.innerHTML = '<small>実績を解除しました</small>';
  const name = document.createElement('strong');
  name.textContent = entry.name;
  text.append(name);
  achievementTicker.append(text);
  achievementStatus.textContent = `実績を解除しました。${entry.name}`;
  achievementTicker.hidden = false;
  achievementTicker.showPopover?.();
  window.setTimeout(() => {
    achievementTicker.hidePopover?.();
    achievementTicker.hidden = true;
    achievementTicker.replaceChildren();
    showNextAchievement();
  }, 4500);
}
function notifyAchievements(earned: AchievementId[]): void {
  if (!earned.length) return;
  for (const entry of ACHIEVEMENTS) if (earned.includes(entry.id)) achievementQueue.push(entry);
  refreshVisibleAchievements();
  if (!tickerBusy) showNextAchievement();
}
function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
function renderAchievements(achievements: Achievements): string {
  return ACHIEVEMENTS.map((entry) => {
    const earned = Boolean(achievements[entry.id]);
    const name = escapeHtml(entry.name);
    const description = escapeHtml(earned ? (entry.unlockedDescription ?? entry.description) : entry.description);
    const metal = entry.medal === 'bronze' ? '銅' : entry.medal === 'silver' ? '銀' : '金';
    return `<div class="achievement ${earned ? `earned ${entry.medal}` : ''}" aria-label="${earned ? `${name}、` : ''}${description}、${earned ? `${metal}トロフィー、獲得済み` : '未獲得'}"><svg class="trophy-svg ${earned ? entry.medal : ''}" aria-hidden="true"><use href="${trophySpriteUrl}#trophy-symbol"></use></svg><span>${earned ? name : ''}<small>${earned ? `${metal}・` : ''}${description}</small></span></div>`;
  }).join('');
}
async function refreshAchievements(showList = achievementsDialog.open): Promise<void> {
  const achievements = await achievementStore.read();
  achievementBadge.hidden = mode !== 'duel' || !ACHIEVEMENTS.every(({ id }) => achievements[id]);
  if (showList) achievementList.innerHTML = renderAchievements(achievements);
}
function prepareAchievements() {
  topMenu.open = false;
  achievementList.replaceChildren();
  void refreshAchievements(true);
}
function refreshVisibleAchievements() {
  if (mode === 'duel' || achievementsDialog.open) void refreshAchievements();
}
let achievementChanges: BroadcastChannel | undefined;
try {
  achievementChanges = new BroadcastChannel(achievementStorageKey);
  achievementChanges.onmessage = refreshVisibleAchievements;
} catch {
  // Refresh on focus when cross-tab notifications are unavailable.
}
window.addEventListener('focus', refreshVisibleAchievements);
const saveNotice = document.querySelector<HTMLElement>('#achievement-save-notice');
if (!saveNotice) throw Error('Achievement save notice missing');
achievementStore.onUpdate = (earned, committed) => {
  saveNotice.hidden = !achievementStore.hasUnsavedChanges;
  if (committed) achievementChanges?.postMessage('saved');
  notifyAchievements(earned);
};
topMenu.querySelector('#open-achievements')?.addEventListener('click', prepareAchievements);
const aboutDialog = document.querySelector<HTMLDialogElement>('#about-dialog');
if (!aboutDialog) throw Error('About dialog missing');
topMenu.querySelector('#open-about')?.addEventListener('click', () => {
  topMenu.open = false;
});
aboutDialog.addEventListener('close', () => topMenu.querySelector<HTMLElement>('summary')?.focus());
const noticesDialog = document.querySelector<HTMLDialogElement>('#notices-dialog');
const noticesText = document.querySelector<HTMLElement>('#notices-text');
const openNotices = document.querySelector<HTMLAnchorElement>('#open-notices');
if (!noticesDialog || !noticesText || !openNotices) throw Error('Notices dialog missing');
noticesDialog.addEventListener('close', () => openNotices.focus());
let noticesRequested = false;
openNotices.addEventListener('click', async (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  noticesDialog.showModal();
  if (noticesRequested) return;
  noticesRequested = true;
  noticesText.textContent = '読み込み中…';
  try {
    const response = await fetch(openNotices.href);
    if (!response.ok || !response.headers.get('Content-Type')?.startsWith('text/plain')) throw Error();
    noticesText.textContent = await response.text();
    noticesText.lang = 'en';
  } catch {
    noticesRequested = false;
    noticesText.textContent = 'ライセンス本文を読み込めませんでした。テキスト版を開いてください。';
  }
});
// Only unsupported browsers need imperative dialog opening and light dismissal.
if (!('commandForElement' in HTMLButtonElement.prototype)) {
  document.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button[command="show-modal"][commandfor]');
    if (!button || button.disabled || event.defaultPrevented) return;
    const dialog = document.getElementById(button.getAttribute('commandfor') ?? '');
    if (dialog instanceof HTMLDialogElement) {
      event.preventDefault();
      dialog.showModal();
    }
  });
}
if (!('closedBy' in HTMLDialogElement.prototype)) {
  for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[closedby="any"]')) {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        dialog.close();
    });
  }
}
topMenu.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    topMenu.open = false;
    topMenu.querySelector<HTMLElement>('summary')?.focus();
  }
});
function renderHelperConfirm(): string {
  if (!draft) return '';
  const problem = draftProblem();
  const summary =
    draft.kind === 'empty'
      ? '空マス1マス'
      : draft.kind === null
        ? `${draft.cells.length}マスの長方形`
        : `${sizes[draft.kind]}備品${draft.cells.length}マス`;
  return `<section class="card helper-confirm-bar"><div data-announcement><span class="recommend-label">確定前の選択</span>\n<strong id="draft-summary">${summary}</strong>\n<p id="draft-error" class="${problem ? 'draft-error' : ''}">${problem}</p></div><div class="draft-actions"><button class="text-button" id="cancel-draft">取り消す</button><button class="primary" id="helper-confirm" ${problem ? 'disabled' : ''}>確定</button></div></section>`;
}
function renderHelperInput(): string {
  const alreadyOpen = selected !== null && helper.opened.includes(selected);
  const chosenItem = selected === null ? undefined : findItem(helper, selected);
  const [width, height] = kind === 'empty' ? [0, 0] : dims(kind);
  const originOptions = Array.from({ length: 45 }, (_, i) => i).filter(
    (i) => kind !== 'empty' && rect(i, width, height).includes(selected ?? -1),
  );
  const message = invalid
    ? 'この観測に合う配置がありません。誤入力を修正するか、ひとつ戻してください。'
    : adviceError && !adviceBusy
      ? adviceError
      : feedback || (adviceBusy ? '次の一手を計算中…' : advice?.cell === null ? 'すべて回収しました。' : '');
  return `<section class="card card-pad" aria-labelledby="input-title"><div class="card-head"><h2 id="input-title">記録</h2><div><button class="text-button" id="undo" ${helperHistory.length ? '' : 'disabled'}>↶ ひとつ戻す</button><button class="text-button" id="reset-helper" ${helper.opened.length || helper.items.length ? '' : 'disabled'}>盤面をリセット</button></div></div>
    <p class="input-help">盤面を1マスタップすると空マス、備品の端から端までなぞると形を選べます。どちらも「確定」後に次の一手を表示します。</p>
    ${selected !== null ? `<p class="input-help">選択中：${label(selected)}${alreadyOpen ? '（記録済み）' : ''}</p>` : ''}
    ${selected !== null && !alreadyOpen ? `<button class="secondary" id="manual-shape" aria-expanded="${manualShape}">${manualShape ? '形の指定を閉じる' : '形と位置を指定する（キーボード・タップ）'}</button>` : ''}
    ${
      manualShape && selected !== null && !alreadyOpen
        ? `<div class="input-divider"></div><div class="choice-grid"><button class="choice" id="shape-empty" data-kind="empty" aria-pressed="${kind === 'empty'}">空マス</button>${limits.map((limit, i) => (limit === 0 ? '' : `<button class="choice" id="shape-${i}" data-kind="${i}" aria-pressed="${kind === i}"><span class="choice-shape" style="--shape-columns:${widths[i]};--shape-rows:${heights[i]}" aria-hidden="true"></span>${sizes[i]}</button>`)).join('')}</div>${
            kind !== 'empty'
              ? `<p class="input-help">備品の左上の位置と向きを指定してください。</p><div class="rect-controls"><div class="field"><label for="anchor-row">左上の行</label><select id="anchor-row">${Array.from(
                  new Set(originOptions.map((i) => Math.floor(i / 9))),
                )
                  .map(
                    (row) =>
                      `<option value="${row}" ${Math.floor(anchor / 9) === row ? 'selected' : ''}>${5 - row}</option>`,
                  )
                  .join(
                    '',
                  )}</select></div><div class="field"><label for="anchor-col">左上の列</label><select id="anchor-col">${originOptions
                  .filter((i) => Math.floor(i / 9) === Math.floor(anchor / 9))
                  .map(
                    (i) =>
                      `<option value="${i % 9}" ${anchor % 9 === i % 9 ? 'selected' : ''}>${'abcdefghi'[i % 9]}</option>`,
                  )
                  .join(
                    '',
                  )}</select></div><button class="rotate" id="rotate" ${widths[kind] === heights[kind] ? 'disabled' : ''}>↻ 回転</button></div>`
              : ''
          }`
        : ''
    }
    ${alreadyOpen ? `<div class="action-row"><button class="secondary" id="correct">${chosenItem ? 'この備品と開封記録を消す' : 'この空マスの記録を消す'}</button></div>` : ''}
    <p class="message ${invalid || (adviceError && !adviceBusy) ? 'error' : ''}" data-announcement>${escapeHtml(message)}</p>
    ${adviceError ? `<button class="secondary" id="retry-advice" aria-disabled="${adviceBusy}">再試行</button>` : ''}
  </section>`;
}
function renderResult(): string {
  if (!game || game.result === 'playing') return '';
  const { result, player, cpu } = game;
  const title = result === 'win' ? 'あなたの勝ち！' : result === 'draw' ? '引き分け！' : 'ペロ帝の勝ち！';
  const score = (name: string, openings: number, finished: boolean) =>
    `${name} ${openings}手${finished ? 'で全回収' : '時点で未回収'}`;
  return `<section class="card result-card"><div class="result-kicker">対戦結果 · ${game.round}手で決着</div><h2 class="result-title" id="duel-result" tabindex="-1" data-announcement>${title}</h2><p class="result-score" data-announcement>${score('あなた', player.openings, player.finished)} ／ ${score('ペロ帝', cpu.openings, cpu.finished)}</p><div class="result-actions"><button class="secondary" id="toggle-cpu">${showCpuBoard ? '開封順を隠す' : 'ペロ帝の開封順を見る'}</button>${result === 'loss' && !player.finished && !continuing ? `<button class="secondary" id="continue">回収を続ける</button>` : ''}<button class="primary" id="next-game" ${gameBusy ? 'disabled' : ''}>次の対戦へ</button></div><p class="message error" data-announcement>${escapeHtml(gameError)}</p>${renderCpuBoard()}</section>`;
}
function knownUnopened(state: PublicState): number[] {
  return state.items
    .flatMap((item) => item.cells)
    .filter((cell) => !state.opened.includes(cell))
    .sort((a, b) => a - b);
}
function renderDuelInput(): string {
  if (!game)
    return `<section class="card card-pad"><p class="input-help" data-announcement>${gameBusy ? '対戦の盤面を用意しています…' : escapeHtml(gameError) || '対戦の盤面を用意できませんでした。'}</p><button class="secondary" id="retry-game" ${gameBusy ? 'disabled' : ''}>再試行</button></section>`;
  const player = game.player;
  if (game.result !== 'playing' && !(game.result === 'loss' && continuing && !player.finished)) return '';
  const known = knownUnopened(player);
  const allKnown = player.items.length === preset.itemCount;
  const freeDisabled = gameBusy || allKnown || selected === null || player.opened.includes(selected);
  const recoveryDisabled = gameBusy || known.length === 0;
  const hint = allKnown
    ? 'すべての備品が判明しました。残りは回収ボタンで1マスずつ開けます。'
    : selected === null
      ? '盤面で開けるマスを選ぶか、位置が判明した備品を回収してください。'
      : `${label(selected)} を選択中。${game.result === 'loss' ? 'あなたの回収だけを続けられます。' : '開封すると、ペロ帝も1マス開けます。'}`;
  return `<section class="card card-pad"><div class="card-head"><h2>あなたの一手</h2></div><p class="input-help">${hint}</p><div class="action-row duel-actions"><button class="${allKnown ? 'secondary' : 'primary'}" id="duel-open" ${freeDisabled ? 'disabled' : ''}>${gameBusy ? 'ペロ帝の番…' : '選んだマスを開ける'}</button><button class="${allKnown ? 'primary' : 'secondary'}" id="duel-recover" ${recoveryDisabled ? 'disabled' : ''}>判明済みのマスを開ける（残り${known.length}）</button></div><p class="message error" data-announcement>${escapeHtml(gameError)}</p></section>`;
}
function renderMascot(mood: 'normal' | 'excited' | 'sad' = 'normal', helper = false): string {
  return `<span class="mascot-portrait${helper ? ' recommend-icon' : ''}" aria-hidden="true"><span class="mascot ${mood}"><span class="mascot-head"><svg class="mascot-outline" viewBox="0 0 100 108" preserveAspectRatio="none" aria-hidden="true"><path d="M9 61C0 37 15 6 43 6 69 6 88 25 88 48L95 44 93 66C92 88 74 103 49 103 24 103 9 85 9 61Z"/></svg><svg class="crest" viewBox="0 0 40 28" aria-hidden="true"><path class="crest-top" d="M3 25C10 13 18 3 29 5c4 1 7 3 9 5-1 6-3 10-6 12C22 15 12 18 3 25Z"/><path class="crest-under" d="M3 25c9-7 19-10 29-3l-3 4C19 20 12 20 3 25Z"/></svg><span class="mascot-face"><span class="eyes"><i></i><i></i></span><span class="beak"></span><span class="tongue"></span><span class="cheek left"></span><span class="cheek right"></span></span></span></span></span>`;
}
function wirePetting(): void {
  let pointerId: number | null = null;
  let petGame: Game | null = null;
  let strokes: PetStrokeCounter | null = null;
  let keyboardX = 0;
  let facePosition: { x: number; y: number } | null = null;
  const petButton = () => document.querySelector<HTMLButtonElement>('#pet-perotei');
  const targetButton = (event: Event) => (event.target as Element).closest<HTMLButtonElement>('#pet-perotei');
  const neutral = () => {
    facePosition = null;
    const button = petButton();
    button?.classList.remove('petting');
    for (const name of ['--pet-face-x', '--pet-face-y', '--pet-face-angle']) button?.style.removeProperty(name);
  };
  const reset = () => {
    const captured = pointerId;
    pointerId = null;
    petGame = null;
    strokes = null;
    neutral();
    if (captured !== null && app.hasPointerCapture(captured)) app.releasePointerCapture(captured);
  };
  cancelPetting = reset;
  const follow = (button: HTMLButtonElement, x: number, y: number) => {
    facePosition = { x, y };
    const clamp = (value: number) => Math.max(-1, Math.min(1, value));
    button.classList.add('petting');
    button.style.setProperty('--pet-face-x', `${clamp(x) * 3.5}px`);
    button.style.setProperty('--pet-face-y', `${clamp(y) * 2}px`);
    button.style.setProperty('--pet-face-angle', `${clamp(x) * 4}deg`);
  };
  refreshPetting = () => {
    if (mode !== 'duel' || game !== petGame) {
      reset();
      return;
    }
    const button = petButton();
    if (button && facePosition) follow(button, facePosition.x, facePosition.y);
  };
  const move = (x: number) => {
    if (mode !== 'duel' || !game || game !== petGame) {
      reset();
      return;
    }
    if (strokes?.move(x)) void game.petPerotei();
  };
  // Capture on the stable app so CPU renders cannot interrupt a stroke.
  app.addEventListener('pointerdown', (event) => {
    const button = targetButton(event);
    if (!button || button.disabled || !event.isPrimary || event.button !== 0 || mode !== 'duel' || !game) return;
    reset();
    pointerId = event.pointerId;
    petGame = game;
    strokes = new PetStrokeCounter(event.clientX);
    app.setPointerCapture(event.pointerId);
    button.classList.add('petting');
  });
  app.addEventListener('pointermove', (event) => {
    if (pointerId !== event.pointerId) return;
    const button = petButton();
    if (!button || mode !== 'duel' || game !== petGame) {
      reset();
      return;
    }
    const portrait = (button.querySelector('.mascot-portrait') ?? button).getBoundingClientRect();
    follow(
      button,
      (event.clientX - portrait.left - portrait.width / 2) / (portrait.width / 2),
      (event.clientY - portrait.top - portrait.height / 2) / (portrait.height / 2),
    );
    move(event.clientX);
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    app.addEventListener(name, (event) => {
      if (pointerId === event.pointerId) reset();
    });
  }
  const keyboardStroke = (button: HTMLButtonElement, direction?: 'left' | 'right') => {
    if (pointerId !== null || button.disabled || mode !== 'duel' || !game) return;
    const target = direction === 'left' ? 0 : direction === 'right' ? 48 : keyboardX === 0 ? 48 : 0;
    if (!strokes || petGame !== game) {
      petGame = game;
      strokes = new PetStrokeCounter(target === 0 ? 48 : 0);
    }
    keyboardX = target;
    follow(button, target === 0 ? -1 : 1, 0);
    move(target);
  };
  app.addEventListener('keydown', (event) => {
    const button = targetButton(event);
    if (!button || !['ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    if (event.repeat) return;
    keyboardStroke(button, event.key === 'ArrowLeft' ? 'left' : event.key === 'ArrowRight' ? 'right' : undefined);
  });
  app.addEventListener('keyup', (event) => {
    if (targetButton(event) && ['ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(event.key)) neutral();
  });
  app.addEventListener('click', (event) => {
    const button = targetButton(event);
    if (button && event.detail === 0) keyboardStroke(button);
  });
  app.addEventListener('focusout', (event) => {
    if (targetButton(event) && pointerId === null) reset();
  });
  window.addEventListener('blur', reset);
}
function render(duelFallbacks: string[] = [], focusFrom?: string): void {
  if (gestureActive) {
    pendingRender = true;
    return;
  }
  const active = document.activeElement as HTMLElement | null;
  const hadAppFocus = active !== null && app.contains(active);
  const previousCell = app.querySelector<HTMLElement>('#player-board [aria-pressed="true"]')?.dataset.cell;
  const focusCell = active?.closest('#player-board') ? active.dataset.cell : undefined;
  const focusId = active?.id;
  if (mode === 'helper' && manualShape && selected !== null && kind !== 'empty') {
    const hit = selected;
    const [width, height] = dims(kind);
    if (!rect(anchor, width, height).includes(hit))
      anchor = Array.from({ length: 45 }, (_, i) => i).find((i) => rect(i, width, height).includes(hit)) ?? 0;
  }
  const state = mode === 'helper' ? helper : game ? game.player : emptyState();
  const nextCell = !draft && !adviceBusy && !invalid && !adviceError ? (advice?.cell ?? null) : null;
  const adviceStatus = !adviceBusy && invalid ? '盤面にエラーがあるペロ' : advice?.cell === null ? '完了ペロ' : '';
  const duelLine = cpuPhrase || (game?.round ? '……' : '対戦よろしくお願いしますペロ');
  helperButton.setAttribute('aria-pressed', String(mode === 'helper'));
  duelButton.setAttribute('aria-pressed', String(mode === 'duel'));
  app.innerHTML = `<section class="preset-picker" aria-label="備品の組み合わせ"><button type="button" id="preset-select" commandfor="preset-dialog" command="show-modal" data-current-preset="${preset.id}" aria-haspopup="dialog" aria-controls="preset-dialog" aria-label="備品の組み合わせを変更：${presetDescription(preset)}">${renderPresetShapes(preset)}<span class="preset-change">変更 <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2 4 4 4 4-4"/></svg></span></button>${mode === 'helper' ? `<span class="preset-strategy"><small>採用戦略</small>${STRATEGY_NAMES[preset.strategy]}</span>` : ''}</section><div class="layout"><div class="main-stack">
      <section class="card card-pad"><dl class="stat-line"><div class="stat"><dt>${mode === 'helper' ? '記録したマス' : '開封したマス'}</dt><dd><strong>${state.opened.length}<em>/ 45</em></strong></dd></div><div class="stat"><dt>見つけた備品</dt><dd><strong>${state.items.length}<em>/ ${preset.itemCount}</em></strong></dd></div>${mode === 'duel' ? `<div class="stat"><dt>現在の手数</dt><dd><strong>${game ? state.opened.length : '–'}</strong></dd></div>` : ''}</dl>${renderBoard(state, 'player-board', mode === 'helper' ? nextCell : null)}<div class="legend">${mode === 'helper' ? '<span><i class="swatch recommend"></i>おすすめ</span>' : '<span><i class="swatch known"></i>位置が判明・未開封</span>'}<span><i class="swatch open"></i>${mode === 'helper' ? '記録済み備品' : '開封済み備品'}</span><span><i class="swatch empty"></i>空マス</span></div></section>
      ${mode === 'helper' ? `${renderHelperConfirm()}<section class="card recommend-card" aria-label="次の一手" aria-busy="${adviceBusy}">${renderMascot('normal', true)}<p class="recommend-bubble" ${nextCell !== null || adviceStatus ? 'data-announcement' : ''}><span class="recommend-speaker">ペロ帝</span>\n<strong class="recommend-text">${nextCell === null ? adviceStatus || '—' : label(nextCell)}</strong>${nextCell === null ? '' : ' を開けるペロ'}</p></section>` : `${renderResult()}${renderDuelInput()}`}
    </div><aside class="side-stack">${mode === 'helper' ? renderHelperInput() : `<section class="card rival-card"><div class="rival-banner"><button type="button" id="pet-perotei" class="pet-perotei" aria-label="ペロ帝" ${game ? '' : 'disabled'}>${renderMascot(game?.result === 'loss' ? 'excited' : game?.result === 'win' ? 'sad' : cpuMood)}</button><div><h2 class="rival-name">ペロ帝</h2><p class="rival-line" data-announcement>「${duelLine}」</p></div></div></section>`}
      <section class="card card-pad" aria-label="発見した備品">${mode === 'helper' ? '<div class="card-head"><h2>発見した備品</h2></div>' : ''}${renderInventory(state)}</section>
    </aside></div>`;
  wire();
  refreshPetting();
  // Keep the live region mounted while the visible app is redrawn.
  const announcement = Array.from(app.querySelectorAll<HTMLElement>('[data-announcement]'), (element) =>
    element.textContent.trim(),
  )
    .filter(Boolean)
    .join('\n');
  if (appStatus.textContent !== announcement) appStatus.textContent = announcement;
  if (focusCell !== undefined)
    document.querySelector<HTMLElement>(`#player-board [data-cell="${focusCell}"]`)?.focus({ preventScroll: true });
  else if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
  if (hadAppFocus && document.activeElement === document.body) {
    if (mode === 'helper') {
      app
        .querySelector<HTMLElement>(`#player-board [data-cell="${previousCell ?? 0}"]`)
        ?.focus({ preventScroll: true });
    } else if (!focusFrom || focusFrom === focusId) {
      for (const selector of duelFallbacks) {
        const target = app.querySelector<HTMLElement>(selector);
        if (!target) continue;
        target.focus();
        break;
      }
    }
  }
  if (showBoardWithDraft) {
    showBoardWithDraft = false;
    if (mode === 'helper' && draft && window.matchMedia('(max-width: 760px)').matches) {
      const card = document.querySelector('#player-board')?.closest('.card');
      const bar = document.querySelector('.helper-confirm-bar');
      if (
        card &&
        bar &&
        (card.getBoundingClientRect().top < 0 || card.getBoundingClientRect().bottom > bar.getBoundingClientRect().top)
      )
        card.scrollIntoView({ block: 'start', behavior: 'auto' });
    }
  }
}

const unopenedDuelCell = '#player-board [data-cell]:enabled:not(.empty, .item-open)';

async function beginDuel() {
  if (gameBusy) return;
  cancelPetting();
  const request = ++duelRequest;
  const currentPreset = preset;
  gameBusy = true;
  gameError = '';
  render(['#duel-progress']);
  try {
    const board = await sample(currentPreset.id);
    if (request !== duelRequest) return;
    game = new Game(board, currentPreset);
    boardCursor.duel = 0;
    selected = null;
    showCpuBoard = false;
    continuing = false;
    cpuPhrase = '';
    cpuMood = 'normal';
  } catch (error) {
    if (request === duelRequest) gameError = solverErrorDetail(error) || '対戦を始められませんでした。';
  } finally {
    if (request === duelRequest) {
      gameBusy = false;
      render(['#retry-game:enabled', '#next-game:enabled', unopenedDuelCell], 'duel-progress');
    }
  }
}
async function openDuelCell(recovery = false) {
  if (!game || gameBusy || (game.result !== 'playing' && !(game.result === 'loss' && continuing))) return;
  const currentGame = game;
  const request = duelRequest;
  const presetId = preset.id;
  const player = currentGame.player;
  const cell = recovery ? knownUnopened(player)[0] : selected;
  if (
    cell === null ||
    cell === undefined ||
    player.opened.includes(cell) ||
    (!recovery && player.items.length === preset.itemCount)
  )
    return;
  gameBusy = true;
  gameError = '';
  const oldCpu = currentGame.cpu;
  render(['#duel-progress']);
  try {
    if (currentGame.result === 'loss') await currentGame.continueAfterLoss(cell);
    else
      await currentGame.open(cell, async (state) => {
        const move = await recommend(state, presetId);
        if (request !== duelRequest) throw new Error('対戦の計算を取り消しました。');
        if (!move.valid || move.cell === null)
          throw new SolverError('No valid move', 'ペロ帝の次の一手を選べませんでした。');
        return move.cell;
      });
    if (request !== duelRequest) return;
    const reaction = peroteiReaction({ player, cpu: oldCpu }, currentGame, preset);
    cpuPhrase = reaction?.phrase ?? '';
    if (reaction) cpuMood = reaction.mood;
    selected = null;
  } catch (error) {
    if (request === duelRequest) gameError = solverErrorDetail(error) || '一手を進められませんでした。';
  } finally {
    if (request === duelRequest) {
      gameBusy = false;
      const actions = recovery
        ? ['#duel-recover:enabled', unopenedDuelCell]
        : ['#duel-open:enabled', unopenedDuelCell, '#duel-recover:enabled'];
      render([...actions, '#duel-result'], 'duel-progress');
    }
  }
}
function tracedCells(start: number, end: number): number[] {
  const top = Math.min(Math.floor(start / 9), Math.floor(end / 9));
  const bottom = Math.max(Math.floor(start / 9), Math.floor(end / 9));
  const left = Math.min(start % 9, end % 9);
  const right = Math.max(start % 9, end % 9);
  return rect(top * 9 + left, right - left + 1, bottom - top + 1);
}
function wireBoard() {
  const board = document.querySelector<HTMLElement>('#player-board');
  if (!board) throw Error('Board element missing');
  if (duelBoardLocked()) return;
  const cells = board.querySelectorAll<HTMLButtonElement>('button[data-cell]');
  board.addEventListener('focusin', (event) => {
    const cell = event.target;
    if (!(cell instanceof HTMLButtonElement)) return;
    cells[boardCursor[mode]].tabIndex = -1;
    boardCursor[mode] = Number(cell.dataset.cell);
    cell.tabIndex = 0;
  });
  board.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const cell = boardCursor[mode];
    const column = cell % 9;
    let next = cell;
    switch (event.key) {
      case 'ArrowLeft':
        if (column > 0) next--;
        break;
      case 'ArrowRight':
        if (column < 8) next++;
        break;
      case 'ArrowUp':
        if (cell >= 9) next -= 9;
        break;
      case 'ArrowDown':
        if (cell < 36) next += 9;
        break;
      default:
        return;
    }
    event.preventDefault();
    cells[next].focus();
  });
  board.addEventListener('click', (event) => {
    if (mode === 'helper' && event.detail !== 0) return;
    const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-cell]');
    if (cell) selectedAnchor(Number(cell.dataset.cell));
  });
  if (mode !== 'helper') return;
  let pointerId: number | null = null;
  let start: number | null = null;
  let end: number | null = null;
  const hit = (x: number, y: number): number | null => {
    const element = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-cell]');
    return element && board.contains(element) ? Number(element.dataset.cell) : null;
  };
  board.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || pointerId !== null) return;
    const cell = hit(event.clientX, event.clientY);
    if (cell === null) return;
    pointerId = event.pointerId;
    start = end = cell;
    gestureActive = true;
    board.setPointerCapture(event.pointerId);
  });
  board.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pointerId || start === null) return;
    const cell = hit(event.clientX, event.clientY);
    if (cell === null || cell === end) return;
    end = cell;
    const cells = tracedCells(start, end);
    const valid = shapeKind(start, end) !== null;
    board.querySelectorAll<HTMLElement>('[data-cell]').forEach((el) => {
      el.classList.remove('trace', 'trace-invalid');
      if (cells.includes(Number(el.dataset.cell))) el.classList.add(valid ? 'trace' : 'trace-invalid');
    });
  });
  board.addEventListener('pointerup', (event) => {
    if (event.pointerId !== pointerId || start === null) return;
    pointerId = null;
    const first = start;
    const last = hit(event.clientX, event.clientY) ?? end ?? first;
    start = end = null;
    if (first !== last) {
      boardCursor.helper = first;
      selected = first;
      kind = 'empty';
      manualShape = false;
      draft = { cells: tracedCells(first, last), kind: shapeKind(first, last) };
      showBoardWithDraft = true;
      render();
    } else selectedAnchor(first);
    gestureActive = false;
    if (pendingRender) {
      pendingRender = false;
      render();
    }
  });
  const cancelGesture = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    pointerId = null;
    start = end = null;
    gestureActive = pendingRender = false;
    render();
  };
  board.addEventListener('pointercancel', cancelGesture);
  board.addEventListener('lostpointercapture', cancelGesture);
}
function selectPreset(id: string): void {
  cancelPetting();
  preset = getPreset(id);
  sizes = preset.kinds.map(({ width, height }) => `${height}×${width}`);
  limits = preset.kinds.map(({ count }) => count);
  widths = preset.kinds.map(({ width }) => width);
  heights = preset.kinds.map(({ height }) => height);
  adviceRequest++;
  duelRequest++;
  resetSolver();
  helper = emptyState();
  helperHistory.length = 0;
  selected = draft = null;
  boardCursor.helper = 0;
  manualShape = rotated = false;
  anchor = 0;
  kind = 'empty';
  advice = null;
  adviceBusy = invalid = gameBusy = false;
  adviceError = feedback = gameError = '';
  game = null;
  showCpuBoard = continuing = false;
  cpuPhrase = '';
  cpuMood = 'normal';
  gestureActive = pendingRender = showBoardWithDraft = false;
  if (mode === 'helper') void updateAdvice();
  else void beginDuel();
  document.querySelector<HTMLElement>('#preset-select')?.focus();
}
function wire(): void {
  document.querySelector('#preset-select')?.addEventListener('click', preparePresetPicker);
  wireBoard();
  if (mode === 'helper') {
    document.querySelector('#helper-confirm')?.addEventListener('click', confirmDraft);
    document.querySelector('#cancel-draft')?.addEventListener('click', () => {
      draft = null;
      selected = null;
      manualShape = false;
      kind = 'empty';
      render();
    });
    document.querySelector('#manual-shape')?.addEventListener('click', () => {
      manualShape = !manualShape;
      kind = 'empty';
      draftFromForm();
    });
    document.querySelectorAll<HTMLButtonElement>('[data-kind]').forEach((button) => {
      button.addEventListener('click', () => {
        kind = button.dataset.kind === 'empty' ? 'empty' : (Number(button.dataset.kind) as Kind);
        draftFromForm();
      });
    });
    document.querySelector('#undo')?.addEventListener('click', undo);
    document.querySelector('#reset-helper')?.addEventListener('click', resetHelper);
    document.querySelector('#retry-advice')?.addEventListener('click', () => void updateAdvice(true));
    document.querySelector('#correct')?.addEventListener('click', correctSelected);
    document.querySelector('#rotate')?.addEventListener('click', () => {
      rotated = !rotated;
      draftFromForm();
    });
    document.querySelector<HTMLSelectElement>('#anchor-row')?.addEventListener('change', (event) => {
      const row = Number((event.target as HTMLSelectElement).value);
      const [width, height] = dims(kind as Kind);
      const columns = Array.from({ length: 9 }, (_, col) => col).filter((col) =>
        rect(row * 9 + col, width, height).includes(selected ?? -1),
      );
      anchor = row * 9 + (columns.includes(anchor % 9) ? anchor % 9 : columns[0]);
      draftFromForm();
    });
    document.querySelector<HTMLSelectElement>('#anchor-col')?.addEventListener('change', (event) => {
      anchor = Math.floor(anchor / 9) * 9 + Number((event.target as HTMLSelectElement).value);
      draftFromForm();
    });
  } else {
    document.querySelector('#duel-open')?.addEventListener('click', () => void openDuelCell());
    document.querySelector('#duel-recover')?.addEventListener('click', () => void openDuelCell(true));
    document.querySelector('#toggle-cpu')?.addEventListener('click', () => {
      showCpuBoard = !showCpuBoard;
      render();
    });
    document.querySelector('#next-game')?.addEventListener('click', () => void beginDuel());
    document.querySelector('#retry-game')?.addEventListener('click', () => void beginDuel());
    document.querySelector('#continue')?.addEventListener('click', () => {
      const hadFocus = document.activeElement?.id === 'continue';
      continuing = true;
      render([unopenedDuelCell, '#duel-recover:enabled'], 'continue');
      if (!hadFocus) document.querySelector('#duel-open')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }
}

helperButton.addEventListener('click', () => {
  if (mode === 'helper') return;
  cancelPetting();
  if (gameBusy) {
    duelRequest++;
    resetSolver();
    gameBusy = false;
    gameError = '';
  }
  mode = 'helper';
  achievementBadge.hidden = true;
  selected = null;
  draft = null;
  manualShape = false;
  if (advice === null) void updateAdvice();
  else render();
});
duelButton.addEventListener('click', () => {
  if (mode === 'duel') return;
  cancelPetting();
  adviceRequest++;
  if (adviceBusy) resetSolver();
  adviceBusy = false;
  mode = 'duel';
  void refreshAchievements();
  selected = null;
  draft = null;
  manualShape = false;
  if (!game) void beginDuel();
  else render();
});

wirePetting();
void updateAdvice();
