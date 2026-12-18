import type { DrawingView } from './drawings';

export interface ChartLayer {
  extend(low: number, high: number, to: number): [low: number, high: number];
  draw(view: DrawingView): void;
  tags(): { price: number; color: string }[];
}
