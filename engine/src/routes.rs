use crate::{geo::Point, graph::Graph, tiles::Value, trips::Trip};
use anyhow::Result;
use pmtiles::{Compression, PmTilesWriter, TileCoord, TileId, TileType};
use rayon::prelude::*;
use std::{collections::BTreeMap, fs::File, path::Path};

pub const ZOOM: u8 = 14;
const NOWHERE: u32 = u32::MAX;
const INDEX_BITS: u32 = 24;

/// Lets the app follow the easiest walk from any point of the network, loading only the tiles that the walk crosses.
///
/// Each tile lists its points as columns of little-endian numbers: how many there are, then for every destination the
/// next point of each (`u32`), then all x and y within the tile and heights in decimetres (`u16`), then one byte per
/// point whose bits say for which destinations the next stretch is a staircase. A next point is its place in the list
/// of its tile, and above that two bits each for the tile's column and row, seen from this tile: 0 before, 1 same, 2 after.
pub struct Routes {
    tiles: BTreeMap<u64, (TileCoord, Vec<u32>)>,
    /// Tile and place in its list, for every point.
    places: Vec<(u32, u32, u32)>,
}

impl Routes {
    pub fn new(graph: &Graph) -> Self {
        let mut tiles: BTreeMap<u64, (TileCoord, Vec<u32>)> = BTreeMap::new();
        let places = graph.points.iter().enumerate().map(|(node, point)| {
            let (x, y) = within(*point);
            let coord = TileCoord::new(ZOOM, x as u32, y as u32).expect("a tile of the world");
            let (_, nodes) = tiles.entry(TileId::from(coord).value()).or_insert((coord, vec![]));
            nodes.push(node as u32);
            (coord.x(), coord.y(), nodes.len() as u32 - 1)
        });
        let places = places.collect();
        Routes { tiles, places }
    }

    /// One number for a point that the app can take apart: column, row and place in the list.
    pub fn number(&self, node: u32) -> i64 {
        let (x, y, index) = self.places[node as usize];
        ((i64::from(x) << ZOOM | i64::from(y)) << 20) | i64::from(index)
    }

    pub fn id(&self, node: u32) -> Value {
        Value::Whole(self.number(node))
    }

    fn next(&self, node: u32, next: u32) -> u32 {
        let ((x, y, _), (to_x, to_y, index)) = (self.places[node as usize], self.places[next as usize]);
        (to_y + 1 - y) << (INDEX_BITS + 2) | (to_x + 1 - x) << INDEX_BITS | index
    }

    pub fn write(&self, path: &Path, graph: &Graph, heights: &[f32], trips: &[Vec<Option<Trip>>]) -> Result<()> {
        let encoded: Vec<Vec<u8>> = self.tiles.par_iter().map(|(_, (_, nodes))| self.encode(nodes, graph, heights, trips)).collect();
        let mut out = PmTilesWriter::new(TileType::Unknown)
            .tile_compression(Compression::Gzip)
            .min_zoom(ZOOM)
            .max_zoom(ZOOM)
            .create(File::create(path)?)?;
        for ((coord, _), bytes) in self.tiles.values().zip(&encoded) {
            out.add_tile(*coord, bytes)?;
        }
        Ok(out.finalize()?)
    }

    fn encode(&self, nodes: &[u32], graph: &Graph, heights: &[f32], trips: &[Vec<Option<Trip>>]) -> Vec<u8> {
        let mut bytes = (nodes.len() as u32).to_le_bytes().to_vec();
        for trips in trips {
            for &node in nodes {
                let next = trips[node as usize].map_or(NOWHERE, |t| self.next(node, t.next));
                bytes.extend(next.to_le_bytes());
            }
        }
        let share = |v: f64| (v.fract() * 65536.0) as u16;
        bytes.extend(nodes.iter().flat_map(|&n| share(within(graph.points[n as usize]).0).to_le_bytes()));
        bytes.extend(nodes.iter().flat_map(|&n| share(within(graph.points[n as usize]).1).to_le_bytes()));
        bytes.extend(nodes.iter().flat_map(|&n| ((heights[n as usize] * 10.0).round() as u16).to_le_bytes()));
        bytes.extend(nodes.iter().map(|&n| {
            let climbs = |t: &Vec<Option<Trip>>| t[n as usize].is_some_and(|t| t.stairs);
            trips.iter().enumerate().map(|(i, t)| u8::from(climbs(t)) << i).sum::<u8>()
        }));
        bytes
    }
}

/// Position counted in tiles from the corner of the world.
fn within(point: Point) -> (f64, f64) {
    let (x, y) = point.mercator();
    let side = f64::from(1u32 << ZOOM);
    (x * side, y * side)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::tests::street_of;

    #[test]
    fn a_next_point_is_named_from_the_tile_of_the_point_before_it() {
        let graph = street_of(3000.0);
        let routes = Routes::new(&graph);
        assert!(routes.tiles.len() > 1, "the street crosses into another tile");
        for node in 1..graph.points.len() as u32 {
            let packed = routes.next(node, node - 1);
            let (x, y, _) = routes.places[node as usize];
            let tile = (x + (packed >> INDEX_BITS & 3) - 1, y + (packed >> (INDEX_BITS + 2) & 3) - 1);
            let index = packed & ((1 << INDEX_BITS) - 1);
            assert_eq!((tile.0, tile.1, index), routes.places[node as usize - 1]);
        }
    }
}
