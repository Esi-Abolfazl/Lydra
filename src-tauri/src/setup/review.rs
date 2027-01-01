//! The Retro settings (macOS and Linux): from the review's view, and the calls of the window that apply them.
use super::{field, option, value};
use crate::tools::{self, Op, CLAUDE_MODELS, GEMINI_MODELS, REVIEWS};
use hub::setup_api::Changes;
use serde_json::{json, Map, Value};

const OLDER: &str = "An older Retro runs on this computer. Open Retro in Lydra and choose Move it to Lydra first.";
const ABOUT: &str = "Looks back at your sessions and suggests changes to rules, skills and notes.";
const ALL_OFF: &str = "Keep one review on, or disable Retro.";
const WEEK: [(&str, &str); 7] = [("monday", "Monday"), ("tuesday", "Tuesday"), ("wednesday", "Wednesday"), ("thursday", "Thursday"),
    ("friday", "Friday"), ("saturday", "Saturday"), ("sunday", "Sunday")];
const BOTH_OFF: &str = "Keep one of them on, or disable Retro.";

/// The listed choices, and the saved one when the list does not hold it (a full model name set by hand).
fn options(mut all: Vec<Value>, saved: &str) -> Vec<Value> {
    if !all.iter().any(|o| o["id"] == saved) {
        all.push(option(saved, saved));
    }
    all
}

/// The hub or the script did not answer, so the view says nothing about the settings: ask again later.
pub fn unanswered(view: &Value) -> bool {
    let state = view["state"].as_str().unwrap_or("missing");
    state == "needsHub" || (view["data"].is_null() && !matches!(state, "missing" | "needsClaude" | "older"))
}

/// The published settings and the steps only the owner can do, from the review's view. `codex` is the model list
/// of the user's plan, None when unknown. `chatgpt_in`: `codex` is known to be signed in.
pub fn fields(view: &Value, codex: Option<&[Value]>, chatgpt_in: bool) -> (Vec<Value>, Vec<String>) {
    let state = view["state"].as_str().unwrap_or("missing");
    let config = &view["data"]["config"];
    let problem = view["problem"].as_str();
    match state {
        "missing" if !view["older"].is_null() => return (vec![], vec![OLDER.into()]),
        "missing" => {
            let on = field("review.enabled".into(), "Retro", "Retro", "bool", json!(false), ABOUT, json!({}));
            return (vec![on], vec!["Retro's other settings can be asked for once it is on.".into()]);
        }
        "needsHub" => return (vec![], vec![problem.unwrap_or("Turn on the background hub in Lydra.").into()]),
        "needsClaude" => return (vec![], vec!["Install Claude Code, Codex, Gemini CLI or Antigravity: Retro needs one of them.".into()]),
        _ if config.is_null() => {
            let why = if state == "older" { OLDER } else { problem.unwrap_or("Open Retro in Lydra: its settings cannot be read.") };
            return (vec![], vec![why.into()]);
        }
        _ => {}
    }
    let locked = (state == "older").then_some(OLDER);
    let mut out = vec![];
    let mut add = |key: &str, label: &str, kind: &str, value: Value, help: &str, more: Value| {
        let mut f = field(format!("review.{key}"), "Retro", label, kind, value, help, more);
        f["locked"] = json!(locked);
        out.push(f);
    };
    add("enabled", "Retro", "bool", json!(state == "on"), ABOUT, json!({}));
    let time = view["time"].as_str().unwrap_or(REVIEWS[0].time);
    add("time", "Review time", "time", json!(time), "When the daily review starts, in this computer's time.", json!({}));
    // Null while the package still runs every review in one job.
    for r in view["reviews"].as_array().into_iter().flatten() {
        let (Some(mode), Some(time)) = (r["mode"].as_str(), r["time"].as_str()) else { continue };
        let (name, about) = match mode {
            "daily" => ("Daily review", "Each day, reads your new sessions."),
            "weekly" => ("Weekly review", "Each week, looks for what keeps coming back in your sessions."),
            "monthly" => ("Monthly review", "Each month, checks your rules and notes."),
            _ => ("Project checkup", "Each week, Claude reads the code of the project you used most and suggests cleanup work. Needs a project folder."),
        };
        add(&format!("{mode}.on"), name, "bool", r["on"].clone(), about, json!({}));
        if mode == "daily" {
            continue;
        }
        let day = r["day"].as_u64().unwrap_or(1);
        if mode == "monthly" {
            add("monthly.day", "Monthly review day", "number", json!(day), "The day of the month. A shorter month uses its last day.", json!({ "min": 1, "max": 31 }));
        } else {
            let options: Vec<Value> = WEEK.iter().map(|(id, name)| option(id, name)).collect();
            let day = WEEK[(day as usize).clamp(1, 7) - 1].0;
            add(&format!("{mode}.day"), &format!("{name} day"), "choice", json!(day), "The day of the week.", json!({ "options": options }));
        }
        add(&format!("{mode}.time"), &format!("{name} time"), "time", json!(time), "In this computer's time.", json!({}));
    }
    add("notices", "Tell me in a new Claude session", "bool", config["notices"].clone(), "A new Claude session says that proposals wait.", json!({}));

    let efforts = json!({ "options": [option("low", "Low"), option("medium", "Medium"), option("high", "High")] });
    let claude: Vec<Value> = CLAUDE_MODELS.iter().map(|(id, name)| option(id, name)).collect();
    let mut chatgpt = vec![option("sol", "Sol, the newest")];
    chatgpt.extend(codex.unwrap_or_default().iter().filter_map(|m| Some(option(m["id"].as_str()?, m["name"].as_str()?))));
    let gemini: Vec<Value> = GEMINI_MODELS.iter().map(|(id, name)| option(id, name)).collect();
    for (by, name, list) in [("claude", "Claude", claude), ("chatgpt", "ChatGPT", chatgpt), ("gemini", "Gemini", gemini)] {
        let brand = &config[by];
        if brand.is_null() {
            continue;
        }
        let reads = format!("{name} reviews your {name} sessions only, and uses your {name} plan.");
        add(&format!("{by}.on"), &format!("{name} sessions"), "bool", brand["on"].clone(), &reads, json!({}));
        let model = brand["model"].as_str().unwrap_or_default();
        add(&format!("{by}.model"), &format!("{name} model"), "choice", json!(model),
            &format!("The model that reads your {name} sessions, on your {name} plan."), json!({ "options": options(list, model) }));
        add(&format!("{by}.effort"), &format!("{name} effort"), "choice", brand["effort"].clone(),
            &format!("Used for your {name} sessions. More effort uses more of your {name} plan."), efforts.clone());
    }

    for (key, label, help) in [
        ("dailyCalls", "Calls in a daily review", "The most model calls in one daily review, for each active brand. One call reads up to 5 sessions. A weekly review uses 1 call, a monthly one up to 3, a project checkup 1, and applying a proposal 1."),
        ("dailyProposals", "Daily proposals", "The most new proposals from a daily review, for each active brand."),
        ("weeklyProposals", "Weekly proposals", "The most new proposals from a weekly review, for each active brand."),
        ("upkeepProposals", "Project checkup proposals", "The most new proposals from a project checkup."),
        ("notesProposals", "Monthly notes proposals", "The most new proposals about notes in a month, for each active brand."),
        ("rulesProposals", "Monthly rule proposals", "The most new proposals about rules in a month, for each active brand."),
    ] {
        // The script owns the ranges. One too old to say them offers no limits.
        if let Some([min, max]) = config["ranges"][key].as_array().map(Vec::as_slice) {
            add(&format!("limits.{key}"), label, "number", config["limits"][key].clone(), help, json!({ "min": min, "max": max }));
        }
    }
    for (key, label, help) in [
        ("workRoots", "Project folders", "The reviewer reads what is in these folders, to suggest changes to their rules and notes."),
        ("skillRoots", "Skill folders", "The reviewer reads what is in these skill folders."),
        ("ruleFiles", "Rule files", "The reviewer reads what is in these files."),
        ("excludeRoots", "Not reviewed", "A review proposes no change in these folders. The reviewer may still read what is in them."),
    ] {
        add(&format!("folders.{key}"), label, "list", config["folders"][key].clone(), help, json!({}));
    }

    let mut steps = vec![];
    // `help` is shown to the owner, so what only an agent needs is said here.
    if !matches!(state, "on" | "disabled") {
        steps.push("Retro was never on: review.time works only together with review.enabled=true.".to_string());
    }
    if view["brands"]["claude"]["signedIn"] == false && config["claude"]["on"] == true {
        steps.push("Run claude in Terminal and sign in.".into());
    }
    if !chatgpt_in {
        steps.push("To review your ChatGPT sessions, run codex login in Terminal.".into());
    }
    if view["brands"]["gemini"]["signedIn"] == false && config["gemini"]["on"] == true {
        steps.push("Run gemini in Terminal and sign in.".into());
    }
    steps.extend(["claude", "chatgpt", "gemini"].iter().filter_map(|by| view["brands"][by]["problem"].as_str().map(String::from)));
    (out, steps)
}

/// The window's own calls that make the asked values true. Every value is absolute, so a second try is harmless.
pub fn ops(view: &Value, changes: &Changes) -> Result<Vec<Op>, String> {
    let mut patch = Map::new();
    let (mut enabled, mut time) = (None, None);
    let mut reviews: Vec<Op> = vec![];
    for (key, value) in changes {
        match key.strip_prefix("review.") {
            Some("enabled") => enabled = value.as_bool(),
            Some("time") => time = value.as_str().map(String::from),
            Some(path) => match path.split_once('.').filter(|(mode, _)| REVIEWS.iter().any(|r| r.mode == *mode)) {
                Some((mode, part)) => reviews.push(review(mode, part, value)?),
                None => put(&mut patch, path, value),
            },
            None => return Err(format!("This version of Lydra cannot set {key}.")),
        }
    }
    // One that comes on goes before one that goes off: a review always stays on.
    reviews.sort_by_key(|op| matches!(op, Op::Review { on: Some(false), .. }));
    let patch = (!patch.is_empty()).then(|| Value::Object(patch));
    if enabled == Some(true) {
        reviews.push(Op::Enable { patch, time });
        return Ok(reviews);
    }
    if time.is_some() && !matches!(view["state"].as_str(), Some("on" | "disabled")) {
        return Err("A review time needs Retro to have been on. Dismiss this, then ask your agent to turn it on in the same request.".into());
    }
    let mut ops: Vec<Op> = patch.map(|patch| Op::Set { patch }).into_iter().collect();
    ops.extend(time.map(|time| Op::Review { mode: REVIEWS[0].mode.into(), on: None, day: None, time: Some(time) }));
    ops.extend(reviews);
    ops.extend((enabled == Some(false)).then_some(Op::Disable));
    Ok(ops)
}

/// `review.weekly.day` and the like.
fn review(mode: &str, part: &str, value: &Value) -> Result<Op, String> {
    let (mut on, mut day, mut time) = (None, None, None);
    match part {
        "on" => on = value.as_bool(),
        "time" => time = value.as_str().map(String::from),
        "day" => day = value.as_u64().map(|d| d as usize).or_else(|| WEEK.iter().position(|(id, _)| value == id).map(|i| i + 1)).and_then(|d| d.try_into().ok()),
        _ => return Err(format!("This version of Lydra cannot set review.{mode}.{part}.")),
    }
    Ok(Op::Review { mode: mode.into(), on, day, time })
}

/// `limits.dailyCalls` into `{"limits":{"dailyCalls":…}}`, the script's own shape.
fn put(to: &mut Map<String, Value>, path: &str, value: &Value) {
    match path.split_once('.') {
        None => {
            to.insert(path.into(), value.clone());
        }
        Some((head, rest)) => {
            if let Some(next) = to.entry(head).or_insert_with(|| json!({})).as_object_mut() {
                put(next, rest, value);
            }
        }
    }
}

/// The ChatGPT model and effort that would hold after the changes must be ones the plan offers.
pub fn pair(fields: &[Value], changes: &Changes, codex: Option<&[Value]>) -> Result<(), String> {
    const MODEL: &str = "review.chatgpt.model";
    const EFFORT: &str = "review.chatgpt.effort";
    let asked = changes.contains_key(MODEL)
        || changes.contains_key(EFFORT)
        || changes.get("review.chatgpt.on").is_some_and(|v| v == true);
    let Some(list) = codex.filter(|_| asked) else { return Ok(()) };
    let after = |key| changes.get(key).or_else(|| value(fields, key)).and_then(Value::as_str).unwrap_or_default();
    let (model, effort) = (after(MODEL), after(EFFORT));
    let id = if model == "sol" { tools::codex_sol(list) } else { Some(model) };
    let name = if model == "sol" { "Sol" } else { model };
    let Some(found) = id.and_then(|id| list.iter().find(|m| m["id"] == id)) else {
        return Err(format!("{name} is not on your ChatGPT plan. Dismiss this and ask your agent for another model."));
    };
    if !found["efforts"].as_array().is_some_and(|all| all.iter().any(|e| e == effort)) {
        return Err(format!("{name} does not offer {effort} effort. Dismiss this and ask your agent for another one."));
    }
    Ok(())
}

/// The last brand and the last review cannot be turned off: Retro has its own switch.
pub fn one_on(fields: &[Value], changes: &Changes) -> Result<(), String> {
    let off = |key: &str| changes.get(key).or_else(|| value(fields, key)).is_none_or(|v| v == false);
    let keys = ["review.claude.on", "review.chatgpt.on", "review.gemini.on"];
    if keys.iter().any(|k| changes.contains_key(*k)) && keys.into_iter().all(off) {
        return Err(BOTH_OFF.into());
    }
    let off_review = |key: &str| changes.get(key).or_else(|| value(fields, key)).is_some_and(|v| v == false);
    let keys = REVIEWS.each_ref().map(|r| format!("review.{}.on", r.mode));
    if keys.iter().any(|k| changes.contains_key(k)) && keys.iter().all(|k| off_review(k)) {
        return Err(ALL_OFF.into());
    }
    Ok(())
}
