import type { DrawingView } from './drawings';

// Something drawn on the price pane that isn't a bar, an indicator or a drawing, and whose code loads only when used.
export interface ChartLayer {
  // Widens the price range auto-scaling fits to take in what it draws up to a time.
  extend(low: number, high: number, to: number): [low: number, high: number];
  draw(view: DrawingView): void;
  tags(): { price: number; color: string }[];
}
