# Walkability

Walkability is a 3D map that shows how hard a city is to live in on foot, house by house. Teal houses are easy, and red ones are very hard. Pick a house and it tells you what [everyday walks](#what-makes-a-house-hard) from it take: into the city, to a food shop, a park, a café, a stop and a pharmacy, counting hills, stairs, rough roads and missing pavements. Look a place up before you book or rent it.

**[Try it](https://walkability-map.vercel.app)** · **[Run it](#run-it)** with Rust and Node · **[Add your city](#add-your-city)** with a file of three lines

![Tbilisi in 3D turns under the pointer, its houses coloured from teal for easy to red for very hard. Then the pointer picks an orange house on Russian Hill in San Francisco: the panel says Hard, going into the city and back is like climbing 13 floors, and a white dot walks up the street to the house, counting the metres climbed](docs/readme/hero.webp)

It covers eleven cities: [Tbilisi](https://walkability-map.vercel.app), [Batumi](https://walkability-map.vercel.app/batumi), [Kutaisi](https://walkability-map.vercel.app/kutaisi), [Lisbon](https://walkability-map.vercel.app/lisbon), [Porto](https://walkability-map.vercel.app/porto), [San Francisco](https://walkability-map.vercel.app/sanfrancisco), [Istanbul](https://walkability-map.vercel.app/istanbul), [Edinburgh](https://walkability-map.vercel.app/edinburgh), [Seattle](https://walkability-map.vercel.app/seattle), [Sarajevo](https://walkability-map.vercel.app/sarajevo) and [La Paz](https://walkability-map.vercel.app/lapaz).

## Look a place up

Type an address, paste a Google Maps link, or click any house. This is what it says about 2355 Leavenworth Street, the house in the picture above:

> **Hard.** Going into the city and back is like climbing 13 floors.

| Trip | There and back | The walk |
|---|---|---|
| Into the city | 21 min | On foot or by bus, up about 39 m on the way back |
| Food shop | 17 min | Searchlight Market, 550 m, up 27 m there |
| Park or woods | 9 min | Francisco Park, 240 m, up 15 m there and 12 m on the way back |
| Café or restaurant | 13 min | Curry Leaf, 400 m, up 32 m on the way back |
| Metro, tram or bus | 5 min | Hyde Street & Chestnut Street, 140 m, up 14 m there |
| Pharmacy | 13 min | Walgreens, 370 m, up 32 m on the way back |

The minutes are minutes of flat walking, so a steep one counts as several. The climb makes this house hard: 39 m up on the trip into the city, where the shop, the café and the stop are all close.

- **Watch the walk.** Click a trip, and a dot walks it on the map in the direction that climbs more, counting the metres it has climbed.
- **Click a street** to see its slope, its surface, whether it has a pavement, and how hard it would be to live on it.
- **Compare neighbourhoods.** The front page lists up to 14 of them, the easiest first.
- **Show only some colours** by clicking them under the map.
- **Keep a list** of the places you are choosing between. It stays in your browser.
- **Share a place.** A link to a house opens the map facing its hill.

![Six cities in 3D: Lisbon, San Francisco, Istanbul, Seattle, Sarajevo and Edinburgh. Flat centres are teal, and the hills around them turn yellow, orange and red](docs/readme/cities.webp)

## Move around

Hills are drawn twice as tall as they are, so that you can see them.

| To | Mouse | Trackpad | Phone |
|---|---|---|---|
| Turn and tilt | Drag | Drag | Two fingers |
| Move | Shift and drag | Two fingers | One finger |
| Zoom | Wheel | Pinch | Pinch |

The buttons under the map turn it, face it north, zoom, and switch between 3D and 2D. In 2D a drag moves the map, and Shift and drag turns it.

## What makes a house hard

Every house gets two marks, and the worse one decides its colour, because one steep way home is enough to make a place hard to live in.

- **Time** is the average trip there and back, in minutes of flat walking. Half of it is the trip into the city. The other half is the food shop, park or woods, café, stop and pharmacy that take the least effort to reach, and a food shop or a park counts three times as much as a pharmacy.
- **Climb** is how many metres you go up on the hilliest everyday trip, there and back. The everyday trips are into the city, to a food shop and to a stop.

| | Time | Climb | Slope, for a street |
|---|---|---|---|
| Easy, teal | under 10 min | under 8 m | under 3% |
| Fine, light green | 10 to 20 min | 8 to 20 m | 3 to 5% |
| Tiring, yellow | 20 to 30 min | 20 to 35 m | 5 to 8% |
| Hard, orange | 30 to 45 min | 35 to 55 m | 8 to 12% |
| Very hard, red | over 45 min | over 55 m | over 12%, and all stairs |

"Into the city" means walking to a metro or to a spot with at least 20 places to eat and drink within 200 m, or walking to a stop and riding when that is easier. When the two take almost the same time, within 5 minutes, the map averages their climbs, leaning towards the easier one. Otherwise a few seconds could change a house's colour. A walk to a park or a wood ends where a path enters it, and it has to be at least a hectare. The way from the street up to the front door counts too.

Every number behind the colours is in [`config.toml`](config.toml), with a note on where it comes from or that it is an estimate. Change one and rebuild, and the whole map follows.

## How far to trust it

Treat the colours as a good first guess. The climb of a whole trip is more reliable than the slope of one street. The limits between the colours are estimates, checked against only two real walks so far, both in Vake, Tbilisi. Nobody has checked a walk in the other cities yet, so if you live in one, [tell me where it is wrong](https://github.com/yahorbarkouski/walkability/issues).

- **Heights come from a satellite**, one value every 30 m, off by a few metres and by 10 m in places. They are evened out along each street, but a flat street can still get a slope. As a test, 400 km of railway around Tbilisi, which is nearly flat, should come out flat, and about 2 in 100 stretches came out steeper than 3%.
- **Very steep short blocks come out too gentle.** San Francisco's steepest are about 31%, and the map says about 20%.
- **The map data often lacks the pavement or the surface.** It comes from [OpenStreetMap](https://www.openstreetmap.org), which volunteers draw. The app then says "not recorded" and counts the surface as paved, or as dirt on paths and tracks. A small road with no pavement recorded, and none drawn beside it, costs half as much extra as a road known to have none.
- **Walking among cars and riding a bus** are estimates: 30% more effort on a road without a pavement, and 20 minutes for waiting and riding there and back.
- **La Paz's cable cars don't count**, so the city looks harder than it is.
- **How tall most houses are drawn** is a guess, because the map has no number of floors for them. It changes nothing about their colour.
- **Tunnels** get the slope of the ground above them.
- **The way back** is assumed to be the way there, and the way from the street to the door a straight line.
- **Mountain trails are left out**, because nobody takes one to the shop. Main roads count as walkable unless OpenStreetMap says they have no pavement or are motor roads.
- **Streets cut off** from the rest of the city on the map show only their slope.

## How it works

A Rust program reads two open datasets, works out every trip once, and writes the result as map files. The site only reads those files, so it needs no server of its own.

![Streets and places from OpenStreetMap and heights from Terrain Tiles go into engine/, which works out every trip, with the numbers in config.toml and the files in cities/. It writes one folder per city into app/public/map/, and app/ draws the map from them over a background from OpenFreeMap](docs/readme/how-it-works.svg)

1. **Streets become a walking network.** Each one is cut into clickable pieces, and every point gets a height. Slopes change gradually along a street, a pavement lies as high as its road, and the climb of a staircase comes from its number of steps when that is recorded, and otherwise from its length and the ground heights.
2. **Every stretch gets a price** in minutes of flat walking, from how much energy a slope takes ([Minetti et al. 2002](https://doi.org/10.1152/japplphysiol.01177.2001)), what the surface adds ([Soule and Goldman 1972](https://doi.org/10.1152/jappl.1972.32.5.706)), and whether you share the road with cars.
3. **The engine finds the easiest round trip** from every point to each kind of place, turns the trips into the two marks, and gives every house its colour.
4. **For every point it saves which way to go next** to reach each kind of place, and the app follows those to draw a walk.

<details>
<summary>What each file does</summary>

| Engine file | What it does |
|---|---|
| `osm.rs` | Reads streets, places and house numbers |
| `graph.rs` | Joins streets into a walking network, cut into clickable pieces |
| `land.rs` | Finds where paths enter parks and woods, which are too big to be one point on the map |
| `heights.rs` | Gives every point a height |
| `effort.rs` | Turns a stretch of street into minutes of flat walking |
| `trips.rs` | Finds the easiest round trip from every point to each kind of place |
| `score.rs` | Turns the trips into the two marks and a colour, and slopes into colours |
| `routes.rs` | Writes which way to go next from every point |
| `tiles.rs` | Writes the map file |

| App file | What it does |
|---|---|
| `main.ts` | The map, the pages beside it, search and the saved list |
| `style.ts` | How the map looks, by day and by night |
| `walk.ts` | Follows a walk and works out how steep each stretch is |
| `controls.ts` | The buttons, keys and gestures that turn, tilt and zoom the map |
| `ground.ts` | Reads the height of the ground anywhere in a city and hands it to the map |
| `search.ts` | Finds addresses and reads Google Maps links |

</details>

## Run it

You need [Rust](https://rustup.rs) and [Node](https://nodejs.org). It was built with Rust 1.99.1 and Node 26.5.0, on a Mac. Other versions and systems may well work, and nobody has tried them.

The map files aren't in the repository, so build them first. For Tbilisi that downloads 128 MB and compiles the engine the first time, and then takes about 15 seconds:

```bash
git clone https://github.com/yahorbarkouski/walkability
cd walkability/engine
cargo run --release tbilisi
```

Then start the site and open <http://localhost:5190>:

```bash
cd ../app
npm install
npm run dev
```

`cargo run --release` without a name builds all eleven cities. It downloads about 560 MB the first time, and then takes about two minutes. They open at `/lisbon`, `/sanfrancisco` and so on.

## Add your city

1. Create a file in `cities/`. Its name becomes the address, so `cities/lisbon.toml` opens at `/lisbon`. This is all of Lisbon's, which is already there:

   ```toml
   name = "Lisbon"
   bbox = [-9.24, 38.69, -9.08, 38.8] # west, south, east, north
   streets_url = "https://download.bbbike.org/osm/bbbike/Lisbon/Lisbon.osm.pbf"
   ```

   `streets_url` is any OpenStreetMap extract in the `.osm.pbf` format that holds the whole box and 2.5 km around it. [BBBike](https://download.bbbike.org/osm/bbbike/) has single cities, and [Geofabrik](https://download.geofabrik.de/) has countries and regions. To find the box, draw it on [bboxfinder.com](http://bboxfinder.com), which gives the four numbers in this order.
2. Run `cargo run --release` in `engine/` with the name of your file, as in `cargo run --release lisbon`. It downloads the extract and the heights and builds the city. The app finds it by itself: open its address, or pick it at the top left.
3. Read what it prints. It counts the places of each kind. If a city has only a handful of food shops or stops, OpenStreetMap has too little there for a fair map.

The engine picks the neighbourhoods to compare and the part of the map to open on. To choose them yourself, set `areas` and `start`, as [`cities/tbilisi.toml`](cities/tbilisi.toml) does. Then check the city against a few walks you know, since the limits between the colours were set in Tbilisi.

New cities are welcome as pull requests. Send the city's file and name a few walks you checked.

## Put it online

`npm run build` in `app/` writes the finished site to `app/dist/`. Any static host can serve it, as long as it answers every city's address with `index.html`. [`app/vercel.json`](app/vercel.json) does that for Vercel. The maps are built on your computer, so build there and upload the result with the [Vercel CLI](https://vercel.com/docs/cli), which asks for the project the first time:

```bash
cd app
vercel pull --environment=production
vercel build --prod
vercel deploy --prebuilt --prod
```

## License

The code is open source under the [MIT License](LICENSE).

Streets and places are © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors under the ODbL, so map data built from them has to be shared under the same license. Heights come from [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), and the background map from [OpenFreeMap](https://openfreemap.org) and [OpenMapTiles](https://openmaptiles.org).
