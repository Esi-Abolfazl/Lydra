# Parity with `session_sync.py` self-test

One row per `ok(...)` call site in `agent-setup/sessions/session_sync.py` `self_test()`. Three sites run in a loop,
so the 116 sites report 120 checks at run time (staleness boundary x3, joining pin root x3, counted once per site here).

Rust column: the test that covers it, or `not ported: <reason>`. Run one with `cargo test <name>`.

| # | Py line | Python check | Rust test |
|---|---|---|---|
| 1 | 808 | copy missing both directions | claude::records::tests::copy_missing_both_directions_keeps_mtime_to_the_nanosecond |
| 2 | 809 | copy keeps mtime | claude::records::tests::copy_missing_both_directions_keeps_mtime_to_the_nanosecond |
| 3 | 817 | newer wins | claude::records::tests::newer_wins_and_the_old_record_is_backed_up_under_the_account_id |
| 4 | 819 | overwritten record backed up | claude::records::tests::newer_wins_and_the_old_record_is_backed_up_under_the_account_id |
| 5 | 829 | update into running root deferred, old backups pruned | sync::tests::running_root_defers_and_old_backups_are_pruned |
| 6 | 832 | new record still copies into running root | claude::records::tests::running_root_defers_updates_but_takes_new_records_and_updates_are_not_written |
| 7 | 836 | deferred update applies after window quits | claude::records::tests::running_root_defers_updates_but_takes_new_records_and_updates_are_not_written |
| 8 | 838 | updates are not counted as pending | claude::records::tests::running_root_defers_updates_but_takes_new_records_and_updates_are_not_written |
| 9 | 840 | main process matches | claude::process::tests::main_process_matches |
| 10 | 841 | helper process does not match | claude::process::tests::helper_process_does_not_match |
| 11 | 847 | equal mtime skip | claude::records::tests::mtimes_within_one_second_are_equal |
| 12 | 853 | delete propagates | claude::records::tests::delete_propagates_and_records_move_to_removed_never_unlinked |
| 13 | 854 | removed files backed up | claude::records::tests::delete_propagates_and_records_move_to_removed_never_unlinked |
| 14 | 861 | invalid skipped | claude::records::tests::invalid_records_are_skipped |
| 15 | 866 | f'second run changes nothing: {c}' | claude::records::tests::second_run_changes_nothing |
| 16 | 870 | dry-run changes nothing | sync::tests::a_dry_pass_counts_and_writes_nothing; claude::records::tests::dry_run_counts_what_would_happen_and_writes_nothing |
| 17 | 873 | one root missing is a no-op | sync::tests::one_root_missing_is_a_no_op |
| 18 | 878 | layout guard notifies | sync::tests::layout_guard_pauses_and_notifies_once_per_day |
| 19 | 880 | layout guard notifies once per day | claude::runctl::tests::guard_notifies_once_per_day; sync::tests::layout_guard_pauses_and_notifies_once_per_day |
| 20 | 903 | first run unions both lists | not ported: pin sync dropped, see plan |
| 21 | 905 | compact config stays compact | not ported: pin sync dropped, see plan |
| 22 | 909 | unpin on one side propagates | not ported: pin sync dropped, see plan |
| 23 | 913 | pin added on B shows on A in order | not ported: pin sync dropped, see plan |
| 24 | 919 | running window deferred, base kept | not ported: pin sync dropped, see plan |
| 25 | 922 | written once window closed | not ported: pin sync dropped, see plan |
| 26 | 926 | other config keys preserved | not ported: pin sync dropped, see plan |
| 27 | 932 | missing pin key with a base: pin merge skipped | not ported: pin sync dropped, see plan |
| 28 | 938 | invalid json config: no writes | not ported: pin sync dropped, see plan |
| 29 | 949 | sync records what it wrote per root | sync::tests::sync_records_what_it_wrote_per_root |
| 30 | 956 | written entries older than 30 days pruned | sync::tests::sync_records_what_it_wrote_per_root; claude::runctl::tests::state_roundtrip_and_prune |
| 31 | 962 | pending counts written-after-start only | claude::pending::tests::counts_only_records_written_after_the_process_started |
| 32 | 963 | pending: not running is 0 | claude::status::tests::a_closed_account_and_a_machine_with_nothing_running_count_zero |
| 33 | 964 | pending: none running is 0 | claude::status::tests::a_closed_account_and_a_machine_with_nothing_running_count_zero; claude::pending::tests::another_root_or_no_entry_counts_zero |
| 34 | 966 | pending adds the pin difference | not ported: pin sync dropped, see plan |
| 35 | 978 | open on closed window syncs then launches | open::tests::closed_account_syncs_then_launches_with_its_data_dir |
| 36 | 984 | open with 0 pending raises | open::tests::running_with_nothing_pending_only_raises |
| 37 | 988 | f'open with pending restarts then syncs: {calls}' | open::tests::running_with_pending_sessions_quits_syncs_and_relaunches |
| 38 | 992 | timeout raises without kill | open::tests::a_window_that_never_quits_is_raised_after_30_s_and_not_killed |
| 39 | 1018 | copy rewrites scratch paths to the dst root | claude::scratch::tests::copy_rewrites_scratch_paths_to_the_dst_root |
| 40 | 1019 | rewritten copy keeps mtime | claude::scratch::tests::rewritten_copy_keeps_mtime |
| 41 | 1020 | symlink created for missing scratch dir | claude::scratch::tests::links_for_missing_scratch_and_projects_dirs_and_stable |
| 42 | 1021 | symlink created for missing projects dir | claude::scratch::tests::links_for_missing_scratch_and_projects_dirs_and_stable |
| 43 | 1022 | links are stable on the next run | claude::scratch::tests::links_for_missing_scratch_and_projects_dirs_and_stable |
| 44 | 1029 | repair deferred while its root runs | claude::scratch::tests::repair_defers_then_rewrites_in_place_with_backup |
| 45 | 1032 | repair rewrites in place and keeps mtime | claude::scratch::tests::repair_defers_then_rewrites_in_place_with_backup |
| 46 | 1033 | repair backs up the old record | claude::scratch::tests::repair_defers_then_rewrites_in_place_with_backup |
| 47 | 1042 | dedupe replaces identical and prefix copies with symlinks | claude::scratch::tests::dedupe_replaces_identical_and_prefix_copies_and_keeps_the_copy |
| 48 | 1043 | copy moved to scratch-dupes, original kept | claude::scratch::tests::dedupe_replaces_identical_and_prefix_copies_and_keeps_the_copy |
| 49 | 1052 | dedupe refused for extra file and non-prefix jsonl | claude::scratch::tests::dedupe_refused_for_an_extra_file_and_a_non_prefix_jsonl |
| 50 | 1060 | undecided direction keeps the superset tree | claude::scratch::tests::undecided_direction_keeps_the_superset_tree |
| 51 | 1069 | dedupe deferred while the copy's root runs | claude::scratch::tests::dedupe_waits_while_the_copy_root_runs |
| 52 | 1072 | deferred dedupe applies after the window quits | claude::scratch::tests::dedupe_waits_while_the_copy_root_runs |
| 53 | 1080 | dangling link replaced by a correct link | claude::scratch::tests::dangling_link_is_replaced |
| 54 | 1088 | dedupe refused for a FIFO, without hanging | claude::scratch::tests::a_fifo_is_never_opened_and_makes_the_copy_unsafe |
| 55 | 1089 | copy_unsafe names the special file | claude::scratch::tests::a_fifo_is_never_opened_and_makes_the_copy_unsafe |
| 56 | 1093 | fresh scratch-dupes entry kept | claude::scratch::tests::scratch_dupes_pruned_after_the_keep_window |
| 57 | 1097 | old scratch-dupes entry pruned | claude::scratch::tests::scratch_dupes_pruned_after_the_keep_window |
| 58 | 1105 | dry run reports scratch work and changes nothing | claude::scratch::tests::dry_run_reports_scratch_work_and_changes_nothing |
| 59 | 1124 | 3 accounts: record copies to all | claude::records::tests::three_accounts |
| 60 | 1131 | 3 accounts: newest mtime wins across all | claude::records::tests::three_accounts |
| 61 | 1136 | 3 accounts: update deferred only for the running root | claude::records::tests::three_accounts |
| 62 | 1142 | 3 accounts: delete marker reaches all roots | claude::records::tests::three_accounts |
| 63 | 1156 | f'3 accounts: pins add from two roots, remove from the third: {got}' | not ported: pin sync dropped, see plan |
| 64 | 1157 | 3 accounts: pins without a base union, with a base a removal anywhere wins | not ported: pin sync dropped, see plan |
| 65 | 1158 | 3 accounts: pending per root | claude::status::tests::three_accounts_keep_their_order_and_their_own_pending_count |
| 66 | 1163 | pins: root set saved with the base | not ported: pin sync dropped, see plan |
| 67 | 1178 | pins: joining root with a missing key is skipped, others unaffected | not ported: pin sync dropped, see plan |
| 68 | 1180 | pins: joining root with [] removes nothing and receives the pins | not ported: pin sync dropped, see plan |
| 69 | 1182 | pins: joining root with ['x'] adds x everywhere, loses nothing | not ported: pin sync dropped, see plan |
| 70 | 1190 | pins: state without pins_roots treats current roots as voters (migration) | not ported: pin sync dropped, see plan |
| 71 | 1192 | pins: old pin list backed up before each write | not ported: pin sync dropped, see plan |
| 72 | 1199 | 3 accounts: one real dir, the others linked, paths rewritten | claude::scratch::tests::three_accounts_one_real_dir_others_linked_paths_rewritten |
| 73 | 1206 | 3 accounts: dedupe among real dirs and link the missing one | claude::scratch::tests::three_accounts_dedupe_among_real_dirs_and_link_the_missing_one |
| 74 | 1208 | 3 accounts: second run changes nothing | claude::scratch::tests::three_accounts_dedupe_among_real_dirs_and_link_the_missing_one |
| 75 | 1217 | share_dir: three real dirs keep the superset, others link directly to it | claude::scratch::tests::share_dir_three_real_dirs_keep_the_superset |
| 76 | 1221 | share_dir: same real directory twice is skipped | claude::scratch::tests::share_dir_same_real_directory_twice_is_skipped |
| 77 | 1227 | accounts: duplicate id refused | claude::accounts::tests::duplicate_id_refused |
| 78 | 1229 | accounts: duplicate data folder (by realpath) refused | claude::accounts::tests::duplicate_folder_by_realpath_refused |
| 79 | 1232 | accounts: symlinked duplicate data folder refused | claude::accounts::tests::symlinked_duplicate_folder_refused |
| 80 | 1234 | accounts: distinct entries accepted | claude::accounts::tests::distinct_entries_accepted |
| 81 | 1243 | resolve: new account without uuid is skipped | claude::resolve::tests::new_account_without_uuid_is_skipped |
| 82 | 1245 | resolve: new account without claude-code-sessions is skipped | claude::resolve::tests::new_account_without_sessions_folder_is_skipped |
| 83 | 1247 | resolve: claude-code-sessions without the account folder pauses | claude::resolve::tests::sessions_folder_without_the_account_folder_pauses |
| 84 | 1249 | resolve: a root that resolved before and now fails pauses | claude::resolve::tests::a_root_that_resolved_before_and_now_fails_pauses |
| 85 | 1253 | run: brand-new account does not pause the others, resolved_roots recorded | sync::tests::brand_new_account_does_not_pause_the_others |
| 86 | 1257 | 3 accounts: status json lists every account in order | claude::status::tests::three_accounts_keep_their_order_and_their_own_pending_count |
| 87 | 1262 | 3 accounts: open launches the third by id | open::tests::with_three_accounts_open_launches_the_one_asked_for_by_id |
| 88 | 1264 | open: unknown id errors cleanly | open::tests::an_unknown_id_errors_cleanly_and_names_the_known_ones |
| 89 | 1267 | real accounts.json: schema | not ported: reads the real agent-setup accounts.json; Lydra tests never touch real files (import is covered by claude::accounts::tests::imports_agent_setup_accounts_once) |
| 90 | 1277 | limits path honours CLAUDE_CONFIG_DIR | claude::limits::tests::paths_honour_the_config_dir_and_default_to_dot_claude |
| 91 | 1279 | limits path defaults to ~/.claude | claude::limits::tests::paths_honour_the_config_dir_and_default_to_dot_claude |
| 92 | 1281 | accounts: parsed from the accounts file in order | claude::accounts::tests::parsed_in_order_and_roundtrip |
| 93 | 1282 | accounts: color and solid, solid defaults to a darker shade | claude::frames::tests::palette_and_strip_shade_match_the_parity_fixture (the strip shade; the accounts file carries no color in Lydra) |
| 94 | 1286 | json: 5h 22% with 1h29m left: mark 70.3333, no pace warning | claude::limits::tests::matches_the_parity_fixture (case: 5h 22% with 1h29m left) |
| 95 | 1287 | json: 5h 90% at mark 50: full in 1000000 ms, hot | claude::limits::tests::matches_the_parity_fixture (case: 5h 90% at mark 50) |
| 96 | 1288 | json: 5h 40% at mark 30: pace gives warn | claude::limits::tests::matches_the_parity_fixture (case: 5h 40% at mark 30) |
| 97 | 1289 | json: level thresholds 60 and 85, 168 h span | claude::limits::tests::matches_the_parity_fixture (cases: level 60, 59, 85 and the 168 h span) |
| 98 | 1291 | json: no resetsAt | claude::limits::tests::matches_the_parity_fixture (case: no resetsAt) |
| 99 | 1302 | json: account shape | claude::limits::tests::matches_the_parity_fixture (full file case: state, at, plan); claude::status::tests::a_usage_band_account_shows_limits_plan_frame_and_split (label, side, plan, at, state); claude::status::tests::new_count_is_the_pending_records_of_a_running_account (newCount) |
| 100 | 1304 | json: limit order and fields | claude::limits::tests::matches_the_parity_fixture (case: full file, order 5-hour, Fable, 7-day) |
| 101 | 1306 | json: split and weekly alert | claude::limits::tests::matches_the_parity_fixture (cases: full file split, split rest rounded once, two shares: Opus 3%, Fable 7%, other 40%, no share, no split) |
| 102 | 1307 | json: unreadable file | claude::limits::tests::matches_the_parity_fixture (case: unreadable file) and claude::limits::tests::read_reports_no_data_for_a_missing_file_and_reads_a_real_one |
| 103 | 1311 | json: past-reset windows dropped, 5h included | claude::limits::tests::matches_the_parity_fixture (case: past-reset windows dropped) |
| 104 | 1314 | json: stale reading has no pace; fallback label title-cases each word | claude::limits::tests::matches_the_parity_fixture (cases: stale reading, fallback label, non-number at is stale, duplicate kinds keep the first live entry); no_data for an empty list or unknown kinds is in the same test |
| 105 | 1319 | f'json: staleness boundary at={at_}' | claude::limits::tests::matches_the_parity_fixture (cases: staleness boundary 179999, 180000, no at) |
| 106 | 1321 | json: non-finite percent rejected | claude::limits::tests::json_without_a_finite_number_is_unreadable |
| 107 | 1323 | json: huge number rejected | claude::limits::tests::json_without_a_finite_number_is_unreadable |
| 108 | 1325 | json: no_data | claude::limits::tests::read_reports_no_data_for_a_missing_file_and_reads_a_real_one |
| 109 | 1328 | frame: status seeds the file from accounts.json | claude::frames::tests::seeding_is_explicit_writes_once_and_never_overwrites (Lydra seeds by an explicit call; reading never writes: claude::frames::tests::reading_a_missing_or_invalid_frame_never_writes) |
| 110 | 1331 | frame: status reads the file over accounts.json | claude::frames::tests::frame_files_match_the_parity_fixture (a valid file is read); claude::status::tests::a_usage_band_account_shows_limits_plan_frame_and_split (the file wins over the defaults) |
| 111 | 1332 | frame: --frame without a label keeps label and side | claude::frames::tests::set_keeps_label_and_side_or_refuses |
| 112 | 1333 | frame: --frame writes label and color | claude::frames::tests::set_keeps_label_and_side_or_refuses |
| 113 | 1334 | frame: bad color, label or account is refused | claude::frames::tests::set_keeps_label_and_side_or_refuses (bad color and label; an unknown account is task 3.1 and 3.4, by id) |
| 114 | 1337 | frame: invalid file ignored (falls back to accounts.json) and not overwritten | claude::frames::tests::reading_a_missing_or_invalid_frame_never_writes ; claude::status::tests::an_invalid_frame_file_falls_back_to_defaults_and_is_not_overwritten |
| 115 | 1339 | frame: --frame creates a missing file, side right | claude::frames::tests::set_keeps_label_and_side_or_refuses (missing file, side right) |
| 116 | 1341 | proc_start of this process is within 1 s of now | claude::process::tests::exact_start_of_this_process_is_close_to_the_sysinfo_start (macOS only) |

## Review fixes with no Python row

Checks added after review of the Rust core. They cover behaviour the Python self-test never checked.

| Finding | Rust test |
|---|---|
| B1 backup keeps its own mtime | claude::records::tests::a_backup_of_an_old_record_survives_the_next_prune |
| B2 unreadable command line fails closed | claude::process::tests::a_main_exe_with_no_args_counts_every_root_as_running; claude::process::tests::a_process_named_claude_with_a_foreign_exe_counts_every_root_as_running |
| F1 lone surrogate, byte-preserving rewrite | claude::records::tests::a_lone_surrogate_escape_is_a_valid_record; claude::scratch::tests::a_rewrite_keeps_every_byte_except_the_changed_path; claude::scratch::tests::an_untouched_record_stays_byte_identical |
| F2 clash names never collide | claude::records::tests::a_third_removed_copy_in_the_same_second_keeps_all_three; claude::scratch::tests::a_second_dupe_clash_in_the_same_second_keeps_every_copy |
| F4 real symlinks, failed link leaves no dupe | claude::process::tests::a_flag_and_a_root_naming_one_folder_through_a_symlink_match_both_ways; claude::scratch::tests::a_failed_link_leaves_scratch_dupes_empty |
| F5 root keys are real paths | sync::tests::a_trailing_slash_or_symlinked_data_dir_keeps_the_resolved_before_rule; claude::accounts::tests::load_trims_a_trailing_slash_from_the_data_dir |
| F6 written saved after the record step | sync::tests::a_later_step_error_keeps_the_written_entries |
| F7 Windows birth time | not tested: Windows only, see the `shortcut:` comment on `change_time` |

## Three-way record merge (issue #1)

Lydra goes past the Python script here. Python keeps whole-record-wins; Lydra merges per top-level key against the base each folder held after the last pass. Newest-wins stays as the fallback when no base exists.

| Behaviour | Rust test |
|---|---|
| A rename in one account and a new turn in the other both survive | claude::records::tests::a_rename_in_one_account_and_a_new_turn_in_the_other_both_survive |
| One key changed on both sides goes to the greater `lastActivityAt` | claude::records::tests::the_same_key_changed_on_both_sides_goes_to_the_greater_last_activity |
| No base: newest whole record wins, then bases are saved | claude::records::tests::without_a_base_the_newest_whole_record_wins_and_bases_are_saved |
| Scratch paths keep each account's own form | claude::records::tests::a_scratch_path_keeps_each_accounts_own_form_after_a_merge |
| A running destination defers the merge and keeps its base | claude::records::tests::a_running_destination_defers_a_pending_merge_and_keeps_its_base |
| A delete marker removes the bases | claude::records::tests::a_delete_marker_removes_the_bases |
| Dry run writes no record and no base | claude::records::tests::dry_run_writes_no_record_and_no_base |
| An unchanged pass writes nothing (content compare) | claude::records::tests::a_pass_with_nothing_changed_writes_nothing_even_when_mtimes_differ |

## Per-root keys

No Python counterpart. Claude resumes a chat marked with an interruption key at launch, so these keys never cross roots (`ROOT_OWN_KEYS` in `records.rs`).

| Behaviour | Rust test |
|---|---|
| An account outside the group is never read, written or able to pause the pass (Rust only, no Python check) | sync::tests::an_account_outside_the_group_is_never_read_written_or_able_to_pause |
| A new record is copied without the mark | claude::records::tests::a_new_record_is_copied_without_the_interruption_mark |
| A mark set in one root stays there, and the next pass writes nothing | claude::records::tests::a_mark_set_in_one_root_never_reaches_the_other_and_the_pass_settles |
| A root's own mark survives a merge of another key | claude::records::tests::a_roots_own_mark_survives_a_merge_of_another_key |
| No base: a newer record keeps the destination's own mark | claude::records::tests::without_a_base_a_newer_record_keeps_the_destinations_own_mark |
| Records that differ only in these keys converge and save bases | claude::records::tests::records_that_differ_only_in_root_keys_converge_and_save_bases |
