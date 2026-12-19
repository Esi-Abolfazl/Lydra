use std::fs::OpenOptions;
use std::io::{self, Write};
use std::path::PathBuf;

/// `%Y%m%dT%H%M%SZ` in UTC (Howard Hinnant's civil-from-days).
pub fn utc_stamp(t: f64) -> String {
    let s = t.floor() as i64;
    let (days, rem) = (s.div_euclid(86400), s.rem_euclid(86400));
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!(
        "{y:04}{m:02}{d:02}T{:02}{:02}{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

/// Appends lines; past `max_bytes` the file becomes `<name>.1` (one generation).
pub struct RotatingLog {
    pub path: PathBuf,
    pub max_bytes: u64,
}

impl RotatingLog {
    pub fn line(&self, now: f64, msg: &str) -> io::Result<()> {
        if let Some(d) = self.path.parent() {
            std::fs::create_dir_all(d)?;
        }
        if std::fs::metadata(&self.path)
            .map(|m| m.len() >= self.max_bytes)
            .unwrap_or(false)
        {
            let mut old = self.path.clone().into_os_string();
            old.push(".1");
            std::fs::rename(&self.path, old)?;
        }
        let mut f = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        writeln!(f, "{} {}", utc_stamp(now), msg)
    }
}
