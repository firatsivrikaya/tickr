//! What Pine's `matrix` functions work out from numbers alone.

const SMALLEST_PIVOT: f64 = 1e-12;

/// Numbers in rows, one row after another.
#[derive(Clone, Debug, PartialEq)]
pub struct Grid {
    pub rows: usize,
    pub columns: usize,
    pub items: Vec<f64>,
}

impl Grid {
    pub fn new(rows: usize, columns: usize, items: Vec<f64>) -> Grid {
        Grid { rows, columns, items }
    }

    pub fn identity(size: usize) -> Grid {
        let one = |k: usize| if k.is_multiple_of(size + 1) { 1.0 } else { 0.0 };
        Grid::new(size, size, (0..size * size).map(one).collect())
    }

    pub fn at(&self, row: usize, column: usize) -> f64 {
        self.items[row * self.columns + column]
    }

    pub fn is_square(&self) -> bool {
        self.rows == self.columns
    }

    fn swap_rows(&mut self, a: usize, b: usize) {
        for k in 0..self.columns {
            self.items.swap(a * self.columns + k, b * self.columns + k);
        }
    }

    /// Takes `times` one row from another, from a column on.
    fn take_row(&mut self, from: usize, row: usize, times: f64, start: usize) {
        for k in start..self.columns {
            self.items[from * self.columns + k] -= times * self.at(row, k);
        }
    }

    /// The row from `start` on with the largest number in a column.
    fn pivot(&self, column: usize, start: usize) -> usize {
        (start + 1..self.rows)
            .fold(start, |best, row| if self.at(row, column).abs() > self.at(best, column).abs() { row } else { best })
    }

    /// None when the sizes don't fit.
    pub fn times(&self, other: &Grid) -> Option<Grid> {
        if self.columns != other.rows {
            return None;
        }
        let mut out = vec![0.0; self.rows * other.columns];
        for row in 0..self.rows {
            for k in 0..self.columns {
                let x = self.at(row, k);
                for column in 0..other.columns {
                    out[row * other.columns + column] += x * other.at(k, column);
                }
            }
        }
        Some(Grid::new(self.rows, other.columns, out))
    }

    pub fn transposed(&self) -> Grid {
        let items = (0..self.columns).flat_map(|c| (0..self.rows).map(move |r| self.at(r, c)));
        Grid::new(self.columns, self.rows, items.collect())
    }

    /// The determinant, 0 unless it is square, and the rank.
    pub fn eliminated(&self) -> (f64, usize) {
        let mut a = self.clone();
        let (mut determinant, mut rank) = (1.0, 0);
        for column in 0..a.columns {
            if rank == a.rows {
                break;
            }
            let pivot = a.pivot(column, rank);
            if a.at(pivot, column).abs() < SMALLEST_PIVOT {
                determinant = 0.0;
                continue;
            }
            if pivot != rank {
                a.swap_rows(pivot, rank);
                determinant = -determinant;
            }
            let p = a.at(rank, column);
            determinant *= p;
            for row in rank + 1..a.rows {
                let times = a.at(row, column) / p;
                a.take_row(row, rank, times, column);
            }
            rank += 1;
        }
        (if rank == a.rows && self.is_square() { determinant } else { 0.0 }, rank)
    }

    /// None when there is none.
    pub fn inverse(&self) -> Option<Grid> {
        let n = self.rows;
        let (mut a, mut out) = (self.clone(), Grid::identity(n));
        for column in 0..n {
            let pivot = a.pivot(column, column);
            let p = a.at(pivot, column);
            if p.abs() < SMALLEST_PIVOT {
                return None;
            }
            for grid in [&mut a, &mut out] {
                grid.swap_rows(pivot, column);
                grid.items[column * n..(column + 1) * n].iter_mut().for_each(|v| *v /= p);
            }
            for row in (0..n).filter(|row| *row != column) {
                let times = a.at(row, column);
                if times != 0.0 {
                    a.take_row(row, column, times, 0);
                    out.take_row(row, column, times, 0);
                }
            }
        }
        Some(out)
    }

    pub fn pseudo_inverse(&self) -> Option<Grid> {
        let turned = self.transposed();
        if self.rows >= self.columns {
            turned.times(self)?.inverse()?.times(&turned)
        } else {
            turned.times(&self.times(&turned)?.inverse()?)
        }
    }

    pub fn kronecker(&self, other: &Grid) -> Grid {
        let (rows, columns) = (self.rows * other.rows, self.columns * other.columns);
        let one = |r: usize, c: usize| {
            self.at(r / other.rows, c / other.columns) * other.at(r % other.rows, c % other.columns)
        };
        let items = (0..rows).flat_map(|r| (0..columns).map(move |c| (r, c))).map(|(r, c)| one(r, c)).collect();
        Grid::new(rows, columns, items)
    }

    /// Whether each number is `sign` times the one across the diagonal.
    pub fn is_symmetric(&self, sign: f64) -> bool {
        let mirrored = |r: usize, c: usize| self.at(r, c) == sign * self.at(c, r);
        self.is_square() && (0..self.rows).all(|r| (0..self.columns).all(|c| mirrored(r, c)))
    }

    /// Eigenvalues, largest first, and the vectors that go with them as columns. For a symmetric matrix, by Jacobi's
    /// turns.
    pub fn eigen(&self) -> (Vec<f64>, Grid) {
        let n = self.rows;
        let (mut a, mut vectors) = (self.items.clone(), Grid::identity(n).items);
        for _ in 0..100 {
            let pairs = || (0..n).flat_map(|p| (p + 1..n).map(move |q| (p, q)));
            if pairs().map(|(p, q)| a[p * n + q] * a[p * n + q]).sum::<f64>() < 1e-22 {
                break;
            }
            for (p, q) in pairs() {
                let across = a[p * n + q];
                if across.abs() < 1e-300 {
                    continue;
                }
                let theta = (a[q * n + q] - a[p * n + p]) / (2.0 * across);
                let sign = if theta < 0.0 { -1.0 } else { 1.0 };
                let t = sign / (theta.abs() + (theta * theta + 1.0).sqrt());
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                let turn = |items: &mut [f64], i: usize, j: usize| {
                    let (x, y) = (items[i], items[j]);
                    (items[i], items[j]) = (c * x - s * y, s * x + c * y);
                };
                for k in 0..n {
                    turn(&mut a, k * n + p, k * n + q);
                }
                for k in 0..n {
                    turn(&mut a, p * n + k, q * n + k);
                }
                for k in 0..n {
                    turn(&mut vectors, k * n + p, k * n + q);
                }
            }
        }
        let mut order: Vec<usize> = (0..n).collect();
        order.sort_by(|x, y| a[y * n + y].total_cmp(&a[x * n + x]));
        let values = order.iter().map(|k| a[k * n + k]).collect();
        let sorted = (0..n * n).map(|k| vectors[k / n * n + order[k % n]]).collect();
        (values, Grid::new(n, n, sorted))
    }
}

pub fn median(numbers: &[f64]) -> f64 {
    let mut sorted = numbers.to_vec();
    sorted.sort_by(f64::total_cmp);
    match sorted.len() {
        0 => f64::NAN,
        n if n % 2 == 1 => sorted[n / 2],
        n => (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0,
    }
}

/// The number there is most of, and the smallest of several.
pub fn mode(numbers: &[f64]) -> f64 {
    let mut sorted = numbers.to_vec();
    sorted.sort_by(f64::total_cmp);
    let (mut best, mut most) = (f64::NAN, 0);
    for run in sorted.chunk_by(|a, b| a == b) {
        if run.len() > most {
            (best, most) = (run[0], run.len());
        }
    }
    best
}
