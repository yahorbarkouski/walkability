# Walkability map

Shows how hard it is to get around on foot, house by house and street by street. It covers Tbilisi, Batumi and Kutaisi, and [another city](#add-a-city) takes a file of three lines.

Every house gets one of five colours: easy, fine, tiring, hard or very hard. The worse of two marks decides which:

- **Time**: the average round trip, in minutes of flat walking. Half of it is the trip into the city, half is the nearest food shop, pharmacy, café and stop, in the shares set in `config.toml`. Climbs, stairs, rough surfaces and roads without a pavement add minutes.
- **Climb**: the metres climbed on the hilliest everyday trip (into the city, to a food shop or to a stop), there and back.

"Into the city" means walking to a metro or to a spot with at least 20 places to eat and drink within 200 m, or walking to a stop and riding when that is easier. When walking in and riding in are within 5 minutes of each other, the climb is a mix of both, weighted towards the easier one, so a near-tie cannot flip a colour. A house also counts the way from the street up to its door.

A street is coloured by its own slope, and stairs always get the darkest colour. Clicking a street also shows the two marks for a home on it.

The hill at the top of the page is the real ground around a real walk. Somebody walks over it while the metres they climb are counted, and the path behind them takes the colour of its slope. The front page shows one home of each colour in turn, or the house under the pointer. Choosing a house shows the walk between it and any of its everyday places, on the hill and on the map, in the direction that climbs more. Visitors can also compare neighbourhoods, paste a Google Maps link, show only some colours, keep a list of places in their browser, and share a link to a place.

## Run it

You need Rust and Node. It was built with Rust 1.99.1 and Node 26.5.0.

```bash
cd engine && cargo run --release   # downloads about 155 MB the first time, then rebuilds all three cities in seconds
```

Then, back in the project folder:

```bash
cd app && npm install && npm run dev   # opens on http://localhost:5190
```

The three cities then open at `/`, `/batumi` and `/kutaisi`. `npm run build` writes the finished site to `app/dist/`.

## Add a city

1. Create `cities/lisbon.toml`. The file name becomes the address, here `/lisbon`.

   ```toml
   name = "Lisbon"
   bbox = [-9.24, 38.69, -9.08, 38.80] # west, south, east, north
   streets_url = "https://download.bbbike.org/osm/bbbike/Lisbon/Lisbon.osm.pbf"
   ```

   `streets_url` is any OpenStreetMap extract in the `.osm.pbf` format that holds the whole box and 2.5 km around it. [BBBike](https://download.bbbike.org/osm/bbbike/) has single cities, and [Geofabrik](https://download.geofabrik.de/) has countries and regions.
2. Run `cargo run --release lisbon` in `engine/`. It downloads the extract and the heights, and builds the city. Without a name it builds all of them. The app finds the new city by itself when you reload the page.
3. Read what it prints. It counts the places of each kind, and a count near zero means that OpenStreetMap has too little there for a fair map.

The engine picks the neighbourhoods to compare, the homes shown on the front page and the part of the map to open on. To choose the neighbourhoods or the opening view yourself, set `areas` and `start`, as `cities/tbilisi.toml` does.

The limits between the colours are the same everywhere and were set in Tbilisi, so check a new city against a few walks you know.

## How it fits together

- `cities/` has one short file per city.
- `config.toml` holds every number that shapes the maps and is the same for all cities: slope and surface costs, destinations, limits, colours.
- `engine/` is Rust. It reads OpenStreetMap and height files, works out the trips and writes one folder per city into `app/public/map/`. These files are built, so they are not in the repository.
- `app/` is TypeScript and MapLibre. It needs no server of its own: any static host can serve `app/dist/`, as long as it answers every city's address with `index.html`. The background map under the houses comes from OpenFreeMap.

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
| `walk.ts` | Follows a walk and works out how steep each stretch is |
| `hill.ts` | Draws the hill at the top and the person walking over it |
| `ground.ts` | Reads the height of the ground anywhere in a city |
| `search.ts` | Finds addresses and reads Google Maps links |

## Known limits

- Heights come from a 30 m grid. Climbs over a whole trip are more reliable than the slope of one street, and a very short stretch can get the wrong colour. The slope limits are estimates.
- OpenStreetMap often lacks pavement and surface. The app says "not recorded" and counts the surface as paved, or as dirt on paths and tracks. A small road with no pavement recorded, and none drawn beside it, is charged half as much as a road known to have none.
- The costs of walking among cars and of a bus ride are estimates. The climb limits are set from one real walk in Vake, a part of Tbilisi, and no walk in Batumi or Kutaisi has been checked.
- Heights are of the ground, so the slope of a street in a tunnel is a guess.
- The way from the street to a house is taken as a straight line.
- Mountain hiking trails are left out, because they are no way to reach a shop.
- Main roads count as walkable unless OpenStreetMap says they have no pavement or are motor roads.
- Streets cut off from the rest of the city on the map show only their slope, without any trips.
- The return walk is assumed to follow the same route.

## Sources

Streets and places © OpenStreetMap contributors, under the ODbL: map data built from them must be shared under the same licence. Heights: AWS Terrain Tiles. Slope cost: Minetti et al. 2002. Surface cost: Soule and Goldman 1972. Background map: OpenFreeMap.
