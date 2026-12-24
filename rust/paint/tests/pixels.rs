//! What marks come to in pixels, held against areas worked out by hand.

use std::f64::consts::PI;
use std::sync::Arc;
use tickr_base::color::Color;
use tickr_marks::{Align, Baseline, Canvas, Cap, Font, Measure, Paint, Path, Verb};
use tickr_paint::{Bounds, Fonts, Layer, Picture, Pictures, Shown, Spot, paint};

const SIZE: usize = 200;
const WHITE: Color = Color::rgb(0xffffff);
const ALL: Bounds = Bounds { left: 0, top: 0, right: SIZE as i32, bottom: SIZE as i32 };

struct Sheet {
    fonts: Arc<Fonts>,
    canvas: Canvas,
}

impl Sheet {
    fn new() -> Sheet {
        let fonts = Arc::new(Fonts::new());
        let mut canvas = Canvas::new(fonts.clone());
        canvas.fill_with(Color::rgb(0));
        canvas.rect(0.0, 0.0, 500.0, 500.0);
        canvas.fill_with(WHITE);
        canvas.pen.stroke = WHITE;
        Sheet { fonts, canvas }
    }

    fn pixels(&self, scale: f64) -> Vec<u32> {
        let mut layer = Layer::default();
        let red = Picture { width: 2, height: 1, pixels: vec![0xffff_0000, 0x8080_0000] };
        let pictures = Pictures::from([("red".to_string(), Arc::new(red))]);
        layer.set(&self.canvas, Spot { bounds: ALL, x: 0.0, y: 0.0, scale }, &self.fonts, &pictures);
        let mut pixels = vec![0; SIZE * SIZE];
        paint(&[&layer], &mut pixels, (SIZE, SIZE), &Shown::default());
        pixels
    }

    /// How many pixels' worth of white there is.
    fn area(&self) -> f64 {
        self.pixels(1.0).iter().map(|p| f64::from(p & 0xff) / 255.0).sum()
    }
}

fn near(got: f64, want: f64, within: f64) {
    assert!((got - want).abs() <= within, "{got} is not near {want}");
}

#[test]
fn areas_are_as_large_as_they_should_be() {
    let mut s = Sheet::new();
    s.canvas.rect(10.25, 20.5, 30.5, 7.25);
    near(s.area(), 30.5 * 7.25, 1.0);

    let mut s = Sheet::new();
    s.canvas.begin();
    s.canvas.circle(90.3, 100.7, 60.0);
    s.canvas.fill();
    near(s.area(), PI * 3600.0, 15.0);

    let mut s = Sheet::new();
    s.canvas.begin();
    s.canvas.round_rect(20.0, 20.0, 100.0, 60.0, 10.0);
    s.canvas.fill();
    near(s.area(), 6000.0 - (4.0 - PI) * 100.0, 3.0);
}

#[test]
fn a_shape_over_itself_is_filled_once_and_a_hole_stays_open() {
    let square = |path: &mut Path, x: f64, w: f64, is_back: bool| {
        let mut corners = [(x, x), (x + w, x), (x + w, x + w), (x, x + w)];
        if is_back {
            corners.reverse();
        }
        path.move_to(corners[0].0, corners[0].1);
        corners[1..].iter().for_each(|p| path.line_to(p.0, p.1));
        path.close();
    };
    let (mut twice, mut holed) = (Path::default(), Path::default());
    square(&mut twice, 20.0, 80.0, false);
    square(&mut twice, 60.0, 80.0, false);
    square(&mut holed, 20.0, 80.0, false);
    square(&mut holed, 40.0, 40.0, true);
    let mut s = Sheet::new();
    s.canvas.fill_path(&twice);
    near(s.area(), 2.0 * 6400.0 - 1600.0, 0.5);
    let mut s = Sheet::new();
    s.canvas.fill_path(&holed);
    near(s.area(), 6400.0 - 1600.0, 0.5);
}

#[test]
fn lines_cover_their_length_times_their_width() {
    let line = |width: f64, cap: Cap, dash: [f64; 2]| {
        let mut s = Sheet::new();
        (s.canvas.pen.width, s.canvas.pen.cap, s.canvas.pen.dash) = (width, cap, dash);
        s.canvas.line(30.0, 40.0, 110.0, 100.0);
        s.area()
    };
    near(line(3.0, Cap::Butt, [0.0; 2]), 300.0, 1.5);
    near(line(3.0, Cap::Square, [0.0; 2]), 309.0, 1.5);
    near(line(6.0, Cap::Round, [0.0; 2]), 600.0 + PI * 9.0, 3.0);
    near(line(2.0, Cap::Butt, [6.0, 4.0]), 120.0, 1.5);

    // Two lines of 60 that share a corner's inner square, whose outer quarter is round.
    let mut s = Sheet::new();
    (s.canvas.pen.width, s.canvas.pen.round_joins) = (10.0, true);
    s.canvas.begin();
    [(20.0, 100.0), (80.0, 100.0), (80.0, 160.0)].into_iter().for_each(|(x, y)| s.canvas.line_to(x, y));
    s.canvas.stroke();
    near(s.area(), 1200.0 - 25.0 + PI * 25.0 / 4.0, 1.5);

    let mut s = Sheet::new();
    s.canvas.pen.width = 4.0;
    s.canvas.stroke_rect(30.0, 30.0, 50.0, 20.0);
    near(s.area(), 54.0 * 24.0 - 46.0 * 16.0, 0.5);
}

#[test]
fn what_is_past_the_edge_still_counts_for_what_is_in_sight() {
    let mut s = Sheet::new();
    s.canvas.begin();
    [(-1e5, 50.0), (1e5, 50.0), (1e5, 90.0), (-1e5, 90.0)].into_iter().for_each(|(x, y)| s.canvas.line_to(x, y));
    s.canvas.close();
    s.canvas.fill();
    near(s.area(), 200.0 * 40.0, 1.0);
    let mut s = Sheet::new();
    s.canvas.pen.width = 2.0;
    s.canvas.line(-300.0, -300.0, 500.0, 500.0);
    near(s.area(), 2.0 * 200.0 * 2.0_f64.sqrt(), 3.0);
}

#[test]
fn clips_shades_and_turned_letters() {
    let mut s = Sheet::new();
    s.canvas.save();
    s.canvas.clip_rect(0.0, 0.0, 50.0, 50.0);
    s.canvas.rect(25.0, 25.0, 100.0, 100.0);
    s.canvas.restore();
    near(s.area(), 625.0, 0.1);

    let mut circle = Path::default();
    circle.circle(100.0, 100.0, 30.0);
    let mut s = Sheet::new();
    s.canvas.save();
    s.canvas.clip_path(&circle);
    s.canvas.fill_with(Paint::Shade { from: (0.0, Color::rgb(0)), to: (200.0, WHITE) });
    s.canvas.begin();
    s.canvas.add(Verb::Rect(0.0, 0.0, 200.0, 200.0));
    s.canvas.fill();
    near(s.area(), PI * 900.0 / 2.0, 12.0);

    let words = |angle: f64| {
        let mut s = Sheet::new();
        (s.canvas.pen.font, s.canvas.pen.align) = (Font::new(24.0), Align::Center);
        s.canvas.pen.baseline = Baseline::Middle;
        s.canvas.move_by(100.0, 100.0);
        s.canvas.turn(angle);
        s.canvas.write("Turned", 0.0, 0.0);
        s.area()
    };
    near(words(0.8), words(0.0), 12.0);
}

#[test]
fn only_what_changed_is_painted_again() {
    let s = Sheet::new();
    let spot = Spot { bounds: ALL, x: 0.0, y: 0.0, scale: 1.0 };
    let (mut under, mut over) = (Layer::default(), Layer::default());
    under.set(&s.canvas, spot, &s.fonts, &Pictures::new());
    let mut top = Canvas::new(s.fonts.clone());
    let mut pixels = vec![0; SIZE * SIZE];
    let size = (SIZE, SIZE);
    let (shown, all) = paint(&[&under, &over], &mut pixels, size, &Shown::default());
    assert_eq!(all, [ALL]);
    top.rect(70.0, 70.0, 5.0, 5.0);
    over.set(&top, spot, &s.fonts, &Pictures::new());
    let (shown, changed) = paint(&[&under, &over], &mut pixels, size, &shown);
    assert_eq!(changed, [Bounds { left: 64, top: 64, right: 128, bottom: 128 }]);
    assert_eq!(paint(&[&under, &over], &mut pixels, size, &shown).1, []);
}

#[test]
fn pictures_are_stretched_and_letters_measured() {
    let mut s = Sheet::new();
    s.canvas.picture("red", 10.0, 10.0, 20.0, 10.0);
    let pixels = s.pixels(2.0);
    assert_eq!(pixels[25 * SIZE + 25], 0xffff_0000);
    assert_eq!(pixels[25 * SIZE + 50] & 0x00ff_0000, 0x0080_0000);
    let digits = |text: &str| s.fonts.width(text, Font::new(12.0));
    assert_eq!(digits("111.1"), digits("888.8"));
    assert!(digits("漢") > 6.0, "a letter Inter doesn't have is found elsewhere");
}

#[test]
fn painting_over_an_older_picture_gives_what_painting_it_all_does() {
    let fonts = Arc::new(Fonts::new());
    let mut seed = 5_u64;
    let mut below = |n: u64| {
        seed = seed * 48_271 % 2_147_483_647;
        seed % n
    };
    let mut layers: [Layer; 3] = Default::default();
    // Three pictures that take turns, each with what it last showed, as a window's do.
    let mut buffers = vec![(vec![0; SIZE * SIZE], Shown::default()); 3];
    for turn in 0..400 {
        for (k, layer) in layers.iter_mut().enumerate() {
            if turn > 0 && below(3) == 0 {
                continue;
            }
            let mut c = Canvas::new(fonts.clone());
            if k == 0 {
                c.fill_with(Color::rgb(0x102030));
                c.rect(0.0, 0.0, 200.0, 200.0);
            }
            for _ in 0..below(4) {
                let (x, y) = (below(400) as f64 / 2.0, below(400) as f64 / 2.0);
                let color = Color((below(1 << 24) as u32) << 8 | [255, 90][below(2) as usize]);
                c.fill_with(color);
                (c.pen.stroke, c.pen.width) = (color, 1.0);
                match below(5) {
                    0 => c.line(x, 0.0, x, 200.0),
                    1 => c.rect(x, y, 70.0, 9.5),
                    2 => c.write("132.14", x, y),
                    3 => c.shadow(x, y, 40.0, 20.0, 12.0, color),
                    _ => {
                        c.begin();
                        c.circle(x, y, 30.0);
                        c.fill();
                    }
                }
            }
            layer.set(&c, Spot { bounds: ALL, x: 0.0, y: 0.0, scale: 1.0 }, &fonts, &Pictures::new());
        }
        let layers = [&layers[0], &layers[1], &layers[2]];
        let (pixels, shown) = &mut buffers[turn % 3];
        *shown = paint(&layers, pixels, (SIZE, SIZE), shown).0;
        let mut whole = vec![0; SIZE * SIZE];
        paint(&layers, &mut whole, (SIZE, SIZE), &Shown::default());
        assert!(*pixels == whole, "picture {turn}");
    }
}

#[test]
fn the_system_font_is_the_one_this_computer_is_set_to() {
    let Ok(said) = std::process::Command::new("fc-match").args(["-f", "%{family[0]}", "sans-serif"]).output() else {
        return;
    };
    let fonts = Fonts::new();
    fonts.use_system(true);
    assert_eq!(fonts.system_name().as_deref(), Some(String::from_utf8_lossy(&said.stdout).trim()));
}
