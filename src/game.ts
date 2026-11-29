import type { Board, Item, PublicState } from './model';
import type { Preset } from './presets';
import { achievementStore, type AchievementStore } from './achievement-storage';
import type { AchievementId } from './achievements';
export { ACHIEVEMENTS } from './achievements';

export type Result = 'playing' | 'win' | 'loss' | 'draw';
export type SideState = PublicState & { openings: number; finished: boolean };
export type CpuDecision = (state: PublicState) => number | Promise<number>;

const copyItem = (item: Item): Item => ({ kind: item.kind, cells: [...item.cells] });
const copyPublic = (state: PublicState): PublicState => ({
  opened: [...state.opened],
  items: state.items.map(copyItem),
});
const copySide = (side: SideState): SideState => ({
  ...copyPublic(side),
  openings: side.openings,
  finished: side.finished,
});

function validateBoard(board: Board, preset: Preset): Board {
  if (!Array.isArray(board) || board.length !== preset.itemCount) throw new Error('Invalid preset item count');
  const counts = [0, 0, 0];
  const occupied = new Set<number>();
  for (const item of board) {
    if (!item || !Number.isInteger(item.kind) || item.kind < 0 || item.kind > 2 || !Array.isArray(item.cells))
      throw new Error('Invalid item');
    counts[item.kind]++;
    const cells = new Set(item.cells);
    const rows = new Set(item.cells.map((cell) => Math.floor(cell / 9)));
    const columns = new Set(item.cells.map((cell) => cell % 9));
    const shape = preset.kinds[item.kind];
    const dimensions = [shape.height, shape.width];
    if (
      cells.size !== item.cells.length ||
      cells.size !== dimensions[0] * dimensions[1] ||
      !item.cells.every((cell) => Number.isInteger(cell) && cell >= 0 && cell < 45 && !occupied.has(cell)) ||
      !(
        (rows.size === dimensions[0] && columns.size === dimensions[1]) ||
        (rows.size === dimensions[1] && columns.size === dimensions[0])
      ) ||
      cells.size !== rows.size * columns.size ||
      Math.max(...rows) - Math.min(...rows) + 1 !== rows.size ||
      Math.max(...columns) - Math.min(...columns) + 1 !== columns.size
    )
      throw new Error('Invalid item placement');
    for (const cell of cells) occupied.add(cell);
  }
  if (counts.some((count, kind) => count !== preset.kinds[kind].count)) throw new Error('Invalid preset item counts');
  return board.map(copyItem);
}

function open(side: SideState, board: Board, cell: number, area: number): SideState {
  if (!Number.isInteger(cell) || cell < 0 || cell >= 45 || side.opened.includes(cell) || side.finished)
    throw new Error('Cell is not available');
  const item = board.find((candidate) => candidate.cells.includes(cell));
  const items =
    item &&
    !side.items.some(
      (found) =>
        found.kind === item.kind &&
        found.cells.length === item.cells.length &&
        found.cells.every((value) => item.cells.includes(value)),
    )
      ? [...side.items, copyItem(item)]
      : side.items;
  const opened = [...side.opened, cell];
  return {
    opened,
    items,
    openings: opened.length,
    finished:
      items.reduce((total, found) => total + found.cells.filter((value) => opened.includes(value)).length, 0) === area,
  };
}

function recoveryCell(side: SideState): number | undefined {
  return side.items
    .flatMap((item) => item.cells)
    .filter((cell) => !side.opened.includes(cell))
    .sort((a, b) => a - b)[0];
}

export class Game {
  #board: Board;
  #preset: Preset;
  #player: SideState = { opened: [], items: [], openings: 0, finished: false };
  #cpu: SideState = { opened: [], items: [], openings: 0, finished: false };
  #achievements: AchievementStore;
  #result: Result = 'playing';
  #round = 0;
  #busy = false;

  constructor(board: Board, preset: Preset, achievements = achievementStore) {
    this.#preset = preset;
    this.#board = validateBoard(board, preset);
    this.#achievements = achievements;
  }

  get player(): SideState {
    return copySide(this.#player);
  }
  get cpu(): SideState {
    return copySide(this.#cpu);
  }
  get achievements() {
    return this.#achievements.snapshot;
  }
  get result(): Result {
    return this.#result;
  }
  get round(): number {
    return this.#round;
  }

  async petPerotei(): Promise<boolean> {
    return (await this.#achievements.record([2])).length > 0;
  }

  async open(cell: number, decideCpu: CpuDecision): Promise<AchievementId[]> {
    if (this.#result !== 'playing' || this.#busy) throw new Error('Duel is not accepting a move');
    this.#busy = true;
    try {
      const player = open(this.#player, this.#board, cell, this.#preset.area);
      const cpuCell = recoveryCell(this.#cpu) ?? (await decideCpu(copyPublic(this.#cpu)));
      const cpu = open(this.#cpu, this.#board, cpuCell, this.#preset.area);
      this.#player = player;
      this.#cpu = cpu;
      this.#round++;
      if (player.finished || cpu.finished) {
        this.#result = player.finished && cpu.finished ? 'draw' : player.finished ? 'win' : 'loss';
        const medals: AchievementId[] = [1];
        if (this.#result === 'win') medals.push(3);
        if (this.#preset.id === 'PS20' && player.finished && player.openings === 31) medals.push(4);
        if (
          this.#result === 'win' &&
          cpu.items.reduce(
            (total, item) => total + item.cells.filter((value) => cpu.opened.includes(value)).length,
            0,
          ) ===
            this.#preset.area - 1
        )
          medals.push(5);
        return await this.#achievements.record(medals, this.#result);
      }
      return [];
    } finally {
      this.#busy = false;
    }
  }

  async continueAfterLoss(cell: number): Promise<AchievementId[]> {
    if (this.#result !== 'loss' || this.#busy || this.#player.finished)
      throw new Error('Only an unfinished losing board can continue');
    this.#player = open(this.#player, this.#board, cell, this.#preset.area);
    if (this.#preset.id === 'PS20' && this.#player.finished && this.#player.openings === 31)
      return this.#achievements.record([4]);
    return [];
  }

  reveal(): Board {
    if (this.#result === 'playing') throw new Error('Finish the duel before revealing the board');
    return this.#board.map(copyItem);
  }
}
