mod config;
mod effort;
mod geo;
mod graph;
mod heights;
mod osm;
mod routes;
mod score;
mod tiles;
mod trips;

use anyhow::{Context, Result};
use config::Config;
use geo::{Grid, Point};
use graph::{Graph, Piece};
use osm::Extract;
use rayon::prelude::*;
use routes::Routes;
use score::{Score, score, steepness};
use serde_json::json;
use std::{collections::HashMap, fs, io, path::Path, time::Instant};
use tiles::{GeomType, Shape, Value};
use trips::Trip;

fn main() -> Result<()> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().context("project folder")?;
    let config = Config::read(&root.join("config.toml"))?;
    let (data, out) = (root.join("data"), root.join("app/public/map"));
    fs::create_dir_all(&data)?;
    fs::create_dir_all(&out)?;

    let bbox = config.padded_bbox();
    let streets = data.join(config.data.streets_url.rsplit('/').next().context("streets_url")?);
    download(&config.data.streets_url, &streets)?;
    for (lat, lon) in heights::tiles_for(bbox) {
        let (band, tile) = heights::tile_name(lat, lon);
        let url = config.data.heights_url.replace("{band}", &band).replace("{tile}", &tile);
        download(&url, &data.join(format!("{tile}.hgt.gz")))?;
    }

    let clock = Instant::now();
    let done = |what: &str| println!("{:>6.1} s  {what}", clock.elapsed().as_secs_f32());
    let mut extract = osm::read(&streets, &config)?;
    done(&format!("read {} streets, {} places, {} buildings", extract.streets.len(), extract.places.len(), extract.buildings.len()));
    let graph = Graph::build(&extract, &config);
    done(&format!("built a network of {} points, {} stairs with a known climb", graph.points.len(), graph.stairs.len()));
    let files = heights::HeightFiles::read(&data, bbox)?;
    let heights = heights::along_streets(&graph, &files, &config);
    done("settled the heights");
    let joined = graph.in_large_network(config.streets.smallest_network);
    let mut near = Grid::new(config.streets.snap_m);
    for (i, point) in graph.points.iter().enumerate().filter(|(i, _)| joined[*i]) {
        near.add(*point, i as u32);
    }
    name_lively_spots(&mut extract, &graph, &config);
    let mut trips = trips::to_all(&graph, &near, &heights, &extract.places, &config);
    let routes = routes::Routes::new(&graph);
    routes.write(&out.join("routes.pmtiles"), &graph, &heights, &trips)?;
    trips::ride_when_easier(&mut trips, &config);
    done("found the easiest trips");

    let scores: Vec<Option<Score>> =
        joined.par_iter().enumerate().map(|(n, joined)| joined.then(|| score(&from(&trips, n), &config))).collect();
    let mut shapes = pieces(&graph, &heights, &trips, &scores, &extract, &routes, &config);
    let homes = homes(&near, &heights, &files, &trips, &extract, &routes, &config);
    done(&format!("scored {} buildings", homes.len()));
    let areas = areas(&homes, &extract, &config);
    shapes.extend(homes.into_iter().flat_map(|h| [h.dot, h.outline]));
    let layers = ["dots", "homes", "streets"].map(|id| json!({ "id": id, "fields": {} }));
    let layers = json!({ "vector_layers": layers });
    let count = tiles::write(&out.join("walk.pmtiles"), &shapes, config.region.bbox, layers.to_string())?;
    done(&format!("wrote {count} tiles with {} shapes", shapes.len()));

    let about = json!({
        "region": config.region.name, "bbox": config.region.bbox,
        "longestRoundTrip": config.walking.longest_round_trip,
        "destinations": config.destinations, "classes": config.classes,
        "areas": areas, "skyline": skyline(&files, &config),
    });
    fs::write(out.join("about.json"), about.to_string())?;
    fs::write(out.join("search.json"), search(&graph, &extract, &config).to_string())?;
    summary(&graph, &scores, &config);
    Ok(())
}

fn download(url: &str, to: &Path) -> Result<()> {
    if to.exists() {
        return Ok(());
    }
    println!("downloading {url}");
    let partial = to.with_extension("partial");
    let mut body = ureq::get(url).call()?.into_body().into_reader();
    io::copy(&mut body, &mut fs::File::create(&partial)?)?;
    Ok(fs::rename(partial, to)?)
}

/// A lively spot is known by its street, since no single café there is the destination.
fn name_lively_spots(extract: &mut Extract, graph: &Graph, config: &Config) {
    let mut named = Grid::new(config.streets.snap_m);
    for e in &graph.edges {
        if let Some(name) = &graph.streets[e.street as usize].name {
            named.add(graph.points[e.from as usize], name);
        }
    }
    for place in extract.places.iter_mut().filter(|p| p.name.is_none() && config.destinations[p.destination].lively.is_some()) {
        place.name = named.nearest(place.at).map(|(name, _)| name.clone());
    }
}

/// The trips to every destination from one point of the network.
fn from(trips: &[Vec<Option<Trip>>], node: usize) -> Vec<Option<Trip>> {
    trips.iter().map(|t| t[node]).collect()
}

/// Rounded down, so that a value never crosses into the next class.
fn hardness(value: f32) -> (String, Value) {
    ("h".into(), Value::Whole((value * 100.0) as i64))
}

fn tenths(minutes: f32) -> Value {
    Value::Whole((minutes * 10.0).round() as i64)
}

fn pieces(
    graph: &Graph,
    heights: &[f32],
    trips: &[Vec<Option<Trip>>],
    scores: &[Option<Score>],
    extract: &Extract,
    routes: &Routes,
    config: &Config,
) -> Vec<Shape> {
    let mut shapes = Vec::new();
    for Piece { street, nodes, middle_edge } in &graph.pieces {
        let middle = nodes[nodes.len() / 2];
        // Streets cut off from the city are drawn without a score.
        let score = scores[middle as usize];
        if !graph.points[middle as usize].inside(config.region.bbox) {
            continue;
        }
        let street = &graph.streets[*street as usize];
        let points: Vec<Point> = nodes.iter().map(|&n| graph.points[n as usize]).collect();
        let metres: f64 = points.windows(2).map(|p| p[0].metres_to(p[1])).sum();
        let climb: f32 = nodes.windows(2).map(|n| (heights[n[1] as usize] - heights[n[0] as usize]).abs()).sum();
        let slope = (climb as f64 / metres.max(1.0) * 100.0).round();
        let steep = Value::Whole(steepness(slope as f32, street.stairs, &config.classes) as i64);
        let mut values = score.map_or(vec![], |s| explain(s, &from(trips, middle as usize), extract, config));
        let mut add = |key: String, value: Value| values.push((key, value));
        add("slope".into(), Value::Whole(slope as i64));
        add("steep".into(), steep);
        add("node".into(), routes.id(middle));
        if let Some(name) = &street.name {
            add("name".into(), Value::Text(name.clone()));
        }
        if street.stairs {
            add("stairs".into(), Value::Flag(true));
        }
        if let Some(surface) = &street.surface {
            add("surface".into(), Value::Text(surface.replace(['_', ':'], " ")));
        }
        match graph.edges[*middle_edge].pavement {
            Some(pavement) => add("pavement".into(), Value::Flag(pavement)),
            None if street.often_without_pavement => add("cars".into(), Value::Flag(true)),
            None => {}
        }
        shapes.push(Shape { layer: "streets", zooms: 14..=14, geometry: GeomType::Linestring, points, values });
    }
    shapes
}

/// Everything the app needs to explain a score.
fn explain(score: Score, trips: &[Option<Trip>], extract: &Extract, config: &Config) -> Vec<(String, Value)> {
    let mut values = vec![hardness(score.hardness), ("m".into(), tenths(score.minutes))];
    for (destination, trip) in config.destinations.iter().zip(trips) {
        let Some(trip) = trip else { continue };
        let place = &extract.places[trip.place as usize];
        let mut add = |part: &str, value: Value| values.push((format!("{}_{part}", destination.key), value));
        add("metres", Value::Whole(trip.metres.round() as i64));
        add("there", tenths(trip.there));
        add("back", tenths(trip.back));
        add("up_there", Value::Whole(trip.climb_there.round() as i64));
        add("up_back", Value::Whole(trip.climb_back.round() as i64));
        add("lon", Value::Whole((place.at.lon * 1e6).round() as i64));
        add("lat", Value::Whole((place.at.lat * 1e6).round() as i64));
        if let Some(name) = &place.name {
            add("name", Value::Text(name.clone()));
        }
        if config.destinations[place.destination].key != destination.key {
            add("ride", Value::Flag(true));
        }
        if trip.either {
            add("either", Value::Flag(true));
        }
    }
    values
}

struct Home {
    at: Point,
    hardness: f32,
    /// Stands for the house while the map is too small to show its outline.
    dot: Shape,
    outline: Shape,
}

/// Every building, scored from its door: the street's trips plus the way up or down to the house.
fn homes(
    near: &Grid<u32>,
    heights: &[f32],
    files: &heights::HeightFiles,
    trips: &[Vec<Option<Trip>>],
    extract: &Extract,
    routes: &Routes,
    config: &Config,
) -> Vec<Home> {
    let inside = extract.buildings.par_iter().filter(|b| b.centre.inside(config.region.bbox));
    inside
        .filter_map(|building| {
            let (node, metres) = near.nearest(building.centre)?;
            let metres = metres.max(1.0) as f32;
            let climb = files.at(building.centre) as f32 - heights[node as usize];
            let trips: Vec<_> = from(trips, node as usize)
                .into_iter()
                .map(|t| t.map(|t| t.longer(&config.walking, metres, climb, config.homes.path_surface)))
                .collect();
            let score = score(&trips, config);
            let mut values = explain(score, &trips, extract, config);
            values.push(("node".into(), routes.id(node)));
            values.push(("door_metres".into(), Value::Whole(metres.round() as i64)));
            values.push(("door_up".into(), Value::Whole(climb.round() as i64)));
            if let Some(address) = &building.address {
                values.push(("name".into(), Value::Text(address.clone())));
            }
            let points = building.outline[..building.outline.len() - 1].to_vec();
            let radius = (geo::square_metres(&points) / std::f64::consts::PI).sqrt();
            Some(Home {
                at: building.centre,
                hardness: score.hardness,
                dot: Shape {
                    layer: "dots",
                    zooms: 10..=13,
                    geometry: GeomType::Point,
                    points: vec![building.centre],
                    values: vec![hardness(score.hardness), ("r".into(), Value::Whole(radius.round() as i64))],
                },
                outline: Shape { layer: "homes", zooms: 14..=14, geometry: GeomType::Polygon, points, values },
            })
        })
        .collect()
}

/// The share of homes in each class around the middle of a neighbourhood, the easiest neighbourhood first.
fn areas(homes: &[Home], extract: &Extract, config: &Config) -> Vec<serde_json::Value> {
    let mut areas: Vec<_> = config
        .region
        .areas
        .iter()
        .filter_map(|name| {
            let middles: Vec<Point> = extract.districts.iter().filter(|(n, _)| n == name).map(|(_, at)| *at).collect();
            let near = homes.iter().filter(|h| middles.iter().any(|m| m.metres_to(h.at) <= config.region.area_reach_m));
            let near: Vec<f32> = near.map(|h| h.hardness).collect();
            let mut shares = vec![0.0; config.classes.len()];
            for hardness in &near {
                shares[*hardness as usize] += 1.0 / near.len() as f32;
            }
            let at = middles.first()?;
            Some((near.iter().sum::<f32>() / near.len() as f32, json!({ "name": name, "at": [at.lon, at.lat], "shares": shares })))
        })
        .collect();
    areas.sort_by(|a, b| a.0.total_cmp(&b.0));
    areas.into_iter().map(|(_, area)| area).collect()
}

/// Heights along the cross-section of the city, and where its named points stand on it, from 0 to 1.
fn skyline(files: &heights::HeightFiles, config: &Config) -> serde_json::Value {
    const SAMPLES: usize = 160;
    let points: Vec<Point> = config.region.skyline.iter().map(|l| Point { lon: l.at[0], lat: l.at[1] }).collect();
    let mut along = vec![0.0];
    for pair in points.windows(2) {
        along.push(along[along.len() - 1] + pair[0].metres_to(pair[1]));
    }
    let whole = along[along.len() - 1];
    let heights: Vec<f64> = (0..SAMPLES)
        .map(|i| {
            let metres = whole * i as f64 / (SAMPLES - 1) as f64;
            let leg = along.windows(2).position(|a| metres <= a[1]).unwrap_or(points.len() - 2);
            let share = (metres - along[leg]) / (along[leg + 1] - along[leg]);
            files.around(points[leg].towards(points[leg + 1], share), config.heights.smooth_over_m).round()
        })
        .collect();
    let names: Vec<_> = config.region.skyline.iter().zip(&along).filter_map(|(l, m)| Some(json!([l.name.as_ref()?, m / whole]))).collect();
    json!({ "metres": whole.round(), "heights": heights, "names": names })
}

/// How many pieces of a street carry each set of its names.
type Spellings<'a> = HashMap<&'a [String], usize>;

struct Entry<'a> {
    names: Vec<String>,
    points: Vec<Point>,
    drawn: bool,
    houses: Vec<(&'a String, Point)>,
}

impl Entry<'_> {
    /// The point of the street closest to its middle.
    fn at(&self) -> Point {
        let count = self.points.len() as f64;
        let centre = Point {
            lat: self.points.iter().map(|p| p.lat).sum::<f64>() / count,
            lon: self.points.iter().map(|p| p.lon).sum::<f64>() / count,
        };
        nearest(&self.points, centre).1
    }
}

fn nearest(points: &[Point], to: Point) -> (f64, Point) {
    points.iter().map(|p| (p.metres_to(to), *p)).min_by(|a, b| a.0.total_cmp(&b.0)).expect("a point")
}

/// Splits points into groups that lie further than `reach` metres from each other.
fn groups<T>(mut left: Vec<T>, at: impl Fn(&T) -> Point, reach: f64) -> Vec<Vec<T>> {
    let mut groups = Vec::new();
    while let Some(first) = left.pop() {
        let mut group = vec![first];
        let mut next = 0;
        while next < group.len() {
            let from = at(&group[next]);
            let (near, far): (Vec<T>, Vec<T>) = left.into_iter().partition(|p| at(p).metres_to(from) <= reach);
            group.extend(near);
            left = far;
            next += 1;
        }
        groups.push(group);
    }
    groups
}

/// Street and house lookup for the app: every spelling of a street name, one position for each street,
/// and the district when several streets share the name.
fn search(graph: &Graph, extract: &Extract, config: &Config) -> serde_json::Value {
    let reach = config.search.same_street_within_m;
    let mut streets: HashMap<&String, (Spellings, Vec<Point>)> = HashMap::new();
    for Piece { street, nodes, .. } in &graph.pieces {
        let street = &graph.streets[*street as usize];
        let middle = graph.points[nodes[nodes.len() / 2] as usize];
        if let Some(sign) = street.sign.as_ref().or(street.names.first()).filter(|_| middle.inside(config.region.bbox)) {
            let (spellings, points) = streets.entry(sign).or_default();
            *spellings.entry(street.names.as_slice()).or_default() += 1;
            points.push(middle);
        }
    }
    let mut entries: Vec<Entry> = Vec::new();
    for (spellings, points) in streets.into_values() {
        let mut spellings: Vec<_> = spellings.into_iter().collect();
        spellings.sort_by(|a, b| (b.1, a.0).cmp(&(a.1, b.0)));
        let mut names: Vec<String> = Vec::new();
        for name in spellings.iter().flat_map(|(names, _)| *names) {
            if !names.contains(name) {
                names.push(name.clone());
            }
        }
        for points in groups(points, |p| *p, reach) {
            entries.push(Entry { names: names.clone(), points, drawn: true, houses: vec![] });
        }
    }

    let mut by_name: HashMap<&String, Vec<usize>> = HashMap::new();
    let spelled: Vec<_> = entries.iter().map(|e| e.names.clone()).collect();
    for (i, names) in spelled.iter().enumerate() {
        for name in names {
            by_name.entry(name).or_default().push(i);
        }
    }
    let mut elsewhere: HashMap<&String, Vec<(&String, Point)>> = HashMap::new();
    for house in extract.addresses.iter().filter(|a| a.at.inside(config.region.bbox)) {
        let closest = by_name
            .get(&house.street)
            .into_iter()
            .flatten()
            .map(|&i| (nearest(&entries[i].points, house.at).0, i))
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .filter(|(metres, _)| *metres <= reach);
        match closest {
            Some((_, i)) => entries[i].houses.push((&house.number, house.at)),
            None => elsewhere.entry(&house.street).or_default().push((&house.number, house.at)),
        }
    }
    for (street, houses) in elsewhere {
        for houses in groups(houses, |h| h.1, reach) {
            let points = houses.iter().map(|h| h.1).collect();
            entries.push(Entry { names: vec![street.clone()], points, drawn: false, houses });
        }
    }
    let size = |e: &Entry| if e.drawn { e.points.len() } else { 0 };
    entries.sort_by(|a, b| {
        let place = |e: &Entry| (e.at().lon, e.at().lat);
        size(b).cmp(&size(a)).then_with(|| a.names.cmp(&b.names)).then_with(|| place(a).partial_cmp(&place(b)).expect("numbers"))
    });

    let mut shared: HashMap<&String, usize> = HashMap::new();
    for entry in &entries {
        *shared.entry(&entry.names[0]).or_default() += 1;
    }
    let district = |at: Point| extract.districts.iter().min_by(|a, b| a.1.metres_to(at).total_cmp(&b.1.metres_to(at)));
    let round = |v: f64| (v * 1e5).round() / 1e5;
    entries
        .iter()
        .map(|e| {
            let at = e.at();
            let houses: Vec<_> = e.houses.iter().map(|(n, p)| (n, round(p.lon), round(p.lat))).collect();
            let near = district(at).filter(|_| shared[&e.names[0]] > 1).map(|(name, _)| name);
            json!([e.names, round(at.lon), round(at.lat), houses, near])
        })
        .collect()
}

fn summary(graph: &Graph, scores: &[Option<Score>], config: &Config) {
    let mut metres = vec![0.0; config.classes.len()];
    for e in &graph.edges {
        if let Some(score) = scores[e.from as usize].filter(|_| graph.points[e.from as usize].inside(config.region.bbox)) {
            metres[score.hardness as usize] += e.metres;
        }
    }
    let total: f32 = metres.iter().sum();
    println!("{:.0} km of walkable streets", total / 1000.0);
    for (class, m) in config.classes.iter().zip(metres) {
        println!("  {:<10} {:>4.0} %", class.label, 100.0 * m / total);
    }
}
