export interface AlertCheck {
  id: string;
  kind: 'price' | 'indicator' | 'watchlist' | 'portfolio';
  subject: string;
  // Null until its first check since the server started.
  checked: number | null;
}

export interface WriteFailure {
  file: string;
  at: number;
  error: string;
}

export interface Health {
  now: number;
  started: number;
  alerts: AlertCheck[];
  alpaca: { lastMinute: number; limit: number; refused: number } | null;
  rates: { series: string; at: number }[];
  writes: { failed: number; last: WriteFailure | null };
}
