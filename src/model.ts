// Cell numbers are row * 9 + column. Kind indexes follow the selected preset.
export type Kind = 0 | 1 | 2;
export type Item = { kind: Kind; cells: number[] };
export type Board = Item[];
export type PublicState = { opened: number[]; items: Item[] };
