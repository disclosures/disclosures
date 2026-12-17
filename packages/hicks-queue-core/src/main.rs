use std::io::{self, BufRead, Write};

use hicks_queue_core::{Lane, LaneKey, QueueEngine, Rect, Role, WindowId};

fn extract_str<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("\"{}\"", key);
    let pos = line.find(&needle)?;
    let rest = &line[pos + needle.len()..];
    let colon = rest.find(':')?;
    let after = rest[colon + 1..].trim_start();
    if !after.starts_with('"') {
        return None;
    }
    let body = &after[1..];
    let end = body.find('"')?;
    Some(&body[..end])
}

fn extract_number<T: std::str::FromStr>(line: &str, key: &str) -> Option<T> {
    let needle = format!("\"{}\"", key);
    let pos = line.find(&needle)?;
    let rest = &line[pos + needle.len()..];
    let colon = rest.find(':')?;
    let after = rest[colon + 1..].trim_start();
    let end = after
        .find(|c: char| !(c.is_ascii_digit() || c == '-'))
        .unwrap_or(after.len());
    if end == 0 {
        return None;
    }
    after[..end].parse::<T>().ok()
}

fn extract_u64_array(line: &str, key: &str) -> Option<Vec<u64>> {
    let needle = format!("\"{}\"", key);
    let pos = line.find(&needle)?;
    let rest = &line[pos + needle.len()..];
    let open = rest.find('[')?;
    let close = rest[open + 1..].find(']')?;
    let inner = &rest[open + 1..open + 1 + close];
    let mut out = Vec::new();
    for part in inner.split(',') {
        let trimmed = part.trim();
        if !trimmed.is_empty() {
            if let Ok(v) = trimmed.parse::<u64>() {
                out.push(v);
            }
        }
    }
    Some(out)
}

fn json_opt_vec(slots: &[Option<WindowId>]) -> String {
    let items: Vec<String> = slots
        .iter()
        .map(|s| match s {
            Some(v) => v.to_string(),
            None => "null".to_string(),
        })
        .collect();
    format!("[{}]", items.join(","))
}

fn json_u64_vec(items: &[WindowId]) -> String {
    let parts: Vec<String> = items.iter().map(|v| v.to_string()).collect();
    format!("[{}]", parts.join(","))
}

fn json_lane(lane: &Lane) -> String {
    format!(
        "{{\"slots\":{},\"waiting\":{}}}",
        json_opt_vec(&lane.slots),
        json_u64_vec(&lane.waiting)
    )
}

fn json_rect(r: Rect) -> String {
    format!(
        "{{\"x\":{},\"y\":{},\"width\":{},\"height\":{}}}",
        r.x, r.y, r.width, r.height
    )
}

fn json_state(engine: &QueueEngine) -> String {
    format!(
        "{{\"focus\":{},\"reference\":{},\"pinned\":{},\"pinCollapsed\":{},\"focusRatio\":{:.6},\"topRatio\":{:.6}}}",
        json_lane(&engine.focus),
        json_lane(&engine.reference),
        json_lane(&engine.pinned),
        engine.pin_collapsed,
        engine.focus_ratio,
        engine.top_ratio
    )
}

fn parse_lane_key(name: &str) -> Option<LaneKey> {
    match name {
        "focus" => Some(LaneKey::Focus),
        "reference" => Some(LaneKey::Reference),
        "pinned" => Some(LaneKey::Pinned),
        _ => None,
    }
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut engine = QueueEngine::new();

    for line in stdin.lock().lines() {
        let Ok(raw) = line else { break };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let op = extract_str(trimmed, "op").unwrap_or("state");
        match op {
            "start" => {
                let visible = extract_u64_array(trimmed, "visible").unwrap_or_default();
                let active = extract_number::<WindowId>(trimmed, "active");
                engine.start(&visible, active);
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "designate" => {
                if let (Some(win), Some(role_name)) = (
                    extract_number::<WindowId>(trimmed, "win"),
                    extract_str(trimmed, "role"),
                ) {
                    let slot = extract_number::<usize>(trimmed, "slot");
                    let role = match role_name {
                        "focus" => Role::Focus,
                        "reference" => Role::Reference(slot),
                        _ => Role::Pinned,
                    };
                    engine.designate(win, role);
                }
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "minimize" => {
                if let Some(win) = extract_number::<WindowId>(trimmed, "win") {
                    engine.minimize(win);
                }
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "unminimize" => {
                if let Some(win) = extract_number::<WindowId>(trimmed, "win") {
                    engine.unminimize(win);
                }
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "cycle" => {
                if let Some(key) = extract_str(trimmed, "lane").and_then(parse_lane_key) {
                    engine.cycle(key);
                }
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "swap" => {
                if let Some(win) = extract_number::<WindowId>(trimmed, "win") {
                    engine.swap_reference(win);
                }
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "toggle_split" => {
                engine.toggle_split();
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "toggle_ratio" => {
                engine.toggle_focus_ratio();
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "unpin" => {
                if let Some(win) = extract_number::<WindowId>(trimmed, "win") {
                    engine.unpin(win);
                }
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "close" => {
                if let Some(win) = extract_number::<WindowId>(trimmed, "win") {
                    engine.close(win);
                }
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "snapshot" => {
                engine.push_snapshot();
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "undo" => {
                let eligible = extract_u64_array(trimmed, "eligible").unwrap_or_else(|| {
                    engine
                        .focus
                        .active_windows()
                        .into_iter()
                        .chain(engine.focus.waiting.iter().copied())
                        .chain(engine.reference.active_windows())
                        .chain(engine.reference.waiting.iter().copied())
                        .collect()
                });
                let pins = extract_u64_array(trimmed, "pins").unwrap_or_else(|| {
                    engine
                        .pinned
                        .active_windows()
                        .into_iter()
                        .chain(engine.pinned.waiting.iter().copied())
                        .collect()
                });
                engine.undo(&eligible, &pins);
                let _ = writeln!(out, "{}", json_state(&engine));
            }
            "geometry" => {
                let area = Rect {
                    x: extract_number::<i32>(trimmed, "x").unwrap_or(0),
                    y: extract_number::<i32>(trimmed, "y").unwrap_or(0),
                    width: extract_number::<i32>(trimmed, "width").unwrap_or(1200),
                    height: extract_number::<i32>(trimmed, "height").unwrap_or(800),
                };
                let pref = extract_number::<i32>(trimmed, "sidebarPref").unwrap_or(400);
                let actual = extract_number::<i32>(trimmed, "sidebarActual");
                let geom = engine.compute_layout(area, pref, actual, 28, 8);
                let focus_json = match geom.focus {
                    Some((id, r)) => format!("{{\"win\":{},\"rect\":{}}}", id, json_rect(r)),
                    None => "null".to_string(),
                };
                let refs_json: Vec<String> = geom
                    .references
                    .iter()
                    .map(|(id, r)| format!("{{\"win\":{},\"rect\":{}}}", id, json_rect(*r)))
                    .collect();
                let _ = writeln!(
                    out,
                    "{{\"queueArea\":{},\"focus\":{},\"references\":[{}],\"sidebarReserved\":{}}}",
                    json_rect(geom.queue_area),
                    focus_json,
                    refs_json.join(","),
                    geom.sidebar_reserved
                );
            }
            _ => {
                let _ = writeln!(out, "{}", json_state(&engine));
            }
        }
        let _ = out.flush();
    }
}
