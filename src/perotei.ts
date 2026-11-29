import type { Result } from './game';
import type { PublicState } from './model';
import type { Preset } from './presets';

type DuelState = { player: PublicState; cpu: PublicState; result: Result };

export function peroteiReaction(
  before: Omit<DuelState, 'result'>,
  { player, cpu, result }: DuelState,
  preset: Preset,
): { phrase: string; mood: 'normal' | 'excited' | 'sad' } | null {
  if (result === 'win') return { phrase: '負けたペロ', mood: 'sad' };
  if (result === 'loss') return { phrase: '勝ったペロ', mood: 'excited' };
  if (result === 'draw') return { phrase: '引分けペロ', mood: 'normal' };

  const cpuFound = cpu.items.length > before.cpu.items.length;
  const playerFound = player.items.length > before.player.items.length;
  if (cpuFound && cpu.items.length === preset.itemCount) {
    // 未発見の備品も含め、未回収マス数を残り必要手数の下限として比べる。
    const remaining = (state: PublicState) =>
      preset.area - state.items.flatMap((item) => item.cells).filter((cell) => state.opened.includes(cell)).length;
    const difference = remaining(cpu) - remaining(player);
    if (difference < 0) return { phrase: '勝ちそうペロ！', mood: 'excited' };
    if (difference === 0) return { phrase: '終局が見えたペロ', mood: 'normal' };
  }
  if (playerFound && player.items.length === preset.itemCount && cpu.items.length < preset.itemCount) {
    const unrecovered = player.items.filter((item) => item.cells.some((cell) => !player.opened.includes(cell))).length;
    return { phrase: unrecovered > 1 ? '苦しいペロ' : 'もうダメペロ……', mood: 'sad' };
  }
  if (cpuFound && cpu.items.length === preset.itemCount - 1 && player.items.length < preset.itemCount - 1)
    return { phrase: '調子いいペロ', mood: 'excited' };
  if (playerFound && player.items.length === preset.itemCount - 1 && cpu.items.length < preset.itemCount - 1)
    return { phrase: 'まだまだこれからペロ', mood: 'normal' };
  return null;
}
