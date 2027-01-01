use crate::{config::Config, geo::{METRES_PER_DEGREE, Point}, graph::{Edge, Graph, Staircase}};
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

/// Heights along the streets, solved as one weighted least-squares problem over the network. The height file is off by
/// a few metres from one spot to the next, which would put hills on flat streets. So each point stays near the file,
/// while three things even out the bumps: the slope of a street changes gradually, it follows the slope of the land
/// around it, and a pavement lies as high as its road. A height that ends up far from its street counts less in the next
/// round. Staircases keep the climb their steps give them.
pub fn along_streets(graph: &Graph, files: &HeightFiles, config: &Config) -> Vec<f32> {
    let raw: Vec<f64> = graph.points.iter().map(|p| files.at(*p)).collect();
    let land: Vec<f64> = graph.points.par_iter().map(|p| files.around(*p, config.heights.land_over_m)).collect();
    settle(graph, &raw, &land, config)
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

/// Three heights whose sum, each times its part, should be zero.
struct Tie {
    points: [usize; 3],
    parts: [f64; 3],
    weight: f64,
}

/// Where a street carries on past a point, the slopes before and after it should be the same.
fn bends(graph: &Graph, config: &Config) -> Vec<Tie> {
    let rules = &config.heights;
    let bend = |(at, [before, after]): (u32, [u32; 2])| {
        let (before, after) = (&graph.edges[before as usize], &graph.edges[after as usize]);
        let length = |e: &Edge| (e.metres as f64).max(rules.shortest_m);
        let (p, q) = (length(before), length(after));
        Tie {
            points: [before.other(at) as usize, at as usize, after.other(at) as usize],
            parts: [1.0 / p, -1.0 / p - 1.0 / q, 1.0 / q],
            weight: rules.straighten_over_m.powi(4) / ((p + q) / 2.0),
        }
    };
    graph.carry_on(rules.same_street_turn).into_iter().map(bend).collect()
}

fn settle(graph: &Graph, raw: &[f64], land: &[f64], config: &Config) -> Vec<f32> {
    let n = raw.len();
    let stiffness = config.heights.follow_land_over_m.powi(2);
    let mut ties = bends(graph, config);
    let mut pull: Vec<f64> = graph.edges.iter().map(|e| stiffness / e.metres as f64).collect();
    let mut rise: Vec<f64> = graph
        .edges
        .iter()
        .map(|e| (e.from as usize, e.to as usize))
        .map(|(a, b)| if graph.ground[a] && graph.ground[b] { land[b] - land[a] } else { 0.0 })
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
    for (at, [a, b], share) in graph.beside_road(config.heights.beside_road_m, config.heights.piece_m) {
        let at = at as usize;
        let weight = belief[at] * config.heights.beside_road_trust;
        ties.push(Tie { points: [a as usize, at, b as usize], parts: [1.0 - share, -1.0, share], weight });
        belief[at] = 0.0;
    }
    for s in &graph.stairs {
        let (first, last) = (graph.edges[s.edges.start].from as usize, graph.edges[s.edges.end - 1].to as usize);
        let Some(climb) = staircase_climb(s, raw[last] - raw[first], config.heights.file_error_m) else { continue };
        for i in s.edges.clone() {
            pull[i] *= config.stairs.trust;
            rise[i] = climb / s.metres as f64 * graph.edges[i].metres as f64;
        }
    }

    let mut target = vec![0.0; n];
    let mut fixed = vec![0.0; n];
    for ((e, k), r) in graph.edges.iter().zip(&pull).zip(&rise) {
        target[e.to as usize] += k * r;
        target[e.from as usize] -= k * r;
        fixed[e.to as usize] += k;
        fixed[e.from as usize] += k;
    }
    for tie in &ties {
        for (&i, part) in tie.points.iter().zip(tie.parts) {
            fixed[i] += tie.weight * part * part;
        }
    }
    let apply = |x: &[f64], out: &mut [f64]| {
        for (e, k) in graph.edges.iter().zip(&pull) {
            let d = k * (x[e.to as usize] - x[e.from as usize]);
            out[e.to as usize] += d;
            out[e.from as usize] -= d;
        }
        for tie in &ties {
            let sum: f64 = tie.points.iter().zip(tie.parts).map(|(&i, part)| x[i] * part).sum();
            for (&i, part) in tie.points.iter().zip(tie.parts) {
                out[i] += tie.weight * sum * part;
            }
        }
    };

    let mut x = raw.to_vec();
    let mut trust = belief.clone();
    let mut enough = None;
    for _ in 0..config.heights.rounds {
        let target: Vec<f64> = target.iter().zip(raw).zip(&trust).map(|((t, h), b)| t + h * b).collect();
        let diagonal: Vec<f64> = fixed.iter().zip(&trust).map(|(f, b)| f + b).collect();
        let whole = |x: &[f64]| {
            let mut out: Vec<f64> = x.iter().zip(&trust).map(|(x, b)| x * b).collect();
            apply(x, &mut out);
            out
        };
        x = solve(whole, &target, &diagonal, x, &mut enough);
        for i in 0..n {
            trust[i] = belief[i] / (1.0 + ((raw[i] - x[i]) / config.heights.file_error_m).powi(2));
        }
    }
    x.into_iter().map(|h| h as f32).collect()
}

/// Solves a system of linear equations step by step, starting from a guess (conjugate gradients). The first call sets
/// how small an error is small enough for the later ones, which start from a better guess.
fn solve(apply: impl Fn(&[f64]) -> Vec<f64>, target: &[f64], diagonal: &[f64], mut x: Vec<f64>, enough: &mut Option<f64>) -> Vec<f64> {
    let dot = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f64>();
    let mut r: Vec<f64> = target.iter().zip(apply(&x)).map(|(t, a)| t - a).collect();
    let mut z: Vec<f64> = r.iter().zip(diagonal).map(|(r, d)| r / d).collect();
    let mut p = z.clone();
    let mut rz = dot(&r, &z);
    let enough = *enough.get_or_insert(rz * 1e-10);
    for _ in 0..5000 {
        if rz <= enough {
            break;
        }
        let ap = apply(&p);
        let step = rz / dot(&p, &ap);
        for i in 0..x.len() {
            x[i] += step * p[i];
            r[i] -= step * ap[i];
            z[i] = r[i] / diagonal[i];
        }
        let next = dot(&r, &z);
        for i in 0..x.len() {
            p[i] = z[i] + next / rz * p[i];
        }
        rz = next;
    }
    x
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::tests::{config, street_of};

    fn along(graph: &Graph, height: impl Fn(f64) -> f64) -> Vec<f64> {
        graph.points.iter().map(|p| height(p.metres_to(graph.points[0]))).collect()
    }

    fn steepest(graph: &Graph, heights: &[f32]) -> f32 {
        let slope = |e: &Edge| (heights[e.to as usize] - heights[e.from as usize]).abs() / e.metres;
        graph.edges.iter().map(slope).fold(0.0, f32::max)
    }

    #[test]
    fn a_hill_keeps_its_slope_up_to_its_end() {
        let graph = street_of(200.0);
        let hill = along(&graph, |metres| metres * 0.1);
        let heights = settle(&graph, &hill, &hill, &config());
        assert!(heights.iter().zip(&hill).all(|(h, real)| (*h as f64 - real).abs() < 0.1));
    }

    #[test]
    fn a_bump_in_the_height_file_does_not_make_a_flat_street_steep() {
        let graph = street_of(600.0);
        let bump = along(&graph, |metres| 6.0 * (-((metres - 300.0) / 40.0).powi(2)).exp());
        let raw: Vec<f32> = bump.iter().map(|h| *h as f32).collect();
        assert!(steepest(&graph, &raw) > 0.1);
        assert!(steepest(&graph, &settle(&graph, &bump, &vec![0.0; bump.len()], &config())) < 0.03);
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
