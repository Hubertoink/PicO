//! Tonal ranges and colour grading for the common preview/export path.
use serde::Deserialize;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Toning {
    dusk_amount: f32,
    dusk_density: f32,
    dusk_temp: f32,
    dusk_tint: f32,
    dusk_glow: f32,
    dusk_water: f32,
    dusk_horizon: f32,
    shadow_repair: f32,
    shadow_shade: f32,
    zones_shadows: f32,
    zones_mids: f32,
    zones_lights: f32,
    pivot_shadows: f32,
    pivot_mids: f32,
    pivot_lights: f32,
    split_amount: f32,
    split_balance: f32,
    split_shue: f32,
    split_hhue: f32,
    split_ssat: f32,
    split_hsat: f32,
    cb_sr: f32,
    cb_sg: f32,
    cb_sb: f32,
    cb_mr: f32,
    cb_mg: f32,
    cb_mb: f32,
    cb_hr: f32,
    cb_hg: f32,
    cb_hb: f32,
}

fn smooth(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

fn luma([r, g, b]: [f32; 3]) -> f32 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

// Remove the luminance component so changing hue does not change exposure.
fn tint(hue: f32, saturation: f32, amount: f32) -> [f32; 3] {
    let rgb = [0., 4., 2.].map(|offset| {
        let k = (hue / 60. + offset).rem_euclid(6.);
        (k - 3.).abs().clamp(1., 2.) - 1.
    });
    rgb.map(|c| (c - luma(rgb)) * saturation * amount * 0.01275)
}

impl Toning {
    pub fn dusk(&self) -> Option<Dusk> {
        if self.dusk_amount == 0.
            || [
                self.dusk_density,
                self.dusk_temp,
                self.dusk_tint,
                self.dusk_glow,
            ]
            .iter()
            .all(|v| *v == 0.)
        {
            return None;
        }
        Some(Dusk {
            amount: self.dusk_amount * 0.01,
            density: self.dusk_density * 0.01,
            warmth: self.dusk_temp * 0.01,
            tint: self.dusk_tint * 0.01,
            glow: self.dusk_glow * 0.01,
            water: self.dusk_water * 0.02,
            horizon: self.dusk_horizon * 0.01,
        })
    }

    fn balance(&self) -> [[f32; 3]; 3] {
        [
            [self.cb_sr, self.cb_sg, self.cb_sb],
            [self.cb_mr, self.cb_mg, self.cb_mb],
            [self.cb_hr, self.cb_hg, self.cb_hb],
        ]
    }

    pub fn active(&self) -> bool {
        self.shadow_repair != 0.
            || self.shadow_shade != 0.
            || self.zones_shadows != 0.
            || self.zones_mids != 0.
            || self.zones_lights != 0.
            || self.split_amount != 0. && (self.split_ssat != 0. || self.split_hsat != 0.)
            || self.balance().iter().flatten().any(|&v| v != 0.)
    }

    pub fn prepare(&self) -> Option<Grade> {
        self.active().then(|| Grade {
            shadows: tint(self.split_shue, self.split_ssat, self.split_amount),
            lights: tint(self.split_hhue, self.split_hsat, self.split_amount),
            midpoint: 0.5 - self.split_balance * 0.002,
            balance: self
                .balance()
                .map(|rgb| rgb.map(|c| (c - luma(rgb)) * 1.28)),
            contrast: [self.zones_shadows, self.zones_mids, self.zones_lights],
            pivot: [
                0.2 + self.pivot_shadows * 0.0018,
                0.5 + self.pivot_mids * 0.003,
                0.8 + self.pivot_lights * 0.0018,
            ],
            repair: self.shadow_repair,
            shade: self.shadow_shade,
        })
    }
}

// A graduated colour grade, with a movable horizon rather than a semantic
// mask. The lower gradient can be turned off in scenes without reflections.
#[derive(Clone, Copy)]
pub struct Dusk {
    amount: f32,
    density: f32,
    warmth: f32,
    tint: f32,
    glow: f32,
    water: f32,
    horizon: f32,
}
pub struct DuskRow {
    settings: Dusk,
    sky: f32,
    reflection: f32,
    near: f32,
}
impl Dusk {
    pub fn row(self, y: f32) -> DuskRow {
        let below = (y - self.horizon) / (1. - self.horizon).max(0.1);
        DuskRow {
            settings: self,
            sky: 1. - smooth(y / self.horizon.max(0.1)),
            reflection: self.water * smooth((y - self.horizon) * 5. + 0.5),
            near: self.water * smooth(2. * below - 1.),
        }
    }
}
impl DuskRow {
    pub fn apply(&self, rgb: [f32; 3]) -> [f32; 3] {
        let d = self.settings;
        let l = luma(rgb).clamp(0., 255.);
        let [r, g, b] = rgb;
        let warm = d.warmth * l;
        let tint = d.tint * l;
        let cool = (b - r) * d.warmth;
        let pink = (r - b) * d.tint;
        let haze = d.glow * l;
        let light = haze * smooth((l - 180.) / 75.);
        let dark = haze * smooth((115. - l) / 100.);
        let reflected = self.reflection * tint * smooth((l - 25.) / 60.);
        let density = -0.72 * l * d.density
            - haze * (0.19 * self.sky + 0.19 * self.near - 0.06 * self.reflection);
        let deep = dark * (1. - smooth(l / 80.));
        // Warm light rolls off blue in the sky. Protect bright red tones
        // around the horizon and bias the reflected colour towards violet.
        let delta = [
            density + (0.12 - 0.06 * self.sky) * warm + 0.10 * tint + 0.07 * pink - 0.09 * cool
                + 0.22 * light
                - 0.13 * dark
                + 0.22 * deep
                - 0.48 * reflected
                + d.glow * (0.09 * (g - l) - 0.28 * (r - l)),
            density - 0.04 * warm - 0.13 * tint - 0.12 * pink - 0.12 * cool + 0.16 * light
                - 0.28 * dark
                + 0.32 * deep * d.tint
                - 0.22 * reflected,
            density - 0.29 * warm + 0.12 * tint - 0.19 * pink - 0.35 * cool + 0.06 * light
                - 0.24 * dark
                + 0.27 * deep
                + 0.05 * reflected
                + 0.04 * haze * self.sky,
        ];
        [0, 1, 2].map(|i| rgb[i] + d.amount * delta[i])
    }
}

pub struct Grade {
    shadows: [f32; 3],
    lights: [f32; 3],
    midpoint: f32,
    balance: [[f32; 3]; 3],
    contrast: [f32; 3],
    pivot: [f32; 3],
    repair: f32,
    shade: f32,
}
impl Grade {
    pub fn apply(&self, rgb: [f32; 3]) -> [f32; 3] {
        let y = (luma(rgb) / 255.).clamp(0., 1.);
        // The three overlapping ranges sum to one. Each contrast control
        // expands its own range around a movable neutral point.
        let s = 1. - smooth(y * 2.);
        let h = smooth(y * 2. - 1.);
        let weights = [s, 1. - s - h, h];
        let room = 4. * y * (1. - y);
        let mut delta = s * (self.repair * (1. - y) * 0.85 - self.shade * room * 0.45);
        for (i, w) in weights.iter().enumerate() {
            delta += w * self.contrast[i] * (y - self.pivot[i]) * 1.6 * room;
        }
        let light = smooth(if y < self.midpoint {
            0.5 * y / self.midpoint
        } else {
            0.5 + 0.5 * (y - self.midpoint) / (1. - self.midpoint)
        });
        let headroom = room.sqrt();
        [0, 1, 2].map(|k| {
            let split = self.shadows[k] * (1. - light) + self.lights[k] * light;
            let balance =
                s * self.balance[0][k] + weights[1] * self.balance[1][k] + h * self.balance[2][k];
            rgb[k] + delta + headroom * (split + balance)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dusk_graduates_reflections_below_the_horizon() {
        let mut t = Toning {
            dusk_amount: 80.,
            dusk_horizon: 60.,
            dusk_water: 50.,
            ..Default::default()
        };
        assert!(t.dusk().is_none());
        t.dusk_tint = 60.;
        let rgb = [186., 130., 90.];
        let sky = t.dusk().unwrap().row(0.3).apply(rgb);
        let water = t.dusk().unwrap().row(0.8).apply(rgb);
        assert!(water[0] < sky[0] && water[2] > sky[2]);
        t.dusk_water = 0.;
        assert_eq!(t.dusk().unwrap().row(0.8).apply(rgb), sky);
        t.dusk_amount = 0.;
        assert!(t.dusk().is_none());
    }

    #[test]
    fn split_hues_balance_and_neutral_endpoints() {
        let mut t = Toning {
            split_amount: 70.,
            split_shue: 240.,
            split_ssat: 80.,
            split_hhue: 60.,
            split_hsat: 80.,
            ..Default::default()
        };
        let grade = t.prepare().unwrap();
        assert_eq!(grade.apply([0.; 3]), [0.; 3]);
        assert_eq!(grade.apply([255.; 3]), [255.; 3]);
        for x in [55., 200.] {
            let rgb = grade.apply([x; 3]);
            assert!((luma(rgb) - x).abs() < 0.001);
            assert_eq!(rgb[2] > rgb[0], x < 128.);
        }
        t.split_balance = 80.;
        assert!(t.prepare().unwrap().apply([100.; 3])[0] > grade.apply([100.; 3])[0]);
        t.split_amount = 0.;
        assert!(!t.active());
    }
    #[test]
    fn channels_and_shadow_contrast_are_independent() {
        let mut t = Toning {
            cb_sb: 40.,
            cb_mg: 40.,
            cb_hr: 40.,
            ..Default::default()
        };
        let grade = t.prepare().unwrap();
        for (x, k) in [(25., 2), (127., 1), (230., 0)] {
            let rgb = grade.apply([x; 3]);
            assert!(rgb[k] > x && (luma(rgb) - x).abs() < 0.001);
        }
        t = Toning {
            zones_shadows: 60.,
            ..Default::default()
        };
        let first = t.prepare().unwrap();
        assert!(first.apply([32.; 3])[0] < 32.);
        t.pivot_shadows = -80.;
        assert!(t.prepare().unwrap().apply([32.; 3])[0] > 32.);
        t.shadow_repair = 30.;
        assert_eq!(t.prepare().unwrap().apply([200.; 3]), [200.; 3]);
    }
}
