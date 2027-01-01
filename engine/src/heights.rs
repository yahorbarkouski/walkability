use crate::{config::Config, geo::{METRES_PER_DEGREE, Point}, graph::{Graph, Staircase}};
use anyhow::{Context, Result, ensure};
use rayon::prelude::*;
use std::{collections::HashMap, f64::consts::TAU, io::Read, path::Path};

const SIDE: usize = 3601;

/// One-degree squares of ground height, in whole metres, named by their south-west corner.
pub struct HeightFiles(HashMap<(i32, i32), Vec<i16>>);

pub fn tile_name(lat: i32, lon: i32) -> (String, String) {
    let band = format!("{}{:02}", if lat < 0 { 'S' } else { 'N' }, lat.abs());
    let tile = format!("{band}{}{:03}", if lon < 0 { 'W' } else { 'E' }, lon.abs());
    (band, tile)
}

pub fn tiles_for([w, s, e, n]: [f64; 4]) -> impl Iterator<Item = (i32, i32)> {
    let floor = |v: f64| v.floor() as i32;
    (floor(s)..=floor(n)).flat_map(move |lat| (floor(w)..=floor(e)).map(move |lon| (lat, lon)))
}

impl HeightFiles {
    pub fn read(folder: &Path, bbox: [f64; 4]) -> Result<Self> {
        let mut tiles = HashMap::new();
        for (lat, lon) in tiles_for(bbox) {
            let path = folder.join(format!("{}.hgt.gz", tile_name(lat, lon).1));
            let mut bytes = Vec::with_capacity(SIDE * SIDE * 2);
            let file = std::fs::File::open(&path).with_context(|| format!("opening {}", path.display()))?;
            flate2::read::GzDecoder::new(file).read_to_end(&mut bytes)?;
            ensure!(bytes.len() == SIDE * SIDE * 2, "{} has an unexpected size", path.display());
            tiles.insert((lat, lon), bytes.as_chunks().0.iter().map(|b| i16::from_be_bytes(*b)).collect());
        }
        Ok(Self(tiles))
    }

    pub fn at(&self, p: Point) -> f64 {
        let (lat, lon) = (p.lat.floor(), p.lon.floor());
        let tile = &self.0[&(lat as i32, lon as i32)];
        let (y, x) = ((lat + 1.0 - p.lat) * (SIDE - 1) as f64, (p.lon - lon) * (SIDE - 1) as f64);
        let (r, c) = ((y as usize).min(SIDE - 2), (x as usize).min(SIDE - 2));
        let (fy, fx) = (y - r as f64, x - c as f64);
        let v = |r: usize, c: usize| tile[r * SIDE + c] as f64;
        (v(r, c) * (1.0 - fx) + v(r, c + 1) * fx) * (1.0 - fy) + (v(r + 1, c) * (1.0 - fx) + v(r + 1, c + 1) * fx) * fy
    }

    /// The average height of the ground within `metres` of a point, sampled at its centre and on two rings.
    pub fn around(&self, p: Point, metres: f64) -> f64 {
        let lat = metres / METRES_PER_DEGREE;
        let lon = lat / p.lat.to_radians().cos();
        let ring = |size: f64, count: usize| {
            let at = move |i| (i as f64 / count as f64 * TAU).sin_cos();
            (0..count).map(at).map(move |(sin, cos)| Point { lat: p.lat + lat * size * sin, lon: p.lon + lon * size * cos })
        };
        (self.at(p) + ring(0.5, 6).chain(ring(1.0, 12)).map(|p| self.at(p)).sum::<f64>()) / 19.0
    }
}

/// Heights along the streets: close to the height file, smooth along each street, and exact enough on
/// staircases whose climb is known. Solved as one weighted least-squares problem over the network.
///
/// Smoothing pulls a street towards flat. Where it leads on, its two ends hold it at the right slope; a dead end
/// has nothing to hold it, so it is pulled towards the slope of the ground around it instead.
pub fn along_streets(graph: &Graph, files: &HeightFiles, config: &Config) -> Vec<f32> {
    let raw: Vec<f64> = graph.points.iter().map(|p| files.at(*p)).collect();
    let ground: Vec<f64> = graph.points.par_iter().map(|p| files.around(*p, config.heights.smooth_over_m)).collect();
    settle(graph, &raw, &ground, config)
}

/// Blends what the stairs say with what the height file says, each weighted by how exact it is: steps and
/// length decide short stairs, the file decides long ones.
fn staircase_climb(stairs: &Staircase, file_rise: f64, file_error: f64) -> Option<f64> {
    let own = |up: f32| (up * stairs.climb) as f64;
    if stairs.covered {
        return stairs.up.map(own);
    }
    let own = own(stairs.up.unwrap_or(file_rise.signum() as f32));
    let (own_weight, file_weight) = ((stairs.error as f64).powi(-2), file_error.powi(-2));
    Some((own * own_weight + file_rise * file_weight) / (own_weight + file_weight))
}

fn settle(graph: &Graph, raw: &[f64], ground: &[f64], config: &Config) -> Vec<f32> {
    let n = raw.len();
    let stiffness = config.heights.smooth_over_m.powi(2);
    let mut pull: Vec<f64> = graph.edges.iter().map(|e| stiffness / e.metres as f64).collect();
    let mut rise: Vec<f64> = graph
        .edges
        .iter()
        .zip(graph.dead_ends())
        .map(|(e, dead)| {
            let (a, b) = (e.from as usize, e.to as usize);
            if dead && graph.ground[a] && graph.ground[b] { ground[b] - ground[a] } else { 0.0 }
        })
        .collect();
    let mut belief = vec![0.0; n];
    for e in &graph.edges {
        // The height file is too coarse to see inside a staircase.
        let share = if graph.streets[e.street as usize].stairs { 0.05 } else { 1.0 };
        for i in [e.from as usize, e.to as usize] {
            let ground = if graph.ground[i] { 1.0 } else { 0.001 };
            belief[i] += share * ground * e.metres as f64 / 2.0;
        }
    }
    for s in &graph.stairs {
        let (first, last) = (graph.edges[s.edges.start].from as usize, graph.edges[s.edges.end - 1].to as usize);
        let Some(climb) = staircase_climb(s, raw[last] - raw[first], config.heights.file_error_m) else { continue };
        for i in s.edges.clone() {
            pull[i] *= config.stairs.trust;
            rise[i] = climb / s.metres as f64 * graph.edges[i].metres as f64;
        }
    }

    let apply = |x: &[f64]| {
        let mut out: Vec<f64> = x.iter().zip(&belief).map(|(x, b)| x * b).collect();
        for (e, k) in graph.edges.iter().zip(&pull) {
            let d = k * (x[e.to as usize] - x[e.from as usize]);
            out[e.to as usize] += d;
            out[e.from as usize] -= d;
        }
        out
    };
    let mut target: Vec<f64> = raw.iter().zip(&belief).map(|(h, b)| h * b).collect();
    let mut diagonal = belief.clone();
    for ((e, k), r) in graph.edges.iter().zip(&pull).zip(&rise) {
        target[e.to as usize] += k * r;
        target[e.from as usize] -= k * r;
        diagonal[e.to as usize] += k;
        diagonal[e.from as usize] += k;
    }

    let dot = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f64>();
    let mut x = raw.to_vec();
    let mut r: Vec<f64> = target.iter().zip(apply(&x)).map(|(t, a)| t - a).collect();
    let mut z: Vec<f64> = r.iter().zip(&diagonal).map(|(r, d)| r / d).collect();
    let mut p = z.clone();
    let mut rz = dot(&r, &z);
    let enough = rz * 1e-10;
    for _ in 0..5000 {
        if rz <= enough {
            break;
        }
        let ap = apply(&p);
        let step = rz / dot(&p, &ap);
        for i in 0..n {
            x[i] += step * p[i];
            r[i] -= step * ap[i];
            z[i] = r[i] / diagonal[i];
        }
        let next = dot(&r, &z);
        for i in 0..n {
            p[i] = z[i] + next / rz * p[i];
        }
        rz = next;
    }
    x.into_iter().map(|h| h as f32).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::tests::{config, street_of};

    #[test]
    fn a_dead_end_keeps_its_slope() {
        let graph = street_of(200.0);
        let hill: Vec<f64> = graph.points.iter().map(|p| p.metres_to(graph.points[0]) * 0.1).collect();
        let heights = settle(&graph, &hill, &hill, &config());
        assert!(heights.iter().zip(&hill).all(|(h, real)| (*h as f64 - real).abs() < 0.1));
    }

    fn stairs(metres: f32, up: Option<f32>, covered: bool) -> Staircase {
        let climb = metres * 0.33;
        Staircase { edges: 0..1, metres, climb, error: climb * 0.45, up, covered }
    }

    #[test]
    fn short_stairs_follow_their_length_and_long_ones_the_height_file() {
        let climb = |metres, up, rise| staircase_climb(&stairs(metres, up, false), rise, 3.0).unwrap();
        assert!((climb(8.0, Some(1.0), -1.0) - 2.64).abs() < 0.7);
        assert!(climb(8.0, None, -1.0) < -2.0);
        assert!((climb(259.0, Some(1.0), -36.0) + 36.0).abs() < 2.0);
    }

    #[test]
    fn a_tunnel_staircase_ignores_the_ground_above_it() {
        assert!((staircase_climb(&stairs(30.0, Some(-1.0), true), 5.0, 3.0).unwrap() + 9.9).abs() < 1e-3);
        assert!(staircase_climb(&stairs(30.0, None, true), 5.0, 3.0).is_none());
    }
}
