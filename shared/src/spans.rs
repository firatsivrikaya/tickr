use tickr_base::date::Date;

/// The spans a price's change is told over.
pub const SPANS: [&str; 6] = ["1W", "1M", "3M", "6M", "YTD", "1Y"];

pub fn months_before(day: Date, months: i64) -> Date {
    let of = |k: i64| Date { year: k.div_euclid(12), month: k.rem_euclid(12) + 1, day: 1 };
    let k = day.year * 12 + day.month - 1 - months;
    let last = Date::from_days(of(k + 1).days() - 1);
    Date { day: day.day.min(last.day), ..last }
}

/// The day at whose close each of them begins.
pub fn since(today: Date) -> [Date; 6] {
    [
        Date::from_days(today.days() - 7),
        months_before(today, 1),
        months_before(today, 3),
        months_before(today, 6),
        Date { year: today.year - 1, month: 12, day: 31 },
        months_before(today, 12),
    ]
}
