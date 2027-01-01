use crate::{
    config::Config,
    geo::{Grid, Point},
    osm::{Extract, Tags, name},
};
use std::collections::HashMap;

pub struct Edge {
    pub from: u32,
    pub to: u32,
    pub metres: f32,
    pub street: u32,
    /// Extra effort from the surface and from sharing the road with cars.
    pub cost: f32,
    /// `Some(false)` means OpenStreetMap says there is none; `None` means nobody recorded it.
    pub pavement: Option<bool>,
}

pub struct Street {
    pub name: Option<String>,
    /// The name on the street sign, the same on every part of a street, unlike its translations.
    pub sign: Option<String>,
    pub names: Vec<String>,
    pub stairs: bool,
    pub surface: Option<String>,
    surface_cost: f32,
    pavement: Option<bool>,
    pub often_without_pavement: bool,
    /// The line itself is a pavement drawn beside a road.
    drawn_pavement: bool,
}

/// A run of points along one street that is scored and clicked as a whole.
pub struct Piece {
    pub street: u32,
    pub nodes: Vec<u32>,
    pub middle_edge: usize,
}

/// A staircase and what its steps or its length say about its climb.
pub struct Staircase {
    pub edges: std::ops::Range<usize>,
    pub metres: f32,
    pub climb: f32,
    pub error: f32,
    /// 1 when it rises from its first point to its last, -1 when it falls, `None` when nobody recorded it.
    pub up: Option<f32>,
    /// On a bridge or in a tunnel, where the height file says nothing about it.
    pub covered: bool,
}

pub struct Graph {
    pub points: Vec<Point>,
    /// How much the height file can be believed here: 0 inside bridges and tunnels.
    pub ground: Vec<bool>,
    pub edges: Vec<Edge>,
    pub streets: Vec<Street>,
    pub pieces: Vec<Piece>,
    pub stairs: Vec<Staircase>,
    first: Vec<u32>,
    incident: Vec<u32>,
}

fn walkable(tags: &Tags, config: &Config) -> bool {
    let get = |k: &str| tags.get(k).map(String::as_str);
    let refused = |v: Option<&str>| matches!(v, Some("no" | "private"));
    let allowed = matches!(get("foot"), Some("yes" | "designated" | "permissive"));
    if refused(get("foot")) || (refused(get("access")) && !allowed) {
        return false;
    }
    if config.streets.too_rough.iter().any(|(k, v)| get(k) == Some(v)) {
        return false;
    }
    let kind = get("highway").unwrap_or_default().to_string();
    config.streets.walkable.contains(&kind)
        || config.streets.walkable_unless_no_pavement.contains(&kind)
            && (allowed || pavement(tags) != Some(false) && get("motorroad") != Some("yes"))
}

fn pavement(tags: &Tags) -> Option<bool> {
    if matches!(tags.get("highway").map(String::as_str), Some("footway" | "pedestrian" | "steps" | "path")) {
        return Some(true);
    }
    let values: Vec<&str> = ["sidewalk", "sidewalk:both", "sidewalk:left", "sidewalk:right"]
        .iter()
        .filter_map(|k| tags.get(*k).map(String::as_str))
        .collect();
    (!values.is_empty()).then(|| values.iter().any(|v| !matches!(*v, "no" | "none")))
}

fn street(tags: &Tags, config: &Config) -> Street {
    let kind = &tags["highway"];
    let surface = tags.get("surface").cloned();
    let assumed = config.assumed_surface.get(kind).copied().unwrap_or(1.0);
    let mut names: Vec<String> =
        ["name:en", "name", "name:ka", "name:ru", "int_name"].iter().filter_map(|k| tags.get(*k).cloned()).collect();
    names.dedup();
    Street {
        name: name(tags),
        sign: tags.get("name").cloned(),
        names,
        stairs: kind == "steps",
        surface_cost: surface.as_deref().and_then(|s| config.surface_cost(s)).unwrap_or(assumed),
        surface,
        pavement: pavement(tags),
        often_without_pavement: config.cars.often_without.contains(kind),
        drawn_pavement: tags.get("footway").is_some_and(|f| f == "sidewalk"),
    }
}

fn staircase(tags: &Tags, edges: std::ops::Range<usize>, metres: f32, covered: bool, config: &Config) -> Staircase {
    let rules = &config.stairs;
    let counted = tags.get("step_count").and_then(|c| c.parse::<f32>().ok()).map(|steps| steps * rules.riser_m);
    let (climb, error) = match counted.filter(|c| *c > 0.0 && *c <= metres * rules.steepest) {
        Some(climb) => (climb, rules.counted_error),
        None => (metres * rules.climb_per_metre, rules.length_error),
    };
    let up = match tags.get("incline").map(String::as_str) {
        Some("up") => Some(1.0),
        Some("down") => Some(-1.0),
        _ => None,
    };
    Staircase { edges, metres, climb, error: climb * error, up, covered }
}

impl Graph {
    pub fn build(extract: &Extract, config: &Config) -> Graph {
        let ways: Vec<_> = extract.streets.iter().filter(|w| walkable(&w.tags, config)).collect();
        let mut uses: HashMap<i64, u32> = HashMap::new();
        for way in &ways {
            for (i, id) in way.nodes.iter().enumerate() {
                let end = i == 0 || i + 1 == way.nodes.len();
                *uses.entry(*id).or_default() += if end { 2 } else { 1 };
            }
        }

        let mut g = Graph {
            points: vec![],
            ground: vec![],
            edges: vec![],
            streets: vec![],
            pieces: vec![],
            stairs: vec![],
            first: vec![],
            incident: vec![],
        };
        let mut index: HashMap<i64, u32> = HashMap::new();
        for way in ways {
            let raised = ["bridge", "tunnel"].iter().any(|k| way.tags.get(*k).is_some_and(|v| v != "no"));
            let id = g.streets.len() as u32;
            g.streets.push(street(&way.tags, config));
            let whole = way.nodes.iter().all(|n| extract.nodes.contains_key(n));
            for run in way.nodes.split(|n| !extract.nodes.contains_key(n)).filter(|r| r.len() > 1) {
                g.add_run(run, id, raised, extract, &uses, &mut index, config);
            }
            if g.streets[id as usize].stairs && whole {
                let start = g.edges.iter().rposition(|e| e.street != id).map_or(0, |i| i + 1);
                let metres = g.edges[start..].iter().map(|e| e.metres).sum();
                g.stairs.push(staircase(&way.tags, start..g.edges.len(), metres, raised, config));
            }
        }
        g.charge_for_cars(config);
        g.link();
        g
    }

    fn charge_for_cars(&mut self, config: &Config) {
        let rules = &config.cars;
        let mut drawn = Grid::new(rules.beside_m);
        for e in self.edges.iter().filter(|e| self.streets[e.street as usize].drawn_pavement) {
            drawn.add(self.points[e.from as usize].towards(self.points[e.to as usize], 0.5), ());
            drawn.add(self.points[e.to as usize], ());
        }
        for e in &mut self.edges {
            let street = &self.streets[e.street as usize];
            let middle = self.points[e.from as usize].towards(self.points[e.to as usize], 0.5);
            e.pavement = street.pavement.or_else(|| drawn.nearest(middle).map(|_| true));
            e.cost = street.surface_cost
                * match e.pavement {
                    Some(false) => rules.no_pavement,
                    None if street.often_without_pavement => rules.pavement_not_recorded,
                    _ => 1.0,
                };
        }
    }

    fn close(&mut self, street: u32, nodes: Vec<u32>) {
        let edges = nodes.len() - 1;
        self.pieces.push(Piece { street, nodes, middle_edge: self.edges.len() - edges + edges / 2 });
    }

    #[allow(clippy::too_many_arguments)]
    fn add_run(
        &mut self,
        run: &[i64],
        street: u32,
        raised: bool,
        extract: &Extract,
        uses: &HashMap<i64, u32>,
        index: &mut HashMap<i64, u32>,
        config: &Config,
    ) {
        let mut at_node = |g: &mut Graph, id: i64, ground: bool| {
            let i = *index.entry(id).or_insert_with(|| {
                g.points.push(extract.nodes[&id]);
                g.ground.push(false);
                g.points.len() as u32 - 1
            });
            g.ground[i as usize] |= ground;
            i
        };
        let mut from = at_node(self, run[0], true);
        let mut piece = vec![from];
        let mut length = 0.0;
        for (i, pair) in run.windows(2).enumerate() {
            let last = i + 2 == run.len();
            let (a, b) = (extract.nodes[&pair[0]], extract.nodes[&pair[1]]);
            let metres = a.metres_to(b);
            let parts = (metres / config.heights.piece_m).ceil().max(1.0) as usize;
            let step = (metres / parts as f64).max(0.1) as f32;
            for part in 1..=parts {
                if length > 0.0 && length + step > config.streets.longest_piece_m {
                    self.close(street, std::mem::replace(&mut piece, vec![from]));
                    length = 0.0;
                }
                let to = if part == parts {
                    at_node(self, pair[1], !raised || last)
                } else {
                    self.points.push(a.towards(b, part as f64 / parts as f64));
                    self.ground.push(!raised);
                    self.points.len() as u32 - 1
                };
                self.edges.push(Edge { from, to, metres: step, street, cost: 1.0, pavement: None });
                piece.push(to);
                length += step;
                from = to;
            }
            if last || uses[&pair[1]] > 1 {
                self.close(street, std::mem::replace(&mut piece, vec![from]));
                length = 0.0;
            }
        }
    }

    fn link(&mut self) {
        let mut first = vec![0u32; self.points.len() + 1];
        for e in &self.edges {
            first[e.from as usize + 1] += 1;
            first[e.to as usize + 1] += 1;
        }
        for i in 1..first.len() {
            first[i] += first[i - 1];
        }
        let mut next = first.clone();
        let mut incident = vec![0u32; self.edges.len() * 2];
        for (i, e) in self.edges.iter().enumerate() {
            for n in [e.from, e.to] {
                incident[next[n as usize] as usize] = i as u32;
                next[n as usize] += 1;
            }
        }
        (self.first, self.incident) = (first, incident);
    }

    pub fn edges_at(&self, node: u32) -> &[u32] {
        let i = node as usize;
        &self.incident[self.first[i] as usize..self.first[i + 1] as usize]
    }

    /// Edges on branches that lead nowhere: what falls off when loose ends are cut back again and again.
    pub fn dead_ends(&self) -> Vec<bool> {
        let mut dead = vec![false; self.edges.len()];
        let mut left: Vec<usize> = (0..self.points.len()).map(|n| self.edges_at(n as u32).len()).collect();
        let mut loose: Vec<u32> = (0..self.points.len() as u32).filter(|&n| left[n as usize] == 1).collect();
        while let Some(node) = loose.pop() {
            let Some(&e) = self.edges_at(node).iter().find(|&&e| !dead[e as usize]) else { continue };
            dead[e as usize] = true;
            let e = &self.edges[e as usize];
            let next = if e.from == node { e.to } else { e.from };
            left[next as usize] -= 1;
            if left[next as usize] == 1 {
                loose.push(next);
            }
        }
        dead
    }

    /// Nodes in a connected network of at least `size` nodes, so a place never snaps to a stray path.
    pub fn in_large_network(&self, size: usize) -> Vec<bool> {
        let mut group = vec![u32::MAX; self.points.len()];
        let mut sizes = Vec::new();
        for start in 0..self.points.len() as u32 {
            if group[start as usize] != u32::MAX {
                continue;
            }
            let id = sizes.len() as u32;
            let (mut stack, mut count) = (vec![start], 0);
            group[start as usize] = id;
            while let Some(n) = stack.pop() {
                count += 1;
                for &e in self.edges_at(n) {
                    let e = &self.edges[e as usize];
                    let other = if e.from == n { e.to } else { e.from };
                    if group[other as usize] == u32::MAX {
                        group[other as usize] = id;
                        stack.push(other);
                    }
                }
            }
            sizes.push(count);
        }
        group.iter().map(|&g| sizes[g as usize] >= size).collect()
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn config() -> Config {
        Config::read(std::path::Path::new("../config.toml")).unwrap()
    }

    fn tags(pairs: &[(&str, &str)]) -> Tags {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    /// One straight residential street running north from node 0.
    pub fn street_of(metres: f64) -> Graph {
        streets(&[(0.0, 0.0), (metres, 0.0)], &[&[1, 2]])
    }

    /// Residential streets through points given in metres north and east; the first point is number 1.
    fn streets(points: &[(f64, f64)], ways: &[&[i64]]) -> Graph {
        let place = |&(north, east): &(f64, f64)| Point {
            lat: 41.7 + north / crate::geo::METRES_PER_DEGREE,
            lon: 44.8 + east / crate::geo::METRES_PER_DEGREE,
        };
        let way = |nodes: &&[i64]| crate::osm::Way { tags: tags(&[("highway", "residential")]), nodes: nodes.to_vec() };
        let extract = Extract {
            nodes: points.iter().enumerate().map(|(i, p)| (i as i64 + 1, place(p))).collect(),
            streets: ways.iter().map(way).collect(),
            places: vec![],
            addresses: vec![],
            buildings: vec![],
            districts: vec![],
        };
        Graph::build(&extract, &config())
    }

    #[test]
    fn only_branches_that_lead_nowhere_are_dead_ends() {
        let block = [(0.0, 0.0), (0.0, 100.0), (100.0, 0.0), (200.0, 0.0), (300.0, 0.0), (300.0, 50.0)];
        let graph = streets(&block, &[&[1, 2, 3, 1], &[3, 4, 5], &[4, 6]]);
        let branches = graph.edges.iter().zip(graph.dead_ends()).all(|(e, dead)| dead == (e.street > 0));
        assert!(branches);
    }

    #[test]
    fn counted_steps_set_the_climb_unless_they_cannot_fit() {
        let climb = |steps, metres| staircase(&tags(&[("step_count", steps)]), 0..1, metres, false, &config()).climb;
        assert!((climb("50", 20.0) - 8.0).abs() < 1e-3);
        assert!((climb("68", 3.0) - 0.99).abs() < 1e-3);
    }

    #[test]
    fn private_roads_and_mountain_trails_are_left_out() {
        let open = |extra: &[(&str, &str)]| walkable(&tags(&[&[("highway", "path")], extra].concat()), &config());
        assert!(open(&[]) && open(&[("sac_scale", "hiking")]) && open(&[("access", "private"), ("foot", "yes")]));
        let trunk = |extra: &[(&str, &str)]| walkable(&tags(&[&[("highway", "trunk")], extra].concat()), &config());
        assert!(trunk(&[]) && !trunk(&[("sidewalk", "no")]) && !trunk(&[("motorroad", "yes")]));
        assert!(!open(&[("sac_scale", "mountain_hiking")]) && !open(&[("access", "private")]) && !open(&[("foot", "no")]));
    }
}
