//! Pictures: those put on charts, and those taken of them.

use crate::app::App;
use crate::prompt::user_folder;
use image::{ImageFormat, RgbaImage};
use std::io::Cursor;
use std::path::Path;
use std::sync::Arc;
use tickr_chart::chart::Stale;
use tickr_chart::drawing::Drawing;
use tickr_feed::time::now;
use tickr_market::symbol::ticker_of;
use tickr_marks::{Align, Baseline, Font};
use tickr_net::encode::{base64, from_base64};
use tickr_paint::{Bounds, Layer, Picture, Pictures, Shown, Spot, paint};

/// The longest side of a picture kept with a drawing.
const MOST_SIDE: u32 = 640;
const PICTURES: &[&str] = &["png", "jpg", "jpeg", "webp"];

fn picture(image: &RgbaImage) -> Picture {
    let strong = |[r, g, b, a]: [u8; 4]| {
        let part = |v: u8| (u32::from(v) * u32::from(a) + 127) / 255;
        u32::from(a) << 24 | part(r) << 16 | part(g) << 8 | part(b)
    };
    let pixels = image.pixels().map(|p| strong(p.0)).collect();
    Picture { width: image.width() as usize, height: image.height() as usize, pixels }
}

/// Reads a picture from the address it is saved under, which holds all of it.
pub fn read_source(source: &str) -> Option<Arc<Picture>> {
    let data = from_base64(source.strip_prefix("data:image/")?.split_once(";base64,")?.1)?;
    let image = image::load_from_memory(&data).ok()?.into_rgba8();
    Some(Arc::new(picture(&image)))
}

fn png(image: &RgbaImage) -> Option<Vec<u8>> {
    let mut out = Cursor::new(Vec::new());
    image.write_to(&mut out, ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

/// Reads a file into the address a drawing keeps, and how high it is for its width.
fn source_of(path: &Path) -> Result<(String, f64), String> {
    let image = image::open(path).map_err(|e| e.to_string())?;
    let small = if image.width().max(image.height()) > MOST_SIDE {
        image.resize(MOST_SIDE, MOST_SIDE, image::imageops::FilterType::Triangle)
    } else {
        image
    };
    let aspect = f64::from(small.height()) / f64::from(small.width().max(1));
    let mut out = Cursor::new(Vec::new());
    small.write_to(&mut out, ImageFormat::WebP).map_err(|e| e.to_string())?;
    Ok((format!("data:image/webp;base64,{}", base64(&out.into_inner())), aspect))
}

/// A picture of a chart, as pixels of red, green, blue and nothing see-through.
pub struct Taken {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u32>,
}

impl App {
    pub fn choose_picture(&mut self, id: u64, drawing: Drawing) {
        let folder = user_folder("XDG_PICTURES_DIR", "Pictures");
        self.ask_file("Choose a picture", PICTURES, folder, move |app, path| {
            let (path, drawing) = (path.to_path_buf(), drawing.clone());
            app.mail.ask(
                move || source_of(&path),
                move |app, found| match found {
                    Ok((source, aspect)) => {
                        if let Some(pane) = app.pane_mut(id) {
                            pane.chart.put_picture(drawing, &source, aspect);
                        }
                    }
                    Err(e) => app.toast("Couldn’t read the picture", &e),
                },
            );
        });
    }

    /// Paints the active chart as it is, without what follows the pointer and with a line that says what it is.
    pub fn take_picture(&mut self) -> Taken {
        const FOOT: f64 = 24.0;
        const SCALE: f64 = 2.0;
        let fonts = self.fonts.clone();
        let palette = self.palette;
        let pane = self.active_mut();
        let caption = {
            let stamp = tickr_base::zone::format_time(now(), "MMM d, yyyy HH:mm", &tickr_base::zone::Zone::local());
            format!("tickr · {} · {} · {stamp}", ticker_of(&pane.settings.symbol), pane.settings.interval.label())
        };
        pane.chart.leave();
        let (w, h, ratio) = pane.chart.size();
        pane.chart.resize(w, h, SCALE);
        let (mut base, mut top) = (tickr_marks::Canvas::new(fonts.clone()), tickr_marks::Canvas::new(fonts.clone()));
        pane.chart.paint(&mut base, &mut top);
        let legend = crate::chart_view::legend_marks(pane, &fonts, &palette);
        pane.chart.resize(w, h, ratio);
        debug_assert!(pane.chart.stale() != Stale::Nothing || ratio == SCALE);
        let mut foot = tickr_marks::Canvas::new(fonts.clone());
        foot.fill_with(palette.back);
        foot.rect(0.0, h, w, FOOT);
        foot.fill_with(palette.muted);
        (foot.pen.font, foot.pen.align, foot.pen.baseline) = (Font::new(11.0), Align::Left, Baseline::Middle);
        foot.write(&caption, 10.0, h + FOOT / 2.0);
        let size = ((w * SCALE) as usize, ((h + FOOT) * SCALE) as usize);
        let bounds = Bounds { left: 0, top: 0, right: size.0 as i32, bottom: size.1 as i32 };
        let spot = Spot { bounds, x: 0.0, y: 0.0, scale: SCALE };
        let mut pictures = Pictures::new();
        for source in pane.chart.drawings().iter().filter_map(|d| d.picture.clone()) {
            pictures.insert(source.clone(), read_source(&source).unwrap_or_default());
        }
        let layers = [&base, &top, &legend, &foot].map(|canvas| {
            let mut layer = Layer::default();
            layer.set(canvas, spot, &fonts, &pictures);
            layer
        });
        let mut pixels = vec![0; size.0 * size.1];
        paint(&layers.each_ref(), &mut pixels, size, &Shown::default());
        Taken { width: size.0, height: size.1, pixels }
    }

    pub fn save_picture(&mut self) {
        let taken = self.take_picture();
        let name = format!("{}.png", self.file_stem());
        self.mail.ask(
            move || {
                let bytes = taken.pixels.iter().flat_map(|p| [(p >> 16) as u8, (p >> 8) as u8, *p as u8, 255]);
                let image = RgbaImage::from_raw(taken.width as u32, taken.height as u32, bytes.collect())?;
                png(&image)
            },
            move |app, content| match content {
                Some(content) => app.save_file(&name, content),
                None => app.toast("Couldn’t take a snapshot", "The picture came out empty."),
            },
        );
    }

    pub fn copy_picture(&mut self) {
        let Taken { width, height, pixels } = self.take_picture();
        self.wants.push(crate::app::Want::CopyPicture { width, height, pixels });
        self.toast("Chart image copied", "Paste it anywhere.");
    }

    /// What files of the active chart are called.
    pub fn file_stem(&self) -> String {
        let s = &self.active().settings;
        let stamp = tickr_base::date::iso_text(now())[..16].replace(['-', ':'], "").replace('T', "-");
        format!("{}_{}_{stamp}", ticker_of(&s.symbol), s.interval)
    }

    pub fn export_bars(&mut self) {
        let (header, rows) = self.active().chart.table();
        let name = format!("{}.csv", self.file_stem());
        self.save_file(&name, csv(&header, &rows).into_bytes());
    }
}

/// A table as a spreadsheet reads it.
pub fn csv(header: &[String], rows: &[Vec<String>]) -> String {
    let cell = |v: &String| {
        if v.contains(['"', ',', '\n', '\r']) { format!("\"{}\"", v.replace('"', "\"\"")) } else { v.clone() }
    };
    let line = |row: &[String]| row.iter().map(cell).collect::<Vec<String>>().join(",") + "\r\n";
    std::iter::once(line(header)).chain(rows.iter().map(|r| line(r))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_is_the_same_after_being_kept() {
        let mut image = RgbaImage::new(8, 4);
        image.put_pixel(3, 2, image::Rgba([255, 128, 0, 255]));
        let path = std::env::temp_dir().join(format!("tickr-picture-{}.png", std::process::id()));
        std::fs::write(&path, png(&image).expect("a file")).expect("written");
        let (source, aspect) = source_of(&path).expect("a picture");
        std::fs::remove_file(path).expect("gone");
        let back = read_source(&source).expect("a picture");
        assert_eq!((back.width, back.height, aspect), (8, 4, 0.5));
        assert_eq!((back.pixels[2 * 8 + 3], back.pixels[0]), (0xffff_8000, 0));
        assert!(read_source("https://example.com/a.png").is_none());
    }

    #[test]
    fn cells_with_commas_are_quoted() {
        let row = |a: &str, b: &str| vec![a.to_string(), b.to_string()];
        assert_eq!(csv(&row("a", "b"), &[row("1,5", "say \"x\"")]), "a,b\r\n\"1,5\",\"say \"\"x\"\"\"\r\n");
    }
}
