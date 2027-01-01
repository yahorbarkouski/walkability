use anyhow::{Context, Result};
use serde::Deserialize;
use std::{collections::BTreeMap, path::Path};

#[derive(Deserialize)]
pub struct Config {
    pub city: City,
    pub region: Region,
    pub data: Data,
    pub walking: Walking,
    pub surface: Vec<Surface>,
    pub assumed_surface: BTreeMap<String, f32>,
    pub cars: Cars,
    pub homes: Homes,
    pub stairs: Stairs,
    pub heights: Heights,
    pub streets: Streets,
    pub search: Search,
    pub destinations: Vec<Destination>,
    pub classes: Vec<Class>,
}

#[derive(Deserialize)]
pub struct City {
    pub name: String,
    pub bbox: [f64; 4],
    pub streets_url: String,
    /// Neighbourhoods to compare, by their name in OpenStreetMap. Left out, the busiest ones are picked.
    pub areas: Option<Vec<String>>,
    /// The part to show first. Left out, it is the middle part with most of the places.
    pub start: Option<[f64; 4]>,
}

#[derive(Deserialize)]
pub struct Region {
    pub margin_m: f64,
    pub front_city: String,
    pub areas: usize,
    pub area_kinds: Vec<String>,
    pub area_places: usize,
    pub area_reach_m: f64,
    pub start_share: f64,
    pub relief_m: f64,
}

#[derive(Deserialize)]
pub struct Data {
    pub heights_url: String,
}

#[derive(Deserialize)]
pub struct Walking {
    pub flat_metres_per_minute: f32,
    pub slope_energy: Vec<f32>,
    pub steepest_slope: f32,
    pub longest_round_trip: f32,
}

#[derive(Deserialize)]
pub struct Surface {
    pub cost: f32,
    pub names: Vec<String>,
}

#[derive(Deserialize)]
pub struct Cars {
    pub no_pavement: f32,
    pub pavement_not_recorded: f32,
    pub often_without: Vec<String>,
    pub beside_m: f64,
}

#[derive(Deserialize)]
pub struct Homes {
    pub not_homes: Vec<String>,
    pub path_surface: f32,
    pub floor_m: f64,
    pub small_m2: f64,
    pub small_floors: f64,
    pub large_floors: f64,
}

impl Homes {
    pub fn metres_tall(&self, floors: Option<f64>, square_metres: f64) -> f64 {
        let guess = if square_metres < self.small_m2 { self.small_floors } else { self.large_floors };
        floors.unwrap_or(guess) * self.floor_m
    }
}

#[derive(Deserialize)]
pub struct Stairs {
    pub riser_m: f32,
    pub climb_per_metre: f32,
    pub counted_error: f32,
    pub length_error: f32,
    pub steepest: f32,
    pub trust: f64,
}

#[derive(Deserialize)]
pub struct Heights {
    pub file_error_m: f64,
    pub straighten_over_m: f64,
    pub shortest_m: f64,
    pub same_street_turn: f64,
    pub follow_land_over_m: f64,
    pub land_over_m: f64,
    pub slope_over_m: f64,
    pub roads: Vec<String>,
    pub beside_road_m: f64,
    pub beside_road_trust: f64,
    pub rounds: usize,
    pub piece_m: f64,
}

#[derive(Deserialize)]
pub struct Streets {
    pub walkable: Vec<String>,
    pub walkable_unless_no_pavement: Vec<String>,
    pub too_rough: Vec<(String, String)>,
    pub longest_piece_m: f32,
    pub snap_m: f64,
    pub smallest_network: usize,
}

#[derive(Deserialize)]
pub struct Search {
    pub same_street_within_m: f64,
    pub districts: Vec<String>,
}

#[derive(Deserialize, serde::Serialize)]
pub struct Destination {
    pub key: String,
    pub label: String,
    /// Set for trips made most days, whose climb counts by itself: how to say it, such as "to a stop".
    pub everyday: Option<String>,
    #[serde(skip_serializing)]
    pub weight: f32,
    #[serde(skip_serializing)]
    pub ride: Option<Ride>,
    #[serde(skip_serializing)]
    pub tags: Vec<(String, String)>,
    #[serde(skip_serializing)]
    pub lively: Option<Lively>,
    #[serde(skip_serializing)]
    pub land: Option<Land>,
}

/// Walking to another destination and riding from there.
#[derive(Deserialize)]
pub struct Ride {
    pub from: String,
    pub minutes: f32,
    /// Walking counts too when it is less than this many minutes easier or harder than riding.
    pub close_call: f32,
}

/// Places that count as a destination only where many of them stand together.
#[derive(Deserialize)]
pub struct Lively {
    pub tags: Vec<(String, String)>,
    pub within_m: f64,
    pub at_least: usize,
}

/// Stretches of land, which people reach at their edge, where a path for walkers enters them.
#[derive(Deserialize)]
pub struct Land {
    pub at_least_ha: f64,
    pub paths: Vec<String>,
}

#[derive(Deserialize, serde::Serialize)]
pub struct Class {
    pub upto: Option<f32>,
    #[serde(rename(serialize = "climbUpto"))]
    pub climb_upto: Option<f32>,
    #[serde(rename(serialize = "slopeUpto"))]
    pub slope_upto: Option<f32>,
    pub label: String,
    pub color: String,
    #[serde(rename(serialize = "darkColor"))]
    pub dark_color: String,
}

impl Config {
    /// The rules that all cities share, together with one city.
    pub fn read(root: &Path, city: &str) -> Result<Self> {
        let table = |path: &Path| -> Result<toml::Table> {
            let text = std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
            toml::from_str(&text).with_context(|| path.display().to_string())
        };
        let mut all = table(&root.join("config.toml"))?;
        all.insert("city".into(), table(&root.join("cities").join(format!("{city}.toml")))?.into());
        all.try_into().with_context(|| format!("config.toml with cities/{city}.toml"))
    }

    /// Extra energy for a surface, or `None` when the name is not listed.
    pub fn surface_cost(&self, surface: &str) -> Option<f32> {
        self.surface.iter().find(|s| s.names.iter().any(|n| n == surface)).map(|s| s.cost)
    }

    pub fn padded_bbox(&self) -> [f64; 4] {
        let [w, s, e, n] = self.city.bbox;
        let lat = self.region.margin_m / crate::geo::METRES_PER_DEGREE;
        let lon = lat / ((s + n) / 2.0).to_radians().cos();
        [w - lon, s - lat, e + lon, n + lat]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_city_can_be_read() {
        let root = Path::new("..");
        for file in std::fs::read_dir(root.join("cities")).unwrap() {
            let name = file.unwrap().file_name().into_string().unwrap();
            let [w, s, e, n] = Config::read(root, name.trim_end_matches(".toml")).unwrap().city.bbox;
            assert!(w < e && s < n, "{name} has a box that is turned around");
        }
    }
}
