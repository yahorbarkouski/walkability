use crate::{config::Config, geo::Point};
use anyhow::Result;
use osmpbf::{BlobDecode, BlobReader, Element};
use rayon::prelude::*;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

pub type Tags = HashMap<String, String>;

pub struct Way {
    pub tags: Tags,
    pub nodes: Vec<i64>,
}

pub struct Place {
    pub destination: usize,
    pub name: Option<String>,
    pub at: Point,
}

pub struct Address {
    pub street: String,
    pub number: String,
    pub at: Point,
}

pub struct Building {
    pub outline: Vec<Point>,
    pub centre: Point,
    pub address: Option<String>,
}

pub struct District {
    pub name: String,
    pub kind: String,
    pub at: Point,
}

pub struct Extract {
    pub nodes: HashMap<i64, Point>,
    pub streets: Vec<Way>,
    pub places: Vec<Place>,
    pub addresses: Vec<Address>,
    pub buildings: Vec<Building>,
    pub districts: Vec<District>,
}

#[derive(Default)]
struct Chunk {
    nodes: Vec<(i64, Point)>,
    tagged_nodes: Vec<(Tags, Point)>,
    ways: Vec<Way>,
}

/// The name to show: Latin script when OpenStreetMap has one.
pub fn name(tags: &Tags) -> Option<String> {
    ["name:en", "int_name", "name"].iter().find_map(|k| tags.get(*k)).cloned()
}

pub fn read(path: &Path, config: &Config) -> Result<Extract> {
    let bbox = config.padded_bbox();
    let wanted: HashSet<&str> = config
        .destinations
        .iter()
        .flat_map(|d| d.tags.iter().chain(d.lively.iter().flat_map(|l| &l.tags)).map(|(k, _)| k.as_str()))
        .chain(["highway", "building", "addr:housenumber", "place"])
        .collect();
    let keep = |tags: &Tags| tags.keys().any(|k| wanted.contains(k.as_str()));
    let owned = |(k, v): (&str, &str)| (k.to_string(), v.to_string());

    let mut chunks: Vec<(usize, Chunk)> = BlobReader::from_path(path)?
        .enumerate()
        .par_bridge()
        .map(|(place, blob)| -> Result<_> {
            let mut chunk = Chunk::default();
            if let BlobDecode::OsmData(block) = blob?.decode()? {
                let mut node = |id, at: Point, tags: Tags| {
                    if at.inside(bbox) {
                        chunk.nodes.push((id, at));
                        if keep(&tags) {
                            chunk.tagged_nodes.push((tags, at));
                        }
                    }
                };
                let mut ways = Vec::new();
                block.for_each_element(|element| match element {
                    Element::DenseNode(n) => node(n.id(), Point { lat: n.lat(), lon: n.lon() }, n.tags().map(owned).collect()),
                    Element::Node(n) => node(n.id(), Point { lat: n.lat(), lon: n.lon() }, n.tags().map(owned).collect()),
                    Element::Way(w) => {
                        let tags: Tags = w.tags().map(owned).collect();
                        if keep(&tags) {
                            ways.push(Way { tags, nodes: w.refs().collect() });
                        }
                    }
                    Element::Relation(_) => {}
                });
                chunk.ways = ways;
            }
            Ok((place, chunk))
        })
        .collect::<Result<_>>()?;
    // They arrive in any order, and every build must give the same map.
    chunks.sort_by_key(|(place, _)| *place);

    let mut nodes = HashMap::with_capacity(chunks.iter().map(|(_, c)| c.nodes.len()).sum());
    let mut tagged = Vec::new();
    let mut ways = Vec::new();
    for (_, chunk) in chunks {
        nodes.extend(chunk.nodes);
        tagged.extend(chunk.tagged_nodes);
        ways.extend(chunk.ways);
    }
    ways.retain(|w: &Way| w.nodes.iter().any(|n| nodes.contains_key(n)));

    let (mut streets, mut places, mut addresses) = (Vec::new(), Vec::new(), Vec::new());
    let mut buildings = Vec::new();
    let mut crowds: Vec<Vec<Point>> = vec![vec![]; config.destinations.len()];
    let mut spot = |tags: &Tags, at: Point| {
        let any = |wanted: &[(String, String)]| wanted.iter().any(|(k, v)| tags.get(k) == Some(v));
        for (destination, d) in config.destinations.iter().enumerate() {
            if any(&d.tags) {
                places.push(Place { destination, name: name(tags), at });
            }
            if d.lively.as_ref().is_some_and(|l| any(&l.tags)) {
                crowds[destination].push(at);
            }
        }
        let street = tags.get("addr:street:en").or(tags.get("addr:street"));
        if let (Some(street), Some(number)) = (street, tags.get("addr:housenumber")) {
            addresses.push(Address { street: street.clone(), number: number.clone(), at });
        }
    };
    for (tags, at) in &tagged {
        spot(tags, *at);
    }
    let districts = tagged
        .iter()
        .filter_map(|(tags, at)| Some(District { name: name(tags)?, kind: tags.get("place")?.clone(), at: *at }))
        .filter(|d| config.search.districts.contains(&d.kind))
        .collect();
    for way in ways {
        let points: Vec<Point> = way.nodes.iter().filter_map(|n| nodes.get(n)).copied().collect();
        let count = points.len() as f64;
        let centre = Point {
            lat: points.iter().map(|p| p.lat).sum::<f64>() / count,
            lon: points.iter().map(|p| p.lon).sum::<f64>() / count,
        };
        spot(&way.tags, centre);
        if way.tags.contains_key("highway") {
            streets.push(way);
        } else if way.tags.get("building").is_some_and(|b| !config.homes.not_homes.contains(b)) && points.len() > 3 {
            let address = ["addr:street:en", "addr:street"].iter().find_map(|k| way.tags.get(*k));
            let address = address.zip(way.tags.get("addr:housenumber")).map(|(street, number)| format!("{street} {number}"));
            buildings.push(Building { outline: points, centre, address });
        }
    }
    for (destination, crowd) in crowds.iter().enumerate() {
        let Some(lively) = &config.destinations[destination].lively else { continue };
        let around = |at: Point| crowd.iter().filter(|p| p.metres_to(at) <= lively.within_m).count();
        places.extend(crowd.iter().filter(|p| around(**p) >= lively.at_least).map(|&at| Place { destination, name: None, at }));
    }
    Ok(Extract { nodes, streets, places, addresses, buildings, districts })
}
