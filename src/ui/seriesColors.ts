const COLORS = ['#2962ff', '#ff9800', '#089981', '#f23645', '#9c6ade', '#00bcd4', '#e91e63', '#8bc34a'];

export const seriesColor = (k: number) => (k < COLORS.length ? COLORS[k] : `hsl(${Math.round((k * 137.5) % 360)} 45% 55%)`);
