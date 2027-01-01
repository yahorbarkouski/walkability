use crate::config::Walking;

impl Walking {
    /// Minutes of flat walking that cost the same energy as this stretch, walked in this direction.
    pub fn effort(&self, metres: f32, climb: f32, surface_cost: f32) -> f32 {
        let steep = self.steepest_slope;
        // Past the steepest measured slope, charge for the height gained, not the short distance on the map.
        let (metres, slope) =
            if climb.abs() > metres * steep { (climb.abs() / steep, steep.copysign(climb)) } else { (metres, climb / metres) };
        let energy = self.slope_energy.iter().rev().fold(0.0, |sum, c| sum * slope + c);
        // Going gently downhill saves energy but no time, so it never counts as easier than flat.
        self.flat(metres) * (energy / self.slope_energy[0]).max(1.0) * surface_cost
    }

    pub fn flat(&self, metres: f32) -> f32 {
        metres / self.flat_metres_per_minute
    }
}

#[cfg(test)]
mod tests {
    fn walking() -> crate::config::Walking {
        crate::config::Config::read(std::path::Path::new("../config.toml")).unwrap().walking
    }

    #[test]
    fn flat_ground_costs_its_own_time() {
        assert!((walking().effort(83.33, 0.0, 1.0) - 1.0).abs() < 1e-3);
    }

    #[test]
    fn climbing_costs_more_than_descending_which_never_beats_flat() {
        let w = walking();
        let (up, down) = (w.effort(100.0, 10.0, 1.0), w.effort(100.0, -10.0, 1.0));
        assert!(up > 1.8 * w.flat(100.0));
        assert!(down >= w.flat(100.0) && down < up);
    }

    #[test]
    fn a_staircase_is_charged_for_its_height_even_when_drawn_too_short() {
        let w = walking();
        assert!(w.effort(5.0, 20.0, 1.0) >= w.effort(40.0, 20.0, 1.0) * 0.99);
    }
}
