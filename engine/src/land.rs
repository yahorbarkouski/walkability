use crate::{
    config::Config,
    geo::{METRES_PER_DEGREE, Point},
    graph::walkable,
    osm::{Area, Place, Tags, Way, name},
};
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};

const STRIPS: usize = 60; // land is cut into this many strips to measure it

/// A park or a wood. A ring inside another one is a hole.
struct Land {
    destination: usize,
    name: Option<String>,
    /// What to call it when it has no name, such as "Park".
    what: String,
    rings: Vec<Vec<Point>>,
}

impl Land {
    /// Where its edges cross a line of latitude, from west to east.
    fn edges_at(&self, lat: f64) -> Vec<f64> {
        let sides = self.rings.iter().flat_map(|r| r.windows(2)).map(|s| (s[0], s[1]));
        let crossed = sides.filter(|(a, b)| (a.lat > lat) != (b.lat > lat));
        let mut edges: Vec<f64> = crossed.map(|(a, b)| a.lon + (lat - a.lat) / (b.lat - a.lat) * (b.lon - a.lon)).collect();
        edges.sort_by(f64::total_cmp);
        edges
    }

    fn contains(&self, at: Point) -> bool {
        self.edges_at(at.lat).iter().filter(|lon| **lon < at.lon).count() % 2 == 1
    }

    fn south_and_north(&self) -> (f64, f64) {
        let lats = self.rings.iter().flatten().map(|p| p.lat);
        lats.fold((f64::MAX, f64::MIN), |(s, n), lat| (s.min(lat), n.max(lat)))
    }

    fn hectares(&self) -> f64 {
        let (south, north) = self.south_and_north();
        let strip = (north - south) / STRIPS as f64;
        let widths = (0..STRIPS).map(|i| {
            let lat = south + (i as f64 + 0.5) * strip;
            self.edges_at(lat).chunks_exact(2).map(|e| e[1] - e[0]).sum::<f64>() * lat.to_radians().cos()
        });
        widths.sum::<f64>() * strip * METRES_PER_DEGREE * METRES_PER_DEGREE / 10_000.0
    }
}

/// The destination that an area with these tags belongs to, and the value of the tag that says so.
pub fn kind<'a>(tags: &Tags, config: &'a Config) -> Option<(usize, &'a str)> {
    if matches!(tags.get("access").map(String::as_str), Some("private" | "no")) {
        return None;
    }
    let land = config.destinations.iter().enumerate().filter(|(_, d)| d.land.is_some());
    land.flat_map(|(i, d)| d.tags.iter().map(move |t| (i, t))).find(|(_, (k, v))| tags.get(k) == Some(v)).map(|(i, (_, v))| (i, v.as_str()))
}

fn in_words(value: &str) -> String {
    value[..1].to_uppercase() + &value[1..].replace('_', " ")
}

/// Joins pieces of a border that end where others begin. What does not close is left out.
fn rings(mut pieces: Vec<Vec<i64>>) -> Vec<Vec<i64>> {
    let mut rings = Vec::new();
    while let Some(mut ring) = pieces.pop() {
        while ring.first() != ring.last() {
            let end = ring.last();
            let Some(i) = pieces.iter().position(|p| p.first() == end || p.last() == end) else { break };
            let mut piece = pieces.swap_remove(i);
            if piece.first() != end {
                piece.reverse();
            }
            ring.extend(&piece[1..]);
        }
        if ring.len() > 3 && ring.first() == ring.last() {
            rings.push(ring);
        }
    }
    rings
}

/// Every point of a walkers' path inside a large enough stretch of land. The easiest walk ends at the first one it meets.
pub fn entrances(ways: &[Way], areas: &[Area], borders: &HashMap<i64, Vec<i64>>, nodes: &HashMap<i64, Point>, config: &Config) -> Vec<Place> {
    let land = |tags: &Tags, pieces: Vec<Vec<i64>>| {
        // Points outside the region are not known, so an edge out there is cut short.
        let known = |ring: &Vec<i64>| {
            let mut points: Vec<Point> = ring.iter().filter_map(|n| nodes.get(n)).copied().collect();
            points.extend(points.first().copied());
            points
        };
        let rings: Vec<_> = rings(pieces).iter().map(known).filter(|r| r.len() > 3).collect();
        let (destination, what) = kind(tags, config)?;
        (!rings.is_empty()).then(|| Land { destination, name: name(tags), what: in_words(what), rings })
    };
    let drawn_at_once = ways.iter().filter(|w| kind(&w.tags, config).is_some()).map(|w| (&w.tags, vec![w.nodes.clone()]));
    let in_pieces = areas.iter().map(|a| (&a.tags, a.borders.iter().filter_map(|w| borders.get(w)).cloned().collect()));
    let mut lands: Vec<Land> = drawn_at_once.chain(in_pieces).filter_map(|(tags, pieces)| land(tags, pieces)).collect();
    // Where a park and a wood overlap, the one with a name is the one to show.
    lands.sort_by_key(|l| l.name.is_none());

    let on_paths = |destination: usize| {
        let paths = &config.destinations[destination].land.as_ref().expect("land").paths;
        let is_path = |w: &&Way| w.tags.get("highway").is_some_and(|h| paths.contains(h)) && !w.tags.contains_key("footway") && walkable(&w.tags, config);
        let ids: HashSet<i64> = ways.iter().filter(is_path).flat_map(|w| &w.nodes).copied().collect();
        let mut points: Vec<Point> = ids.iter().filter_map(|n| nodes.get(n)).copied().collect();
        points.sort_by(|a, b| a.lat.total_cmp(&b.lat).then(a.lon.total_cmp(&b.lon)));
        points
    };
    let paths: HashMap<usize, Vec<Point>> =
        config.destinations.iter().enumerate().filter(|(_, d)| d.land.is_some()).map(|(i, _)| (i, on_paths(i))).collect();
    lands
        .par_iter()
        .filter(|l| l.hectares() >= config.destinations[l.destination].land.as_ref().expect("land").at_least_ha)
        .flat_map_iter(|l| {
            let (south, north) = l.south_and_north();
            let paths = &paths[&l.destination];
            let between = paths.partition_point(|p| p.lat < south)..paths.partition_point(|p| p.lat <= north);
            paths[between].iter().filter(|p| l.contains(**p)).map(|&at| Place { destination: l.destination, name: l.name.clone().or(Some(l.what.clone())), at })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(from: f64, to: f64) -> Vec<Point> {
        [(from, from), (from, to), (to, to), (to, from), (from, from)].map(|(lat, lon)| Point { lat, lon }).to_vec()
    }

    #[test]
    fn a_hole_in_a_wood_is_not_part_of_it() {
        let wood = Land { destination: 0, name: None, what: "Wood".into(), rings: vec![square(0.0, 0.004), square(0.001, 0.003)] };
        assert!(wood.contains(Point { lat: 0.0005, lon: 0.002 }) && !wood.contains(Point { lat: 0.002, lon: 0.002 }));
        assert!(!wood.contains(Point { lat: 0.002, lon: 0.005 }));
        assert!((wood.hectares() - 12.0 * 111.32 * 111.32 / 10_000.0).abs() < 0.2);
    }

    #[test]
    fn a_border_drawn_in_pieces_closes() {
        assert_eq!(rings(vec![vec![1, 2, 3], vec![5, 4, 3], vec![5, 6, 1]]).len(), 1);
        assert!(rings(vec![vec![1, 2, 3], vec![3, 4, 5]]).is_empty());
    }
}
