//! Builds the window out of nodes: rows and columns of text, buttons and fields, made anew after every event, laid out,
//! drawn on a canvas, and asked what is under the pointer.

mod draw;
mod field;
mod icon;
mod layout;
mod node;
mod palette;
mod state;
mod told;

pub use field::{Field, FieldKind};
pub use icon::Icon;
pub use layout::Rect;
pub use node::{
    Across, Along, Cursor, Drag, DragPhase, Node, Place, Side, Span, choice, column, drawing, field, hole, icon, list,
    row, scroll, scroll_across, spans, stack, text,
};
pub use palette::{Palette, mixed};
pub use state::{Button, Edit, Frame, Key, Mods, Ui};
pub use told::Told;
