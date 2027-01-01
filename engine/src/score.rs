use crate::{
    config::{Class, Config},
    trips::Trip,
};

/// How hard a place is to walk from: the worse of its average trip and its hilliest everyday one.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Score {
    pub minutes: f32,
    /// The class as a number that runs on inside it: 1.5 is halfway through the second class.
    pub hardness: f32,
}

/// `trips` holds one trip for each destination, `None` where it is out of reach.
pub fn score(trips: &[Option<Trip>], config: &Config) -> Score {
    let weighted = trips.iter().zip(&config.destinations);
    let total: f32 = weighted.map(|(t, d)| d.weight * t.map_or(config.walking.longest_round_trip, |t| t.round())).sum();
    let minutes = total / config.destinations.iter().map(|d| d.weight).sum::<f32>();
    let everyday = trips.iter().zip(&config.destinations).filter(|(_, d)| d.everyday.is_some());
    let climb = everyday.filter_map(|(t, _)| t.as_ref()).map(Trip::climb).fold(0.0, f32::max);
    let hardness = place(minutes, &config.classes, |c| c.upto).max(place(climb, &config.classes, |c| c.climb_upto));
    Score { minutes, hardness }
}

/// The slope of a street that is shorter than a slope can be measured over: as if it went on along the slope of the land.
pub fn short_slope(rise: f64, land_rise: f64, metres: f64, over_m: f64) -> f64 {
    (rise + land_rise / metres.max(1.0) * (over_m - metres)).abs() / over_m
}

/// The class of a street by its own slope in percent. Stairs are the hardest whatever their slope.
pub fn steepness(slope: f32, stairs: bool, classes: &[Class]) -> usize {
    let last = classes.len() - 1;
    if stairs { last } else { classes.iter().position(|c| c.slope_upto.is_none_or(|upto| slope < upto)).unwrap_or(last) }
}

fn place(value: f32, classes: &[Class], upto: impl Fn(&Class) -> Option<f32>) -> f32 {
    let mut from = 0.0;
    for (i, class) in classes.iter().enumerate() {
        match upto(class) {
            Some(upto) if value >= upto => from = upto,
            upto => return i as f32 + ((value - from) / upto.map_or(from, |upto| upto - from)).min(0.99),
        }
    }
    unreachable!("the last class has no upper end")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::tests::config;

    fn trips(minutes: f32, climb: f32) -> Vec<Option<Trip>> {
        let trip = Trip { there: minutes / 2.0, back: minutes / 2.0, climb_back: climb, ..Trip::default() };
        vec![Some(trip); config().destinations.len()]
    }

    #[test]
    fn the_worse_of_time_and_climb_decides() {
        let hardness = |minutes, climb| score(&trips(minutes, climb), &config()).hardness;
        assert!((hardness(15.0, 0.0) - 1.5).abs() < 1e-3);
        assert!((hardness(5.0, 45.0) - 3.5).abs() < 1e-3);
        assert!((4.0..5.0).contains(&hardness(15.0, 500.0)));
    }

    #[test]
    fn stairs_are_never_gentle() {
        let class = |slope, stairs| steepness(slope, stairs, &config().classes);
        assert_eq!([class(0.0, false), class(3.0, false), class(12.0, false), class(0.0, true)], [0, 1, 4, 4]);
    }

    #[test]
    fn one_hard_climb_is_not_averaged_away() {
        let mut trips = trips(5.0, 0.0);
        trips[0].as_mut().unwrap().climb_back = 80.0;
        assert!(score(&trips, &config()).hardness >= 4.0);
    }

    #[test]
    fn a_height_that_is_a_metre_off_does_not_make_a_short_link_steep() {
        assert!(short_slope(1.0, 0.0, 6.0, 40.0) < 0.03);
        assert!((short_slope(1.2, 1.2, 6.0, 40.0) - 0.2).abs() < 1e-9);
    }
}
