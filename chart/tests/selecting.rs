//! Several drawings selected with Ctrl, one by one or in a box, and changed together.

use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::MINUTE;
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_chart::canvas::{Canvas, Font, Measure};
use tickr_chart::chart::Chart;
use tickr_chart::drawing::{Drawing, Kind};
use tickr_chart::hand::Held;
use tickr_study::def::Setup;
use tickr_study::instance::BuiltIn;

struct Even;

impl Measure for Even {
    fn width(&self, text: &str, _font: Font) -> f64 {
        text.len() as f64 * 6.0
    }
}

fn chart() -> Chart {
    let bar = |i: i64| {
        let close = 100.0 + (i % 5) as f64;
        let time = 1_767_571_200_000 + i * MINUTE;
        Bar { time, open: 100.0, high: 106.0, low: 99.0, close, volume: 1.0, bought: f64::NAN }
    };
    let mut chart = Chart::new(Arc::new(Even), Arc::new(BuiltIn), Arc::new(|| {}));
    chart.set_interval(Interval::new(1, Unit::Minute));
    chart.resize(1100.0, 800.0, 1.0);
    chart.set_bars((0..200).map(bar).collect(), Setup::new(MINUTE, Zone::Utc));
    for price in [101.0, 103.0, 102.0] {
        chart.add_drawing(Drawing::new(Kind::HLine, vec![(0.0, price)]));
    }
    let locked = chart.drawings()[2].id.clone();
    chart.change_drawings(&[locked], |d| d.locked = true);
    chart.select_drawings(&[]);
    let (mut base, mut top) = (Canvas::new(Arc::new(Even)), Canvas::new(Arc::new(Even)));
    chart.paint(&mut base, &mut top);
    chart
}

fn drag(chart: &mut Chart, from: (f64, f64), to: (f64, f64)) {
    chart.motion(from.0, from.1);
    chart.press(from.0, from.1, Held::Ctrl);
    chart.motion(to.0, to.1);
    chart.release(to.0, to.1);
}

#[test]
fn ctrl_selects_several_drawings_which_change_together() {
    let mut chart = chart();
    let ids: Vec<String> = chart.drawings().iter().map(|d| d.id.clone()).collect();
    let line = |chart: &mut Chart, id: &str| {
        let at = |y: &i32| {
            chart.select_drawings(&[]);
            drag(chart, (300.0, f64::from(*y)), (300.0, f64::from(*y)));
            chart.selected_drawings() == [id.to_string()]
        };
        f64::from((40..700).find(at).expect("the line is on the chart")) + 3.0
    };
    let (a, b) = (line(&mut chart, &ids[0]), line(&mut chart, &ids[1]));
    chart.select_drawings(&[]);
    drag(&mut chart, (300.0, a), (300.0, a));
    drag(&mut chart, (300.0, b), (300.0, b));
    assert_eq!(chart.selected_drawings(), ids[..2]);
    drag(&mut chart, (300.0, a), (300.0, a));
    assert_eq!(chart.selected_drawings(), ids[1..2]);

    chart.select_drawings(&[]);
    drag(&mut chart, (200.0, a.min(b) - 20.0), (260.0, a.max(b) + 20.0));
    assert_eq!(chart.selected_drawings(), ids);

    let two = chart.drawings_of(&ids[..2]);
    chart.copy_drawings(&two);
    assert_eq!((chart.selected_drawings().len(), chart.drawings().len()), (2, 5));
    chart.undo();
    chart.delete_drawings(&ids);
    let left: Vec<&String> = chart.drawings().iter().map(|d| &d.id).collect();
    assert_eq!(left, [&ids[2]]);
}
