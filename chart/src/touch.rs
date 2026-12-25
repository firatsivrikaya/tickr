//! Tells taps, long presses and pinches apart.

use std::time::{Duration, Instant};

type Point = (f64, f64);

const REST: Duration = Duration::from_millis(450);
const TAP: Duration = Duration::from_millis(250);
const DOUBLE_TAP: Duration = Duration::from_millis(320);
const SLOP: f64 = 8.0;
const SAME_TAP: f64 = 30.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Down,
    Move,
    Up,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Gesture {
    /// A finger stays where it is, which brings up the crosshair until it is let go.
    Rest(Point),
    RestEnds(Point),
    Tap(Point),
    DoubleTap,
    /// Two fingers, and the middle between them across the chart.
    PinchBegins(f64),
    /// How much further apart they are than at first, and their middle.
    Pinch(f64, f64),
    /// With the finger that stays, if one does.
    PinchEnds(Option<Point>),
}

#[derive(Clone, Copy, Debug)]
struct Press {
    finger: u64,
    at: Point,
    since: Instant,
    has_moved: bool,
    is_long: bool,
}

#[derive(Debug, Default)]
pub(crate) struct Touch {
    fingers: Vec<(u64, Point)>,
    /// How far apart two fingers were at first.
    pinch: Option<f64>,
    press: Option<Press>,
    last_tap: Option<(Point, Instant)>,
    pub has_crosshair: bool,
}

fn apart(a: Point, b: Point) -> f64 {
    (a.0 - b.0).hypot(a.1 - b.1)
}

impl Touch {
    /// What a finger did amounts to, and whether that is all there is to it.
    pub fn event(&mut self, finger: u64, phase: Phase, at: Point, now: Instant) -> (Option<Gesture>, bool) {
        match phase {
            Phase::Down => self.down(finger, at, now),
            Phase::Move => self.moved(finger, at),
            Phase::Up => (self.up(finger, at, now), false),
        }
    }

    fn down(&mut self, finger: u64, at: Point, now: Instant) -> (Option<Gesture>, bool) {
        self.has_crosshair = false;
        self.fingers.retain(|(own, _)| *own != finger);
        self.fingers.push((finger, at));
        match self.fingers[..] {
            [_] => {
                self.press = Some(Press { finger, at, since: now, has_moved: false, is_long: false });
                (None, false)
            }
            [(_, a), (_, b)] => {
                self.press = None;
                self.pinch = Some(apart(a, b).max(1.0));
                (Some(Gesture::PinchBegins((a.0 + b.0) / 2.0)), true)
            }
            _ => (None, true),
        }
    }

    fn moved(&mut self, finger: u64, at: Point) -> (Option<Gesture>, bool) {
        let Some(own) = self.fingers.iter_mut().find(|(own, _)| *own == finger) else {
            return (None, false);
        };
        own.1 = at;
        if let (Some(first), [(_, a), (_, b), ..]) = (self.pinch, &self.fingers[..]) {
            return (Some(Gesture::Pinch(apart(*a, *b) / first, (a.0 + b.0) / 2.0)), true);
        }
        if let Some(press) = &mut self.press {
            press.has_moved |= apart(press.at, at) > SLOP;
        }
        (None, false)
    }

    fn up(&mut self, finger: u64, at: Point, now: Instant) -> Option<Gesture> {
        self.fingers.retain(|(own, _)| *own != finger);
        if self.pinch.is_some() {
            if self.fingers.len() >= 2 {
                return None;
            }
            self.pinch = None;
            return Some(Gesture::PinchEnds(self.fingers.first().map(|f| f.1)));
        }
        let press = self.press.take().filter(|p| p.finger == finger && !p.has_moved)?;
        if press.is_long {
            self.has_crosshair = false;
            return Some(Gesture::RestEnds(press.at));
        }
        if now - press.since > TAP {
            return None;
        }
        let is_second = |(last, then): &(Point, Instant)| now - *then < DOUBLE_TAP && apart(*last, at) < SAME_TAP;
        if self.last_tap.take().filter(is_second).is_some() {
            return Some(Gesture::DoubleTap);
        }
        self.last_tap = Some((at, now));
        Some(Gesture::Tap(at))
    }

    /// When a finger that rests has rested long enough.
    pub fn due(&self) -> Option<Instant> {
        self.press.filter(|p| !p.has_moved && !p.is_long).map(|p| p.since + REST)
    }

    pub fn check(&mut self, now: Instant) -> Option<Gesture> {
        self.due().filter(|due| now >= *due)?;
        let press = self.press.as_mut()?;
        (press.is_long, self.has_crosshair) = (true, true);
        Some(Gesture::Rest(press.at))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn two_quick_taps_are_one_double_tap() {
        let (mut touch, start) = (Touch::default(), Instant::now());
        touch.event(1, Phase::Down, (5.0, 5.0), start);
        assert_eq!(touch.event(1, Phase::Up, (5.0, 5.0), start + ms(80)).0, Some(Gesture::Tap((5.0, 5.0))));
        touch.event(1, Phase::Down, (9.0, 5.0), start + ms(160));
        assert_eq!(touch.event(1, Phase::Up, (9.0, 5.0), start + ms(200)).0, Some(Gesture::DoubleTap));
        touch.event(1, Phase::Down, (9.0, 5.0), start + ms(260));
        assert_eq!(touch.event(1, Phase::Up, (9.0, 5.0), start + ms(300)).0, Some(Gesture::Tap((9.0, 5.0))));
    }

    #[test]
    fn a_finger_that_moves_does_not_rest() {
        let (mut touch, start) = (Touch::default(), Instant::now());
        touch.event(1, Phase::Down, (5.0, 5.0), start);
        assert_eq!(touch.check(start + ms(449)), None);
        touch.event(1, Phase::Move, (5.0, 15.0), start);
        assert_eq!(touch.check(start + ms(500)), None);
        touch.event(1, Phase::Up, (5.0, 15.0), start + ms(510));
        touch.event(1, Phase::Down, (5.0, 5.0), start + ms(600));
        assert_eq!(touch.check(start + ms(1050)), Some(Gesture::Rest((5.0, 5.0))));
        assert!(touch.has_crosshair);
        let end = touch.event(1, Phase::Up, (5.0, 6.0), start + ms(2000)).0;
        assert_eq!(end, Some(Gesture::RestEnds((5.0, 5.0))));
    }

    #[test]
    fn a_pinch_goes_on_as_a_pan() {
        let (mut touch, start) = (Touch::default(), Instant::now());
        touch.event(1, Phase::Down, (0.0, 0.0), start);
        assert_eq!(touch.event(2, Phase::Down, (100.0, 0.0), start), (Some(Gesture::PinchBegins(50.0)), true));
        assert_eq!(touch.event(2, Phase::Move, (200.0, 0.0), start), (Some(Gesture::Pinch(2.0, 100.0)), true));
        assert_eq!(touch.event(1, Phase::Up, (0.0, 0.0), start).0, Some(Gesture::PinchEnds(Some((200.0, 0.0)))));
    }
}
