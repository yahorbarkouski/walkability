use crate::geo::Point;
use anyhow::Result;
pub use mvt::GeomType;
use mvt::{GeomEncoder, Tile};
use pmtiles::{PmTilesWriter, TileCoord, TileId, TileType};
use rayon::prelude::*;
use std::{collections::BTreeMap, fs::File, ops::RangeInclusive, path::Path};

const EXTENT: u32 = 4096;
const BUFFER: f64 = 0.03; // share of a tile drawn past its edge, so lines meet cleanly

#[derive(Clone)]
pub enum Value {
    Text(String),
    Whole(i64),
    Flag(bool),
}

pub struct Shape {
    pub layer: &'static str,
    pub zooms: RangeInclusive<u8>,
    pub geometry: GeomType,
    pub points: Vec<Point>,
    pub values: Vec<(String, Value)>,
}

pub fn write(path: &Path, shapes: &[Shape], bbox: [f64; 4], metadata: String) -> Result<usize> {
    let mercator: Vec<Vec<(f64, f64)>> =
        shapes.par_iter().map(|s| s.points.iter().map(|p| p.mercator()).collect()).collect();
    let zooms = shapes.iter().flat_map(|s| s.zooms.clone());
    let (low, high) = (zooms.clone().min().unwrap_or(0), zooms.max().unwrap_or(0));

    let mut tiles: BTreeMap<u64, (TileCoord, Vec<u32>)> = BTreeMap::new();
    for (i, shape) in shapes.iter().enumerate() {
        let points = &mercator[i];
        let range = |pick: fn(&(f64, f64)) -> f64| {
            points.iter().map(pick).fold((f64::MAX, f64::MIN), |(lo, hi), v| (lo.min(v), hi.max(v)))
        };
        let ((x0, x1), (y0, y1)) = (range(|p| p.0), range(|p| p.1));
        for z in shape.zooms.clone() {
            let side = f64::from(1u32 << z);
            let span = |lo: f64, hi: f64| (lo * side - BUFFER).floor() as u32..=(hi * side + BUFFER).floor() as u32;
            for x in span(x0, x1) {
                for y in span(y0, y1) {
                    let coord = TileCoord::new(z, x, y)?;
                    tiles.entry(TileId::from(coord).value()).or_insert((coord, vec![])).1.push(i as u32);
                }
            }
        }
    }

    let tiles: Vec<_> = tiles.into_values().collect();
    let encoded: Vec<Vec<u8>> =
        tiles.par_iter().map(|(coord, inside)| encode(*coord, inside, shapes, &mercator)).collect::<Result<_>>()?;
    let [w, s, e, n] = bbox;
    let mut out = PmTilesWriter::new(TileType::Mvt)
        .min_zoom(low)
        .max_zoom(high)
        .bounds(w, s, e, n)
        .metadata(metadata)
        .create(File::create(path)?)?;
    for ((coord, _), bytes) in tiles.iter().zip(&encoded) {
        out.add_tile(*coord, bytes)?;
    }
    out.finalize()?;
    Ok(tiles.len())
}

fn encode(coord: TileCoord, inside: &[u32], shapes: &[Shape], mercator: &[Vec<(f64, f64)>]) -> Result<Vec<u8>> {
    let side = f64::from(1u32 << coord.z());
    let place = |v: f64, tile: u32| ((v * side - f64::from(tile)) * f64::from(EXTENT)).round();
    let mut tile = Tile::new(EXTENT);
    let mut layers: Vec<&'static str> = inside.iter().map(|&i| shapes[i as usize].layer).collect();
    layers.sort_unstable();
    layers.dedup();
    for name in layers {
        let mut layer = tile.create_layer(name);
        for &i in inside.iter().filter(|&&i| shapes[i as usize].layer == name) {
            let shape = &shapes[i as usize];
            let mut geometry = GeomEncoder::new(shape.geometry);
            for (x, y) in &mercator[i as usize] {
                geometry.add_point(place(*x, coord.x()), place(*y, coord.y()))?;
            }
            let mut feature = layer.into_feature(geometry.encode()?);
            for (key, value) in &shape.values {
                match value {
                    Value::Text(v) => feature.add_tag_string(key, v),
                    Value::Whole(v) => feature.add_tag_sint(key, *v),
                    Value::Flag(v) => feature.add_tag_bool(key, *v),
                }
            }
            layer = feature.into_layer();
        }
        tile.add_layer(layer)?;
    }
    Ok(tile.to_bytes()?)
}
