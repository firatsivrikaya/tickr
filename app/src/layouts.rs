//! How charts share the window.

/// Where a chart is, in parts of the whole.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Cell {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

const fn cell(x: f64, y: f64, w: f64, h: f64) -> Cell {
    Cell { x, y, w, h }
}

pub struct LayoutDef {
    pub name: String,
    pub title: String,
    pub cells: Vec<Cell>,
}

/// A layout, by its place among all of them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Layout(usize);

pub const MOST: usize = 16;

fn grid(count: usize) -> LayoutDef {
    let rows = match count {
        ..=8 => 2,
        9..=12 => 3,
        _ => 4,
    };
    let mut cells = Vec::new();
    for row in 0..rows {
        let own = count / rows + usize::from(row < count % rows);
        let (w, h) = (1.0 / own as f64, 1.0 / rows as f64);
        cells.extend((0..own).map(|i| cell(i as f64 / own as f64, row as f64 / rows as f64, w, h)));
    }
    LayoutDef { name: count.to_string(), title: format!("{count} charts"), cells }
}

static ALL: std::sync::LazyLock<Vec<LayoutDef>> = std::sync::LazyLock::new(|| {
    const THIRD: f64 = 1.0 / 3.0;
    let fixed: [(&str, &str, Vec<Cell>); 9] = [
        ("1", "Single chart", vec![cell(0.0, 0.0, 1.0, 1.0)]),
        ("2v", "Two side by side", vec![cell(0.0, 0.0, 0.5, 1.0), cell(0.5, 0.0, 0.5, 1.0)]),
        ("2h", "Two stacked", vec![cell(0.0, 0.0, 1.0, 0.5), cell(0.0, 0.5, 1.0, 0.5)]),
        ("3", "Three, large left", vec![cell(0.0, 0.0, 0.6, 1.0), cell(0.6, 0.0, 0.4, 0.5), cell(0.6, 0.5, 0.4, 0.5)]),
        (
            "3r",
            "Three, large right",
            vec![cell(0.0, 0.0, 0.4, 0.5), cell(0.4, 0.0, 0.6, 1.0), cell(0.0, 0.5, 0.4, 0.5)],
        ),
        ("3t", "Three, large top", vec![cell(0.0, 0.0, 1.0, 0.6), cell(0.0, 0.6, 0.5, 0.4), cell(0.5, 0.6, 0.5, 0.4)]),
        (
            "3b",
            "Three, large bottom",
            vec![cell(0.0, 0.0, 0.5, 0.4), cell(0.5, 0.0, 0.5, 0.4), cell(0.0, 0.4, 1.0, 0.6)],
        ),
        ("3v", "Three columns", (0..3).map(|k| cell(f64::from(k) * THIRD, 0.0, THIRD, 1.0)).collect()),
        ("3h", "Three rows", (0..3).map(|k| cell(0.0, f64::from(k) * THIRD, 1.0, THIRD)).collect()),
    ];
    let fixed =
        fixed.into_iter().map(|(name, title, cells)| LayoutDef { name: name.into(), title: title.into(), cells });
    fixed.chain((4..=MOST).map(grid)).collect()
});

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Zone {
    Center,
    Left,
    Right,
    Top,
    Bottom,
}

/// What a chart of the new layout is: one there was, or none for the new one.
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    pub layout: Layout,
    pub slots: Vec<Option<usize>>,
}

impl Layout {
    pub const SINGLE: Layout = Layout(0);

    pub fn all() -> impl Iterator<Item = Layout> {
        (0..ALL.len()).map(Layout)
    }

    pub fn named(name: &str) -> Option<Layout> {
        ALL.iter().position(|l| l.name == name).map(Layout)
    }

    pub fn def(self) -> &'static LayoutDef {
        &ALL[self.0]
    }

    pub fn count(self) -> usize {
        self.def().cells.len()
    }
}

/// Which part of a chart a place in it is: near one of its sides, or its middle.
pub fn zone_at(x: f64, y: f64) -> Zone {
    let sides = [(Zone::Left, x), (Zone::Right, 1.0 - x), (Zone::Top, y), (Zone::Bottom, 1.0 - y)];
    let nearest = sides.into_iter().fold(sides[0], |best, own| if own.1 < best.1 { own } else { best });
    if nearest.1 < 0.25 { nearest.0 } else { Zone::Center }
}

/// The half of a chart that is on that side, and the other half.
pub fn halves(c: Cell, zone: Zone) -> (Cell, Cell) {
    let Cell { x, y, w, h } = c;
    let (left, right) = (cell(x, y, w / 2.0, h), cell(x + w / 2.0, y, w / 2.0, h));
    let (top, bottom) = (cell(x, y, w, h / 2.0), cell(x, y + h / 2.0, w, h / 2.0));
    match zone {
        Zone::Left => (left, right),
        Zone::Right => (right, left),
        Zone::Top => (top, bottom),
        Zone::Bottom => (bottom, top),
        Zone::Center => (c, c),
    }
}

fn middle(c: &Cell) -> (f64, f64) {
    (c.x + c.w / 2.0, c.y + c.h / 2.0)
}

/// Every order so many things can be in.
fn orders(count: usize) -> Vec<Vec<usize>> {
    let mut out = vec![Vec::new()];
    for _ in 0..count {
        let longer = |order: Vec<usize>| {
            let left = (0..count).filter(|k| !order.contains(k)).collect::<Vec<usize>>();
            left.into_iter().map(move |k| [&order[..], &[k]].concat())
        };
        out = out.into_iter().flat_map(longer).collect();
    }
    out
}

/// Row by row, each from the left.
fn reading_order(cells: &[Cell]) -> Vec<usize> {
    let mut order: Vec<usize> = (0..cells.len()).collect();
    let key = |k: &usize| middle(&cells[*k]);
    order.sort_by(|a, b| key(a).1.total_cmp(&key(b).1).then(key(a).0.total_cmp(&key(b).0)));
    order
}

/// The layout whose charts are nearest to where they are wanted, and which goes where.
fn nearest(wanted: &[Cell], cost: fn(&Cell, &Cell) -> f64) -> Option<(Layout, Vec<usize>)> {
    let tries = if wanted.len() > 4 { vec![reading_order(wanted)] } else { orders(wanted.len()) };
    let mut best: Option<(Layout, &Vec<usize>, f64)> = None;
    for layout in Layout::all().filter(|l| l.count() == wanted.len()) {
        for order in &tries {
            let cells = layout.def().cells.iter().zip(order);
            let cost: f64 = cells.map(|(own, k)| cost(own, &wanted[*k])).fold(0.0, |a, b| a + b);
            if best.as_ref().is_none_or(|b| cost < b.2 - 1e-9) {
                best = Some((layout, order, cost));
            }
        }
    }
    best.map(|(layout, order, _)| (layout, order.clone()))
}

/// Splits a chart to put another beside it. None where that can't be, and then the new one takes its place.
pub fn plan_drop(layout: Layout, target: usize, zone: Zone) -> Option<Plan> {
    let cells = &layout.def().cells;
    let split = cells.get(target).filter(|_| zone != Zone::Center && cells.len() < MOST)?;
    let (added, kept) = halves(*split, zone);
    let mut wanted = cells.clone();
    wanted[target] = kept;
    wanted.push(added);
    let mismatch = |a: &Cell, b: &Cell| {
        let ((ax, ay), (bx, by)) = (middle(a), middle(b));
        (ax - bx).abs() + (ay - by).abs() + (a.w - b.w).abs() + (a.h - b.h).abs()
    };
    let (layout, order) = nearest(&wanted, mismatch)?;
    Some(Plan { layout, slots: order.into_iter().map(|k| Some(k).filter(|k| *k < cells.len())).collect() })
}

/// The layout for the charts that are left when one is closed.
pub fn plan_close(layout: Layout, closed: usize) -> Option<Plan> {
    let cells = &layout.def().cells;
    if cells.len() < 2 || closed >= cells.len() {
        return None;
    }
    let left: Vec<usize> = (0..cells.len()).filter(|k| *k != closed).collect();
    let wanted: Vec<Cell> = left.iter().map(|k| cells[*k]).collect();
    let apart = |a: &Cell, b: &Cell| {
        let ((ax, ay), (bx, by)) = (middle(a), middle(b));
        (ax - bx).hypot(ay - by)
    };
    let (layout, order) = nearest(&wanted, apart)?;
    Some(Plan { layout, slots: order.into_iter().map(|k| Some(left[k])).collect() })
}
