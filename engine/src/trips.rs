use crate::{
    config::{Config, Walking},
    geo::Grid,
    graph::Graph,
    osm::Place,
};
use rayon::prelude::*;
use std::{cmp::Reverse, collections::BinaryHeap};

/// The easiest walk to one kind of place and back by the same route.
#[derive(Clone, Copy, Default)]
pub struct Trip {
    pub there: f32,
    pub back: f32,
    pub metres: f32,
    pub climb_there: f32,
    pub climb_back: f32,
    pub place: u32,
    /// The next point on the way to the place, or this very point when the place is here.
    pub next: u32,
    /// The stretch to the next point is a staircase.
    pub stairs: bool,
    /// Walking and riding are about equally easy, so the climbs are a mix of the two.
    pub either: bool,
}

impl Trip {
    pub fn round(&self) -> f32 {
        self.there + self.back
    }

    pub fn climb(&self) -> f32 {
        self.climb_there + self.climb_back
    }

    /// The same trip made longer at the home end by a stretch that rises `climb` metres on the way home.
    pub fn longer(&self, walking: &Walking, metres: f32, climb: f32, cost: f32) -> Trip {
        Trip {
            there: self.there + walking.effort(metres, -climb, cost),
            back: self.back + walking.effort(metres, climb, cost),
            metres: self.metres + metres,
            climb_there: self.climb_there + (-climb).max(0.0),
            climb_back: self.climb_back + climb.max(0.0),
            ..*self
        }
    }
}

/// For every kind of destination, the easiest trip from every point of the network.
pub fn to_all(graph: &Graph, near: &Grid<u32>, heights: &[f32], places: &[Place], config: &Config) -> Vec<Vec<Option<Trip>>> {
    (0..config.destinations.len())
        .into_par_iter()
        .map(|kind| {
            let starts = places.iter().enumerate().filter(|(_, p)| p.destination == kind).filter_map(|(i, p)| {
                let (node, metres) = near.nearest(p.at)?;
                let metres = metres as f32;
                let walk = config.walking.flat(metres);
                let trip = Trip { there: walk, back: walk, metres, place: i as u32, next: node, ..Trip::default() };
                Some((node, trip))
            });
            spread(graph, heights, starts, config)
        })
        .collect()
}

/// Swaps a long walk for a ride wherever walking to the stop and riding takes less effort. Near a tie people would do
/// both, so the climb passes from one to the other gradually: a few seconds must not decide between two very
/// different climbs.
pub fn ride_when_easier(trips: &mut [Vec<Option<Trip>>], config: &Config) {
    for (kind, destination) in config.destinations.iter().enumerate() {
        let Some(ride) = &destination.ride else { continue };
        let from = config.destinations.iter().position(|d| d.key == ride.from).expect("ride.from names a destination");
        for node in 0..trips[kind].len() {
            let half = ride.minutes / 2.0;
            let riding = trips[from][node].map(|stop| Trip { there: stop.there + half, back: stop.back + half, ..stop });
            trips[kind][node] = match (trips[kind][node], riding) {
                (Some(walking), Some(riding)) => Some(mix(walking, riding, ride.close_call)),
                (walking, riding) => walking.or(riding),
            };
        }
    }
}

/// The easier of two trips, with the climb of the other mixed in when they are less than `close_call` minutes apart.
fn mix(walking: Trip, riding: Trip, close_call: f32) -> Trip {
    let ahead = riding.round() - walking.round();
    let walked = (0.5 + ahead / (2.0 * close_call)).clamp(0.0, 1.0);
    let climb = |on_foot: f32, by_bus: f32| on_foot * walked + by_bus * (1.0 - walked);
    Trip {
        climb_there: climb(walking.climb_there, riding.climb_there),
        climb_back: climb(walking.climb_back, riding.climb_back),
        either: walked > 0.0 && walked < 1.0,
        ..if ahead < 0.0 { riding } else { walking }
    }
}

/// Spreads out from all places at once, so each point is reached first from its easiest one.
fn spread(graph: &Graph, heights: &[f32], starts: impl Iterator<Item = (u32, Trip)>, config: &Config) -> Vec<Option<Trip>> {
    let mut best: Vec<Option<Trip>> = vec![None; graph.points.len()];
    let mut queue = BinaryHeap::new();
    // Positive floats sort the same way as their bits.
    let key = |t: &Trip| Reverse(t.round().to_bits());
    let offer = |best: &mut Vec<Option<Trip>>, queue: &mut BinaryHeap<_>, node: u32, trip: Trip| {
        let known = &mut best[node as usize];
        if trip.round() <= config.walking.longest_round_trip && known.is_none_or(|k| trip.round() < k.round()) {
            *known = Some(trip);
            queue.push((key(&trip), node));
        }
    };
    for (node, trip) in starts {
        offer(&mut best, &mut queue, node, trip);
    }
    while let Some((at, node)) = queue.pop() {
        let trip = best[node as usize].expect("queued nodes have a trip");
        if key(&trip) != at {
            continue;
        }
        for &e in graph.edges_at(node) {
            let e = &graph.edges[e as usize];
            let next = if e.from == node { e.to } else { e.from };
            // Walking home means going from the place outwards, so `climb` is the way back.
            let climb = heights[next as usize] - heights[node as usize];
            let longer = trip.longer(&config.walking, e.metres, climb, e.cost);
            offer(&mut best, &mut queue, next, Trip { next: node, stairs: graph.streets[e.street as usize].stairs, ..longer });
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::tests::{config, street_of};

    #[test]
    fn a_home_above_the_shop_climbs_on_the_way_back() {
        let (graph, config) = (street_of(200.0), config());
        let foot = graph.points[0];
        let heights: Vec<f32> = graph.points.iter().map(|p| p.metres_to(foot) as f32 * 0.1).collect();
        let shop = Trip::default();
        let trips = spread(&graph, &heights, [(0, shop)].into_iter(), &config);
        let home = graph.points.iter().enumerate().max_by(|a, b| a.1.lat.total_cmp(&b.1.lat)).unwrap().0;
        let trip = trips[home].unwrap();
        assert!((trip.metres - 200.0).abs() < 0.5);
        assert!((trip.climb_back - 20.0).abs() < 0.1 && trip.climb_there < 0.01);
        assert!(trip.back > trip.there);

        let (mut at, mut metres) = (home, 0.0);
        while trips[at].unwrap().next as usize != at {
            let next = trips[at].unwrap().next as usize;
            metres += graph.points[at].metres_to(graph.points[next]);
            at = next;
        }
        assert!(at == 0 && (metres - 200.0).abs() < 0.5, "the way can be followed from the home to the shop");
    }

    #[test]
    fn a_far_city_is_reached_by_bus_and_a_near_one_on_foot() {
        let config = config();
        let trip = |minutes: f32, place| {
            Some(Trip { there: minutes / 2.0, back: minutes / 2.0, place, ..Trip::default() })
        };
        let of = |key: &str| config.destinations.iter().position(|d| d.key == key).unwrap();
        let mut trips = vec![vec![None; 3]; config.destinations.len()];
        trips[of("city")] = vec![trip(25.0, 1), trip(50.0, 1), None];
        trips[of("transit")] = vec![trip(10.0, 2); 3];
        ride_when_easier(&mut trips, &config);
        let city: Vec<_> = trips[of("city")].iter().map(|t| t.map(|t| (t.round(), t.place)).unwrap()).collect();
        assert_eq!(city, [(25.0, 1), (30.0, 2), (30.0, 2)]);
    }

    #[test]
    fn a_tie_between_walking_and_riding_never_makes_the_climb_jump() {
        let trip = |minutes: f32, climb_back| Trip { there: minutes / 2.0, back: minutes / 2.0, climb_back, ..Trip::default() };
        let climbs: Vec<f32> = (200..=400).map(|m| mix(trip(m as f32 / 10.0, 60.0), trip(30.0, 10.0), 5.0).climb()).collect();
        assert!(climbs.windows(2).all(|c| (c[1] - c[0]).abs() < 0.6));
        assert_eq!([climbs[0], climbs[50], climbs[100], climbs[150], climbs[200]], [60.0, 60.0, 35.0, 10.0, 10.0]);
    }
}
