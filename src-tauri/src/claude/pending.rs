//! "New sessions" of a running account: records the sync wrote into its root after its main process started.
//! Such a window has not loaded them, so it needs a restart. Mirrors `pending` in `session_sync.py`
//! (pin sync is not ported, so only written records count).
use super::root_key;
use super::runctl::State;
use std::path::Path;

/// Count of records written into `root` later than `proc_start` (epoch seconds).
pub fn pending_for(state: &State, root: &Path, proc_start: f64) -> u32 {
    state.written.get(&root_key(root)).map_or(0, |m| {
        m.values().filter(|t| **t > proc_start).count() as u32
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::tmp;
    use std::collections::BTreeMap;

    fn state_with(root: &Path, times: &[(&str, f64)]) -> State {
        let mut st = State::default();
        let m: BTreeMap<String, f64> = times.iter().map(|(k, t)| (k.to_string(), *t)).collect();
        st.written.insert(root_key(root), m);
        st
    }

    #[test]
    fn counts_only_records_written_after_the_process_started() {
        let t = tmp();
        let st = state_with(
            t.path(),
            &[("a", 90.0), ("b", 100.0), ("c", 100.5), ("d", 200.0)],
        );
        assert_eq!(pending_for(&st, t.path(), 100.0), 2);
    }

    #[test]
    fn another_root_or_no_entry_counts_zero() {
        let t = tmp();
        let st = state_with(t.path(), &[("a", 500.0)]);
        let other = tmp();
        assert_eq!(pending_for(&st, other.path(), 100.0), 0);
        assert_eq!(pending_for(&State::default(), t.path(), 0.0), 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_trailing_slash_names_the_same_root() {
        let t = tmp();
        let st = state_with(t.path(), &[("a", 500.0)]);
        let slashed = std::path::PathBuf::from(format!("{}/", t.path().display()));
        assert_eq!(pending_for(&st, &slashed, 100.0), 1);
    }
}
