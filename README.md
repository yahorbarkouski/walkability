# Walkability map

Shows how hard it is to get around on foot, house by house and street by street. The first region is Tbilisi.

A house gets the worse of two marks:

- **Time**: the average round trip, in minutes of flat walking. Half of it is the trip into the city, half is the nearest food shop, pharmacy, café and stop. Climbs, stairs, rough surfaces and roads without a pavement add minutes.
- **Climb**: the metres climbed on the hilliest everyday trip (into the city, to a food shop or to a stop), there and back.

"Into the city" means walking to a metro or to a spot with at least 20 places to eat and drink within 200 m, or walking to a stop and riding when that is easier. When the two are within 5 minutes of each other, their climbs are mixed, so a near-tie cannot flip a colour. A house also counts the way from the street up to its door.

A street is coloured by its own slope, and stairs always get the darkest colour. Clicking a street also shows what living on it would be like.

Choosing a house draws the way home from any of its everyday places, on the map and as a height line. Visitors can also compare neighbourhoods, paste a Google Maps link, show only some colours, keep a list of places in their browser, and share a link to a place.

## Run it

```bash
cd engine && cargo run --release   # downloads the data once, then rebuilds the map in seconds
```

```bash
cd app && npm install && npm run dev   # opens on http://localhost:5190
```

## How it fits together

- `config.toml` holds every number that shapes the map: the region, slope and surface costs, destinations, colours. Another city needs a new `bbox`, `streets_url`, `skyline` and `areas`, and the part of the map to show first (`CITY` in `app/src/main.ts`).
- `engine/` is Rust. It reads OpenStreetMap and height files, works out the trips and writes `app/public/map/`.
- `app/` is TypeScript and MapLibre. It only draws those files, so any static host can serve it.

| Engine file | What it does |
|---|---|
| `osm.rs` | Reads streets, places and house numbers |
| `graph.rs` | Joins streets into a walking network, cut into clickable pieces |
| `heights.rs` | Gives every point a height, smoothed along streets, with dead ends following the ground around them and stairs blended from their steps, their length and the height file |
| `effort.rs` | Turns a stretch of street into minutes of flat walking |
| `trips.rs` | Finds the easiest round trip from every point to each kind of place |
| `score.rs` | Turns the trips into the two marks and a class, and slopes into classes |
| `routes.rs` | Writes the next step of every easiest walk, so the app can follow one without a server |
| `tiles.rs` | Writes the map file |

| App file | What it does |
|---|---|
| `main.ts` | The map, the pages beside it, search and the saved list |
| `style.ts` | How the map looks, by day and by night |
| `walk.ts` | Follows a walk home and works out how steep each stretch is |
| `line.ts` | Draws the line at the top: the city from the side, or a walk home |
| `search.ts` | Finds addresses and reads Google Maps links |

## Known limits

- Heights come from a 30 m grid. Climbs over a whole trip are more reliable than the slope of one street, and a very short stretch can get the wrong colour. The slope limits are estimates.
- OpenStreetMap often lacks pavement and surface. The app says "not recorded" and counts the surface as paved, or as dirt on paths and tracks. A small road with no pavement recorded, and none drawn beside it, is charged half as much as a road known to have none.
- The costs of walking among cars and of a bus ride are estimates. The climb limits are set from one real walk in Vake.
- Heights are of the ground, so the slope of a street in a tunnel is a guess.
- The way from the street to a house is taken as a straight line.
- Mountain hiking trails are left out, because they are no way to reach a shop.
- Main roads count as walkable unless OpenStreetMap says they have no pavement or are motor roads.
- Streets cut off from the rest of the city on the map show only their slope, without any trips.
- The return walk is assumed to follow the same route.

## Sources

Streets and places © OpenStreetMap contributors, under the ODbL: map data built from them must be shared under the same licence. Heights: AWS Terrain Tiles. Slope cost: Minetti et al. 2002. Surface cost: Soule and Goldman 1972. Background map: OpenFreeMap.
