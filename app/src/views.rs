//! The window as a whole.

use crate::act::act;
use crate::app::App;
use crate::toolbar::{RAIL, TOOLBAR};
use crate::widgets::View;
use tickr_ui::{Along, Cursor, Place, Rect, column, row, text};

impl App {
    /// Gives the charts the room the rest leaves them.
    pub fn lay_out(&mut self) {
        let (w, h) = self.size;
        let width = (w - RAIL - self.sidebar_width()).max(0.0);
        self.charts_area = Rect { x: RAIL, y: TOOLBAR, w: width, h: (h - TOOLBAR).max(0.0) };
        self.lay_out_ladder();
    }

    fn toasts_view(&self) -> Option<View> {
        let p = &self.palette;
        let toast = |t: &crate::app::Toast| {
            let id = t.id;
            let own = row().least_width(240.0).most_width(340.0).pad_xy(14.0, 10.0).round(10.0).back(p.panel);
            let own = own.ring(p.border).floats();
            let press = act(move |app| app.press_toast(id));
            if t.on.is_some() && t.body.is_empty() {
                let undo = row().height(26.0).pad_xy(8.0, 0.0).round(6.0).hover_back(p.hover).color(p.accent);
                let undo = undo.child(text("Undo").bold()).press(press);
                return own.gap(12.0).child(text(t.title.clone()).bold().flows().grow().shrink()).child(undo);
            }
            let words = column().gap(2.0).child(text(t.title.clone()).bold().flows());
            let body = (!t.body.is_empty()).then(|| text(t.body.clone()).flows().size(12.0).color(p.muted));
            own.child(words.maybe(body)).press(press).unfocusable()
        };
        let place = Place::Inset([None, None, Some(16.0), Some(40.0)]);
        let all = column().gap(8.0).children(self.toasts.iter().map(toast)).place(place).lets_through();
        (!self.toasts.is_empty()).then_some(all)
    }
}

/// Everything in the window. `area_of` tells where a node was the last time.
pub fn window(app: &App, area_of: &dyn Fn(&str) -> Option<Rect>) -> View {
    let p = &app.palette;
    let charts = app.pane_areas();
    let shown = charts.iter().filter_map(|(id, area)| Some(app.chart_view(app.pane(*id)?, *area)));
    let below = row().across(tickr_ui::Across::Stretch).grow().shrink();
    let below = below.child(app.rail()).child(column().grow().shrink()).maybe(app.sidebar());
    let mut root = column().color(p.text).children(shown).child(app.toolbar()).child(below);
    for view in app.dialog_views() {
        let shut = row().over().press(act(App::shut_dialog)).unfocusable().cursor(Cursor::Arrow);
        let shut = if app.is_trying_looks() { shut } else { shut.back(p.backdrop) };
        root = root.child(column().over().child(shut).child(view));
    }
    let root = root.maybe(app.toasts_view());
    root.children(app.menu_view(area_of))
}

/// A row with something at each end.
pub fn between(left: View, right: View) -> View {
    row().along(Along::Between).child(left).child(right)
}
