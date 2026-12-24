use crate::algebra::{Grid, median, mode};
use crate::builtins::{Builtin, plain};
use crate::heap::{Handle, Matrix, Object};
use crate::library::{NA, items, n, numbers};
use crate::runtime::{Fail, Made, Runtime, fail};
use crate::value::Value;
use tickr_base::number::number_text;

const MISSING: &str = "Matrix is na or not a matrix";

pub fn matrix_of(v: &Value, rt: &Runtime) -> Option<Handle> {
    v.handle().filter(|h| matches!(rt.heap.get(*h), Some(Object::Matrix(_))))
}

fn read<'a>(v: &Value, rt: &'a Runtime) -> Result<&'a Matrix, Fail> {
    match v.handle().and_then(|h| rt.heap.get(h)) {
        Some(Object::Matrix(m)) => Ok(m),
        _ => fail(MISSING),
    }
}

fn change<'a>(v: &Value, rt: &'a mut Runtime) -> Result<&'a mut Matrix, Fail> {
    match matrix_of(v, rt).and_then(|h| rt.heap.get_mut(h)) {
        Some(Object::Matrix(m)) => Ok(m),
        _ => fail(MISSING),
    }
}

fn grid(v: &Value, rt: &Runtime) -> Result<Grid, Fail> {
    let m = read(v, rt)?;
    Ok(Grid::new(m.rows, m.columns, m.items.iter().map(Value::number).collect()))
}

fn square(v: &Value, rt: &Runtime) -> Result<Grid, Fail> {
    let g = grid(v, rt)?;
    if g.is_square() { Ok(g) } else { fail("The matrix must be square") }
}

fn made(g: Option<Grid>, rt: &mut Runtime) -> Made {
    match g {
        Some(g) => rt.matrix(g.rows, g.columns, g.items.into_iter().map(Value::Number).collect()),
        None => NA,
    }
}

fn index(v: &Value, size: usize, what: &str) -> Result<usize, Fail> {
    let i = v.number().trunc();
    if i >= 0.0 && i < size as f64 {
        return Ok(i as usize);
    }
    let given = number_text(v.number());
    fail(format!("The {what} index {given} is out of bounds; the matrix has {size} {what}s"))
}

/// An end of a range of rows or columns, past the last one when it isn't given.
fn bound(v: &Value, size: usize) -> usize {
    if v.is_na() { size } else { v.number().trunc().clamp(0.0, size as f64) as usize }
}

fn start(v: &Value, size: usize) -> usize {
    if v.is_omitted() { 0 } else { bound(v, size) }
}

fn row(m: &Matrix, r: usize) -> &[Value] {
    &m.items[r * m.columns..(r + 1) * m.columns]
}

fn column(m: &Matrix, c: usize) -> Vec<Value> {
    (0..m.rows).map(|r| m.items[r * m.columns + c].clone()).collect()
}

/// The array of each row, for going through a matrix.
pub fn rows(h: Handle, rt: &mut Runtime) -> Vec<Value> {
    let Some(Object::Matrix(m)) = rt.heap.get(h) else {
        return Vec::new();
    };
    let all: Vec<Vec<Value>> = (0..m.rows).map(|r| row(m, r).to_vec()).collect();
    all.into_iter().map(|r| rt.array(r)).collect()
}

/// Adds a row or a column.
fn insert(a: &[Value], rt: &mut Runtime, as_row: bool) -> Made {
    let m = read(&a[0], rt)?;
    let (rows, columns, held) = (m.rows, m.columns, m.items.len());
    let empty = rows == 0 && columns == 0;
    let (length, count) = if as_row { (columns, rows) } else { (rows, columns) };
    let at = if a[1].is_omitted() { count } else { index(&a[1], count + 1, if as_row { "row" } else { "column" })? };
    let line = if a[2].is_na() {
        vec![Value::Na; length]
    } else {
        match items(&a[2], rt) {
            Ok(line) => line.to_vec(),
            Err(_) => return fail("Expected an array"),
        }
    };
    if !empty && line.len() != length {
        let what = if as_row { "columns" } else { "rows" };
        return fail(format!("The array size must match the number of {what} ({length})"));
    }
    rt.room(held, line.len())?;
    let m = change(&a[0], rt)?;
    if empty {
        (m.rows, m.columns) = if as_row { (1, line.len()) } else { (line.len(), 1) };
        m.items = line;
    } else if as_row {
        m.items.splice(at * columns..at * columns, line);
        m.rows += 1;
    } else {
        for (r, v) in line.into_iter().enumerate().rev() {
            m.items.insert(r * columns + at, v);
        }
        m.columns += 1;
    }
    NA
}

/// Takes out a row or a column, the last one unless told which.
fn remove(a: &[Value], rt: &mut Runtime, as_row: bool) -> Made {
    let m = read(&a[0], rt)?;
    let (count, what) = if as_row { (m.rows, "row") } else { (m.columns, "column") };
    let last = Value::Number(count as f64 - 1.0);
    let at = index(if a[1].is_omitted() { &last } else { &a[1] }, count, what)?;
    let taken = if as_row { row(m, at).to_vec() } else { column(m, at) };
    let m = change(&a[0], rt)?;
    let columns = m.columns;
    if as_row {
        m.items.drain(at * columns..(at + 1) * columns);
        m.rows -= 1;
    } else {
        let mut k = 0;
        m.items.retain(|_| {
            k += 1;
            (k - 1) % columns != at
        });
        m.columns -= 1;
    }
    if m.rows == 0 || m.columns == 0 {
        *m = Matrix::default();
    }
    Ok(rt.array(taken))
}

fn swap(a: &[Value], rt: &mut Runtime, as_rows: bool) -> Made {
    let m = read(&a[0], rt)?;
    let (rows, columns) = (m.rows, m.columns);
    let (size, what, along) = if as_rows { (rows, "row", columns) } else { (columns, "column", rows) };
    let (x, y) = (index(&a[1], size, what)?, index(&a[2], size, what)?);
    let m = change(&a[0], rt)?;
    for k in 0..along {
        let at = |line: usize| if as_rows { line * columns + k } else { k * columns + line };
        m.items.swap(at(x), at(y));
    }
    NA
}

/// Combines a matrix with another of its size, or with a number.
fn each(a: &[Value], rt: &mut Runtime, f: fn(f64, f64) -> f64) -> Made {
    let mut g = grid(&a[0], rt)?;
    if matrix_of(&a[1], rt).is_some() {
        let other = grid(&a[1], rt)?;
        if (g.rows, g.columns) != (other.rows, other.columns) {
            return fail("The matrices must have the same number of rows and columns");
        }
        g.items.iter_mut().zip(other.items).for_each(|(x, y)| *x = f(*x, y));
    } else {
        let y = a[1].number();
        g.items.iter_mut().for_each(|x| *x = f(*x, y));
    }
    made(Some(g), rt)
}

fn times(a: &[Value], rt: &mut Runtime) -> Made {
    if matrix_of(&a[1], rt).is_some() {
        let (x, y) = (grid(&a[0], rt)?, grid(&a[1], rt)?);
        return match x.times(&y) {
            None => fail("The first matrix must have as many columns as the second has rows"),
            product => made(product, rt),
        };
    }
    let Ok(vector) = items(&a[1], rt) else {
        return each(a, rt, |x, y| x * y);
    };
    let g = grid(&a[0], rt)?;
    if vector.len() != g.columns {
        return fail("The array size must match the number of columns");
    }
    let one = |r: usize| Value::Number(vector.iter().enumerate().map(|(c, v)| g.at(r, c) * v.number()).sum());
    let all = (0..g.rows).map(one).collect();
    Ok(rt.array(all))
}

fn symmetric(v: &Value, rt: &Runtime) -> Result<Grid, Fail> {
    let g = square(v, rt)?;
    if g.is_symmetric(1.0) {
        return Ok(g);
    }
    fail("Eigenvalues and eigenvectors are only supported for symmetric matrices")
}

fn known(v: &Value, rt: &Runtime) -> Result<Vec<f64>, Fail> {
    Ok(numbers(&read(v, rt)?.items))
}

/// Whether every number that `where_` picks by row and column is zero.
fn is_zero(g: &Grid, where_: impl Fn(usize, usize) -> bool) -> bool {
    (0..g.rows).all(|r| (0..g.columns).all(|c| !where_(r, c) || g.at(r, c) == 0.0))
}

macro_rules! holds {
    ($f:expr) => {
        plain(&["id"], |a, rt| {
            let f: fn(&Grid) -> bool = $f;
            Ok(f(&grid(&a[0], rt)?).into())
        })
    };
}

macro_rules! of_numbers {
    ($f:expr) => {
        plain(&["id"], |a, rt| {
            let f: fn(&[f64]) -> f64 = $f;
            let all = known(&a[0], rt)?;
            n(if all.is_empty() { f64::NAN } else { f(&all) })
        })
    };
}

pub const FUNCTIONS: &[(&str, Builtin)] = &[
    (
        "new",
        plain(&["rows", "columns", "initial_value"], |a, rt| {
            let size = |v: &Value| if v.is_na() { 0 } else { v.number().trunc().clamp(0.0, 1e6) as usize };
            let (rows, columns) = (size(&a[0]), size(&a[1]));
            rt.room(0, rows * columns)?;
            let first = if a[2].is_omitted() { Value::Na } else { a[2].clone() };
            let items = vec![first; rows * columns];
            Ok(rt.heap.add(Object::Matrix(Matrix { rows, columns, items })).into())
        })
        .needs(0),
    ),
    (
        "get",
        plain(&["id", "row", "column"], |a, rt| {
            let m = read(&a[0], rt)?;
            let (r, c) = (index(&a[1], m.rows, "row")?, index(&a[2], m.columns, "column")?);
            Ok(m.items[r * m.columns + c].clone())
        }),
    ),
    (
        "set",
        plain(&["id", "row", "column", "value"], |a, rt| {
            let m = read(&a[0], rt)?;
            let (r, c) = (index(&a[1], m.rows, "row")?, index(&a[2], m.columns, "column")?);
            let m = change(&a[0], rt)?;
            m.items[r * m.columns + c] = a[3].clone();
            NA
        }),
    ),
    ("rows", plain(&["id"], |a, rt| n(read(&a[0], rt)?.rows as f64))),
    ("columns", plain(&["id"], |a, rt| n(read(&a[0], rt)?.columns as f64))),
    ("elements_count", plain(&["id"], |a, rt| n(read(&a[0], rt)?.items.len() as f64))),
    (
        "row",
        plain(&["id", "row"], |a, rt| {
            let m = read(&a[0], rt)?;
            let line = row(m, index(&a[1], m.rows, "row")?).to_vec();
            Ok(rt.array(line))
        }),
    ),
    (
        "col",
        plain(&["id", "column"], |a, rt| {
            let m = read(&a[0], rt)?;
            let line = column(m, index(&a[1], m.columns, "column")?);
            Ok(rt.array(line))
        }),
    ),
    ("add_row", plain(&["id", "row", "array_id"], |a, rt| insert(a, rt, true)).needs(1)),
    ("add_col", plain(&["id", "column", "array_id"], |a, rt| insert(a, rt, false)).needs(1)),
    ("remove_row", plain(&["id", "row"], |a, rt| remove(a, rt, true)).needs(1)),
    ("remove_col", plain(&["id", "column"], |a, rt| remove(a, rt, false)).needs(1)),
    ("swap_rows", plain(&["id", "row1", "row2"], |a, rt| swap(a, rt, true))),
    ("swap_columns", plain(&["id", "column1", "column2"], |a, rt| swap(a, rt, false))),
    (
        "fill",
        plain(&["id", "value", "from_row", "to_row", "from_column", "to_column"], |a, rt| {
            let m = change(&a[0], rt)?;
            for r in start(&a[2], m.rows)..bound(&a[3], m.rows) {
                for c in start(&a[4], m.columns)..bound(&a[5], m.columns) {
                    m.items[r * m.columns + c] = a[1].clone();
                }
            }
            NA
        })
        .needs(2),
    ),
    (
        "copy",
        plain(&["id"], |a, rt| {
            let m = read(&a[0], rt)?.clone();
            rt.matrix(m.rows, m.columns, m.items)
        }),
    ),
    (
        "submatrix",
        plain(&["id", "from_row", "to_row", "from_column", "to_column"], |a, rt| {
            let m = read(&a[0], rt)?;
            let (r0, r1) = (start(&a[1], m.rows), bound(&a[2], m.rows));
            let (c0, c1) = (start(&a[3], m.columns), bound(&a[4], m.columns));
            let part: Vec<Value> = (r0..r1).flat_map(|r| row(m, r)[c0..c1.max(c0)].to_vec()).collect();
            rt.matrix(r1.saturating_sub(r0), c1.saturating_sub(c0), part)
        })
        .needs(1),
    ),
    (
        "reverse",
        plain(&["id"], |a, rt| {
            change(&a[0], rt)?.items.reverse();
            NA
        }),
    ),
    (
        "reshape",
        plain(&["id", "rows", "columns"], |a, rt| {
            let m = read(&a[0], rt)?;
            let (rows, columns) = (a[1].number().trunc(), a[2].number().trunc());
            if rows * columns != m.items.len() as f64 || rows < 0.0 {
                let (r, c) = (number_text(rows), number_text(columns));
                return fail(format!("A {}×{} matrix can't be reshaped to {r}×{c}", m.rows, m.columns));
            }
            let m = change(&a[0], rt)?;
            (m.rows, m.columns) = (rows as usize, columns as usize);
            NA
        }),
    ),
    (
        "concat",
        plain(&["id1", "id2"], |a, rt| {
            let (m, other) = (read(&a[0], rt)?, read(&a[1], rt)?.clone());
            if m.columns != other.columns && !m.items.is_empty() {
                return fail("The matrices must have the same number of columns");
            }
            rt.room(m.items.len(), other.items.len())?;
            let m = change(&a[0], rt)?;
            m.items.extend(other.items);
            (m.rows, m.columns) = (m.rows + other.rows, other.columns);
            Ok(a[0].clone())
        }),
    ),
    ("sum", plain(&["id1", "id2"], |a, rt| each(a, rt, |x, y| x + y))),
    ("diff", plain(&["id1", "id2"], |a, rt| each(a, rt, |x, y| x - y))),
    ("mult", plain(&["id1", "id2"], times)),
    (
        "pow",
        plain(&["id", "power"], |a, rt| {
            let g = square(&a[0], rt)?;
            let mut out = Some(Grid::identity(g.rows));
            for _ in 0..a[1].number().clamp(0.0, 1e6) as usize {
                rt.toil(g.items.len())?;
                out = out.and_then(|o| o.times(&g));
            }
            made(out, rt)
        }),
    ),
    (
        "transpose",
        plain(&["id"], |a, rt| {
            let m = read(&a[0], rt)?;
            let (rows, columns) = (m.columns, m.rows);
            let turned = (0..rows).flat_map(|c| column(m, c)).collect();
            rt.matrix(rows, columns, turned)
        }),
    ),
    ("det", plain(&["id"], |a, rt| n(square(&a[0], rt)?.eliminated().0))),
    (
        "inv",
        plain(&["id"], |a, rt| {
            let g = square(&a[0], rt)?;
            made(g.inverse(), rt)
        }),
    ),
    (
        "pinv",
        plain(&["id"], |a, rt| {
            let g = grid(&a[0], rt)?;
            made(g.pseudo_inverse(), rt)
        }),
    ),
    ("rank", plain(&["id"], |a, rt| n(grid(&a[0], rt)?.eliminated().1 as f64))),
    (
        "trace",
        plain(&["id"], |a, rt| {
            let g = square(&a[0], rt)?;
            n((0..g.rows).map(|k| g.at(k, k)).sum())
        }),
    ),
    (
        "eigenvalues",
        plain(&["id"], |a, rt| {
            let values = symmetric(&a[0], rt)?.eigen().0;
            Ok(rt.array(values.into_iter().map(Value::Number).collect()))
        }),
    ),
    (
        "eigenvectors",
        plain(&["id"], |a, rt| {
            let vectors = symmetric(&a[0], rt)?.eigen().1;
            made(Some(vectors), rt)
        }),
    ),
    (
        "kron",
        plain(&["id1", "id2"], |a, rt| {
            let (x, y) = (grid(&a[0], rt)?, grid(&a[1], rt)?);
            rt.room(0, x.items.len().saturating_mul(y.items.len()))?;
            made(Some(x.kronecker(&y)), rt)
        }),
    ),
    ("avg", of_numbers!(|all| all.iter().sum::<f64>() / all.len() as f64)),
    ("min", of_numbers!(|all| all.iter().copied().fold(f64::INFINITY, f64::min))),
    ("max", of_numbers!(|all| all.iter().copied().fold(f64::NEG_INFINITY, f64::max))),
    ("median", of_numbers!(median)),
    ("mode", of_numbers!(mode)),
    (
        "sort",
        plain(&["id", "column", "order"], |a, rt| {
            let m = read(&a[0], rt)?;
            let c = if a[1].is_omitted() { 0 } else { index(&a[1], m.columns, "column")? };
            let down = a[2].as_text() == Some("order.descending");
            let mut all: Vec<Vec<Value>> = (0..m.rows).map(|r| row(m, r).to_vec()).collect();
            all.sort_by(|x, y| {
                let (x, y) = if down { (y, x) } else { (x, y) };
                x[c].number().partial_cmp(&y[c].number()).unwrap_or(std::cmp::Ordering::Equal)
            });
            change(&a[0], rt)?.items = all.concat();
            NA
        })
        .needs(1),
    ),
    ("is_square", holds!(Grid::is_square)),
    ("is_zero", holds!(|g| is_zero(g, |_, _| true))),
    ("is_binary", holds!(|g| g.items.iter().all(|x| *x == 0.0 || *x == 1.0))),
    ("is_symmetric", holds!(|g| g.is_symmetric(1.0))),
    ("is_antisymmetric", holds!(|g| g.is_symmetric(-1.0))),
    ("is_diagonal", holds!(|g| g.is_square() && is_zero(g, |r, c| r != c))),
    ("is_antidiagonal", holds!(|g| g.is_square() && is_zero(g, |r, c| r + c + 1 != g.columns))),
    ("is_identity", holds!(|g| g.is_square() && *g == Grid::identity(g.rows))),
    ("is_triangular", holds!(|g| g.is_square() && (is_zero(g, |r, c| r > c) || is_zero(g, |r, c| r < c)))),
    (
        "is_stochastic",
        holds!(|g| {
            let fair = |line: &[f64]| line.iter().all(|x| *x >= 0.0) && (line.iter().sum::<f64>() - 1.0).abs() <= 1e-10;
            g.rows > 0 && (g.columns == 0 || g.items.chunks(g.columns).all(fair))
        }),
    ),
];
