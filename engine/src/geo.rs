pub const METRES_PER_DEGREE: f64 = 111_320.0;

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Point {
    pub lat: f64,
    pub lon: f64,
}

impl Point {
    pub fn metres_to(self, other: Point) -> f64 {
        let k = ((self.lat + other.lat) / 2.0).to_radians().cos();
        let dx = (self.lon - other.lon) * k;
        let dy = self.lat - other.lat;
        METRES_PER_DEGREE * dx.hypot(dy)
    }

    /// The direction to another point in degrees, clockwise from north.
    pub fn heading(self, other: Point) -> f64 {
        let k = ((self.lat + other.lat) / 2.0).to_radians().cos();
        ((other.lon - self.lon) * k).atan2(other.lat - self.lat).to_degrees()
    }

    pub fn towards(self, other: Point, share: f64) -> Point {
        Point { lat: self.lat + (other.lat - self.lat) * share, lon: self.lon + (other.lon - self.lon) * share }
    }

    /// Where the line from `a` to `b` passes closest: the share of the way along it, and how far off in metres.
    pub fn onto(self, a: Point, b: Point) -> (f64, f64) {
        let k = a.lat.to_radians().cos();
        let (along, to) = (((b.lon - a.lon) * k, b.lat - a.lat), ((self.lon - a.lon) * k, self.lat - a.lat));
        let share = ((along.0 * to.0 + along.1 * to.1) / (along.0 * along.0 + along.1 * along.1).max(1e-18)).clamp(0.0, 1.0);
        (share, self.metres_to(a.towards(b, share)))
    }

    pub fn inside(self, [w, s, e, n]: [f64; 4]) -> bool {
        (w..=e).contains(&self.lon) && (s..=n).contains(&self.lat)
    }

    /// Position on the whole-world Web Mercator square, 0 to 1 on both axes.
    pub fn mercator(self) -> (f64, f64) {
        let y = (1.0 - self.lat.to_radians().tan().asinh() / std::f64::consts::PI) / 2.0;
        ((self.lon + 180.0) / 360.0, y)
    }
}

/// The area inside an outline, which may leave out its closing point.
pub fn square_metres(outline: &[Point]) -> f64 {
    let k = outline[0].lat.to_radians().cos();
    let flat = |p: Point| ((p.lon - outline[0].lon) * k * METRES_PER_DEGREE, (p.lat - outline[0].lat) * METRES_PER_DEGREE);
    let next = outline.iter().cycle().skip(1);
    let twice: f64 = outline.iter().zip(next).map(|(&a, &b)| (flat(a), flat(b))).map(|(a, b)| a.0 * b.1 - b.0 * a.1).sum();
    twice.abs() / 2.0
}

/// Finds the closest of many points within a fixed reach.
pub struct Grid<T> {
    cells: std::collections::HashMap<(i32, i32), Vec<(Point, T)>>,
    reach: f64,
    size: f64,
}

impl<T: Copy> Grid<T> {
    pub fn new(reach: f64) -> Self {
        // A degree of longitude is shorter than one of latitude, so cells are drawn larger than the reach.
        Grid { cells: Default::default(), reach, size: reach / METRES_PER_DEGREE * 1.5 }
    }

    fn cell(&self, p: Point) -> (i32, i32) {
        ((p.lat / self.size).floor() as i32, (p.lon / self.size).floor() as i32)
    }

    pub fn add(&mut self, at: Point, what: T) {
        let cell = self.cell(at);
        self.cells.entry(cell).or_default().push((at, what));
    }

    pub fn nearest(&self, to: Point) -> Option<(T, f64)> {
        let (y, x) = self.cell(to);
        (y - 1..=y + 1)
            .flat_map(|y| (x - 1..=x + 1).map(move |x| (y, x)))
            .filter_map(|c| self.cells.get(&c))
            .flatten()
            .map(|(at, what)| (*what, at.metres_to(to)))
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .filter(|(_, metres)| *metres <= self.reach)
    }
}
