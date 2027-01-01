//! Compile line-oriented workflows into the existing, persistent automation model.
use super::*;
use ao_core::workflow::route;

#[derive(Deserialize)]
pub(super) struct Source {
    source: String,
}

pub(super) async fn compile(
    State(ctx): State<Ctx>,
    Json(input): Json<Source>,
) -> ApiResult<Json<Value>> {
    let mut a = parse(&input.source).map_err(ApiError::bad)?;
    let dangerous = steps::dangerous_steps(&ctx, &a.actions);
    // Validate the complete plan, but never grant approval in a preview.
    a.allow_dangerous = true;
    validate(&ctx, &a)?;
    a.allow_dangerous = false;
    Ok(Json(json!({"automation":a,"dangerous":dangerous})))
}

fn split(s: &str) -> (&str, &str) {
    s.split_once(char::is_whitespace)
        .map(|(a, b)| (a, b.trim_start()))
        .unwrap_or((s, ""))
}

fn seconds(s: &str) -> Result<u64, String> {
    s.parse::<u64>()
        .ok()
        .filter(|n| *n <= 31_536_000)
        .ok_or_else(|| "Expected seconds from 0 to 31536000".into())
}

fn metric(s: &str, hold: bool) -> Result<Value, String> {
    let (path, rest) = split(s);
    let (op, raw) = split(rest);
    let (raw, delay) = match raw.rsplit_once(" for ") {
        Some((v, d)) if hold && !d.ends_with('"') => (v, seconds(d)?),
        _ => (raw, 0),
    };
    let value: Value =
        serde_json::from_str(raw).map_err(|_| "Expected a number, boolean or quoted string")?;
    if !(value.is_number() || value.is_boolean() || value.is_string()) || !path.contains('.') {
        return Err("Expected topic.field, comparison and scalar value".into());
    }
    Ok(json!({"type":"metric","path":path,"op":op,"value":value,"for_s":delay}))
}

fn trigger(key: &str, s: &str) -> Result<Trigger, String> {
    let (first, rest) = split(s);
    let v = match key {
        "at" => {
            parse_hm(first).ok_or("Expected HH:MM")?;
            if parse_date(rest).is_some() {
                json!({"type":"schedule","time":first,"date":rest})
            } else {
                let days: Vec<_> = rest.split_whitespace().collect();
                if !days.iter().all(|d| DOW.contains(d)) {
                    return Err("Expected weekdays (mon tue …) or YYYY-MM-DD".into());
                }
                json!({"type":"schedule","time":first,"weekdays":days})
            }
        }
        "cron" => {
            Cron::parse(s)?;
            json!({"type":"schedule","cron":s})
        }
        "when" => metric(s, true)?,
        "on" if first == "power" => json!({"type":"power","on":rest}),
        "on" if first == "event" => {
            let (topic, filter) = split(rest);
            let contains = if filter.is_empty() {
                None
            } else {
                Some(
                    filter
                        .strip_prefix("contains ")
                        .ok_or("Expected contains followed by text")?,
                )
            };
            json!({"type":"event","topic":topic,"contains":contains})
        }
        "on" if first == "calendar" => {
            let (edge, offset) = split(rest);
            let minutes = if offset.is_empty() {
                0
            } else {
                offset
                    .parse::<i32>()
                    .map_err(|_| "Expected signed minutes")?
            };
            json!({"type":"calendar","edge":edge,"offset_min":minutes})
        }
        "manual" if s.is_empty() => json!({"type":"manual"}),
        _ => return Err(format!("Unknown instruction: {key} {first}")),
    };
    serde_json::from_value(v).map_err(|e| e.to_string())
}

fn parse(source: &str) -> Result<Automation, String> {
    if source.len() > 32768 {
        return Err("Workflow exceeds 32 KiB".into());
    }
    let mut name = None;
    let mut start = None;
    let mut conditions: Vec<Condition> = vec![];
    let mut actions = vec![];
    let mut delay = None;
    let mut cooldown = None;
    let mut notify = false;
    for (i, line) in source.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, s) = split(line);
        let mut instruction = || -> Result<(), String> {
            match key {
                "name" if name.is_none() && !s.is_empty() => name = Some(s),
                "notify" if s.is_empty() && !notify => notify = true,
                "cooldown" if cooldown.is_none() => cooldown = Some(seconds(s)?),
                "if" => {
                    let (kind, args) = split(s);
                    let v = match kind {
                        "time" => {
                            let (from, to) = split(args);
                            json!({"type":"time","from":from,"to":to})
                        }
                        "power" if matches!(args, "battery" | "plugged") => {
                            json!({"type":"power","on":args})
                        }
                        _ => metric(s, false)?,
                    };
                    conditions.push(serde_json::from_value(v).map_err(|e| e.to_string())?);
                }
                "wait" if delay.is_none() => {
                    let n = seconds(s)?;
                    if n > 3600 {
                        return Err("Maximum wait is 3600 seconds".into());
                    }
                    delay = Some(n as f64);
                }
                "do" | "POST" | "PUT" | "DELETE" => {
                    let (id, raw) = split(s);
                    let args = if raw.is_empty() {
                        json!({})
                    } else {
                        serde_json::from_str(raw).map_err(|e| format!("Invalid JSON: {e}"))?
                    };
                    if !args.is_object() {
                        return Err("Expected a JSON object".into());
                    }
                    let mut action = if key == "do" {
                        if matches!(
                            id,
                            "workflow.request" | "automations.create" | "automation.run"
                        ) {
                            return Err("Use a direct command instead".into());
                        }
                        step(id, args)
                    } else {
                        route(key, id)?;
                        step(
                            "workflow.request",
                            json!({"method":key,"path":id,"body":args}),
                        )
                    };
                    action.delay_s = delay.take();
                    actions.push(action);
                }
                _ if start.is_none() => start = Some(trigger(key, s)?),
                _ => return Err(format!("Unknown or duplicate instruction: {key}")),
            }
            Ok(())
        };
        instruction().map_err(|e| format!("Line {}: {e}", i + 1))?;
    }
    if delay.is_some() || actions.is_empty() {
        return Err("Expected an action".into());
    }
    let mut a = tpl(
        "",
        name.ok_or("Add a name")?,
        "",
        start.ok_or("Add a trigger")?,
        actions,
        cooldown.unwrap_or(60),
        false,
    );
    a.template = None;
    a.description = None;
    a.conditions = conditions;
    a.notify = notify;
    Ok(a)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn schedules_and_actions() {
        let a=parse("name Evening\nat 20:30 mon tue\nif power plugged\ndo audio.mute {\"muted\":true}\nwait 2\nPOST /media/pause\nnotify").unwrap();
        assert!(!a.enabled && !a.allow_dangerous && a.notify);
        assert_eq!(a.actions[1].delay_s, Some(2.0));
        assert_eq!(a.actions[1].args["path"], "/media/pause");
        assert_eq!(a.conditions.len(), 1);
        assert!(one_shot(
            &parse("name Once\nat 08:00 2027-03-15\ndo test")
                .unwrap()
                .trigger
        ));
    }
    #[test]
    fn automatic() {
        let a=parse("name Hot\nwhen system.cpu.usage >= 85 for 30\nif time 23:00 06:00\ncooldown 120\ndo test").unwrap();
        assert!(matches!(a.trigger, Trigger::Metric { for_s: 30, .. }));
        assert_eq!(a.cooldown_s, 120);
        for t in [
            "cron */5 * * * *",
            "on calendar start -5",
            "on power battery",
            "on event alert contains hot",
        ] {
            parse(&format!("name Test\n{t}\ndo test")).unwrap();
        }
    }
    #[test]
    fn reject_invalid() {
        for bad in [
            "at 25:00",
            "at 10:00 someday",
            "on power ac",
            "manual\nmanual",
            "manual\nPOST /tokens",
            "manual\ndo test []",
            "manual\nwait 3601",
            "manual\nnope",
        ] {
            assert!(parse(&format!("name Test\n{bad}\ndo test"))
                .unwrap_err()
                .contains("Line"));
        }
    }
}
