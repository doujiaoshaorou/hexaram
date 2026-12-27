//! Seasons use the major component of the actual match version. The queue's
//! seasonId is often zero and a calendar rollover can precede the new patch.
use crate::lcu::api::match_history::MatchHistory;
use serde_json::Value;
use std::collections::BTreeMap;

fn number(version: &str) -> i32 {
    fn parse(version: &str) -> Option<i32> {
        let mut parts = version.trim().split('.');
        let major = parts.next()?;
        let minor = parts.next()?;
        let digits = |p: &str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit());
        if major.len() > 2
            || !digits(major)
            || !digits(minor)
            || major.starts_with('0')
            || minor.starts_with('0')
            || !parts.all(digits)
        {
            return None;
        }
        major.parse().ok()
    }
    parse(version).unwrap_or(-1)
}

pub(super) fn matches(version: &str, selection: Option<i32>) -> bool {
    match selection {
        None | Some(0) => true,
        Some(id) => number(version) == id,
    }
}

pub(super) fn recent(
    source: &MatchHistory,
    count: usize,
    queue: i32,
    selection: Option<i32>,
) -> MatchHistory {
    // Keep the shared cache independent of the selection. Take the window only
    // after filtering and clone just the rows that the caller will actually see.
    let mut out = MatchHistory {
        platform_id: source.platform_id.clone(),
        beg_index: source.beg_index,
        end_index: source.end_index,
        ..Default::default()
    };
    out.games.games = source
        .games
        .games
        .iter()
        .filter(|g| {
            matches!(g.queue_id, 2400 | 2410 | 2450)
                && (queue == 0 || queue == g.queue_id)
                && matches(&g.game_detail.game_version, selection)
                && !g
                    .participants
                    .iter()
                    .chain(g.game_detail.participants.iter())
                    .any(|p| p.stats.game_ended_in_early_surrender)
        })
        .take(count)
        .cloned()
        .collect();
    out
}

fn key(counter: &Value, records: &BTreeMap<i64, Value>) -> Option<String> {
    let game = records.get(&counter["gameId"].as_i64()?)?;
    let queue = game["queueId"].as_i64()?;
    if !matches!(queue, 2400 | 2410 | 2450) || counter["queueId"] != queue {
        return None;
    }
    let season = number(game["gameVersion"].as_str()?);
    (season > 0).then(|| format!("{season}:{queue}"))
}

// Keep the original clientSummary for backward compatibility. Seed the history
// from that field the first time a different mode or season finishes a game.
pub(super) fn record(doc: &mut Value, records: &BTreeMap<i64, Value>, next: Value) -> bool {
    let previous = &doc["clientSummary"];
    let same = |a: &Value, b: &Value| {
        ["gameId", "wins", "losses", "queueId"]
            .iter()
            .all(|k| a[*k] == b[*k])
    };
    if same(previous, &next) {
        return false;
    }
    // A delayed result from another queue can fill a missing history entry,
    // but must never move the overall last observation backwards.
    let latest = previous["gameCreation"].as_i64() <= next["gameCreation"].as_i64();
    if !latest && (key(&next, records).is_none() || key(previous, records) == key(&next, records)) {
        return false;
    }
    let mut changed = false;
    let previous = previous.clone();
    for counter in [&previous, &next] {
        let Some(k) = key(counter, records) else {
            continue;
        };
        if doc["clientSummaries"].is_null() {
            doc["clientSummaries"] = Value::Object(Default::default());
        }
        if let Some(history) = doc["clientSummaries"].as_object_mut() {
            if history.get(&k).is_none_or(|saved| {
                !same(saved, counter)
                    && saved["gameCreation"].as_i64() <= counter["gameCreation"].as_i64()
            }) {
                history.insert(k, counter.clone());
                changed = true;
            }
        }
    }
    if latest {
        doc["clientSummary"] = next;
    }
    latest || changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::BTreeMap;

    #[test]
    fn internal_versions_keep_distinct_seasons_and_isolate_unknowns() {
        for (patch, expected) in [
            ("15.24.123", 15),
            ("16.1", 16),
            ("17.2.1.22", 17),
            ("16.", -1),
            ("16", -1),
            ("16.foo", -1),
            ("", -1),
            ("0.0", -1),
        ] {
            assert_eq!(number(patch), expected);
        }
        assert!(matches("16.7", Some(16)));
        assert!(!matches("15.24", Some(16)));
        assert!(!matches("", Some(16)));
        assert!(matches("", Some(-1)));
        assert!(matches("15.24", None));
        assert!(matches("", Some(0)));
    }

    #[test]
    fn season_and_queue_filter_precede_the_recent_window() {
        use crate::lcu::api::match_history::Game;
        let mut source = MatchHistory::default();
        for (id, version, queue) in [
            (7, "16.2", 2400),
            (6, "15.24", 2410),
            (5, "", 2400),
            (4, "15.24", 2400),
            (3, "15.23", 2400),
        ] {
            let mut g = Game {
                game_id: id,
                queue_id: queue,
                ..Default::default()
            };
            std::sync::Arc::make_mut(&mut g.game_detail).game_version = version.to_owned();
            source.games.games.push(g);
        }
        let selected = recent(&source, 1, 2400, Some(15));
        assert_eq!(selected.games.games.len(), 1);
        assert_eq!(selected.games.games[0].game_id, 4);
        assert_eq!(recent(&source, 2, 0, Some(-1)).games.games[0].game_id, 5);
        assert_eq!(recent(&source, 1, 0, None).games.games[0].game_id, 7);
        assert_eq!(source.games.games.len(), 5);
    }

    #[test]
    fn a_delayed_other_queue_retains_its_counter_without_replacing_the_latest_match() {
        let games = BTreeMap::from([
            (
                41,
                json!({"gameId":41,"queueId":2410,"gameVersion":"16.20"}),
            ),
            (
                42,
                json!({"gameId":42,"queueId":2400,"gameVersion":"16.20"}),
            ),
        ]);
        let newer = json!({"gameId":42,"queueId":2400,"gameCreation":4200,"wins":11,"losses":8});
        let delayed = json!({"gameId":41,"queueId":2410,"gameCreation":4100,"wins":5,"losses":4});
        let mut doc = json!({"clientSummary":newer});
        assert!(record(&mut doc, &games, delayed.clone()));
        assert_eq!(doc["clientSummary"], newer);
        assert_eq!(doc["clientSummaries"]["16:2410"], delayed);
        assert_eq!(doc["clientSummaries"]["16:2400"], newer);
        assert!(!record(&mut doc, &games, delayed));
    }

    #[test]
    fn counter_history_keeps_the_most_recent_observation_per_season_and_queue() {
        let records = BTreeMap::from([
            (
                1,
                json!({"gameId":1,"queueId":2400,"gameVersion":"15.24","gameCreation":10}),
            ),
            (
                2,
                json!({"gameId":2,"queueId":2400,"gameVersion":"16.1","gameCreation":20}),
            ),
            (
                3,
                json!({"gameId":3,"queueId":2410,"gameVersion":"16.2","gameCreation":30}),
            ),
            (
                4,
                json!({"gameId":4,"queueId":2400,"gameVersion":"16.24","gameCreation":40}),
            ),
        ]);
        let counter = |id, queue| json!({"gameId":id,"queueId":queue,"wins":id,"losses":2,"gameCreation":id*10});
        let mut doc = json!({"clientSummary":counter(1,2400)});
        assert!(record(&mut doc, &records, counter(2, 2400)));
        assert!(record(&mut doc, &records, counter(3, 2410)));
        assert!(record(&mut doc, &records, counter(4, 2400)));
        assert!(!record(&mut doc, &records, counter(4, 2400)));
        assert!(!record(&mut doc, &records, counter(2, 2400)));
        assert_eq!(doc["clientSummary"]["gameId"], 4);
        let by_queue = &doc["clientSummaries"];
        assert_eq!(by_queue["15:2400"]["gameId"], 1);
        assert_eq!(by_queue["16:2400"]["gameId"], 4);
        assert_eq!(by_queue["16:2410"]["gameId"], 3);
        assert_eq!(by_queue.as_object().unwrap().len(), 3);
    }
}
