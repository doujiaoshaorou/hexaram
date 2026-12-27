//! Client counters can disappear before the corresponding game becomes readable.
//! Hold a few minimal observations in memory until sync or recovery has a matching game.
use super::{now, season, verified_client_summary};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, VecDeque},
    sync::Mutex,
};

const RETENTION_SECS: u64 = 5 * 60;
const MAX_OBSERVATIONS: usize = 8;
struct Observation {
    seen: u64,
    region: Option<String>,
    queue: Option<i64>,
    block: Value,
}

impl Observation {
    fn matches(&self, puuid: &str, region: &str, at: u64) -> bool {
        at.saturating_sub(self.seen) <= RETENTION_SECS
            && self.region.as_deref().is_none_or(|r| r == region)
            && self.block["localPlayer"]["puuid"] == puuid
    }
}

#[derive(Default)]
struct Pending(VecDeque<Observation>);

impl Pending {
    fn expire(&mut self, at: u64) {
        self.0
            .retain(|o| at.saturating_sub(o.seen) <= RETENTION_SECS);
    }

    fn capture(&mut self, event: &Value, expected: Option<(&str, &str)>, at: u64) -> bool {
        self.expire(at);
        let player = &event["localPlayer"];
        let (Some(id), Some(puuid), Some(wins), Some(losses)) = (
            event["gameId"].as_i64(),
            player["puuid"].as_str(),
            player["wins"].as_u64(),
            player["losses"].as_u64(),
        ) else {
            return false;
        };
        let mut queue = event["queueId"].as_i64().filter(|q| *q > 0);
        let region = event["platformId"].as_str().filter(|s| !s.is_empty());
        if id <= 0
            || puuid.is_empty()
            || puuid.len() > 128
            || wins.checked_add(losses).is_none_or(|n| n == 0)
            || queue.is_some_and(|q| !matches!(q, 2400 | 2410 | 2450))
            || expected.is_some_and(|(p, r)| p != puuid || region.is_some_and(|v| v != r))
        {
            return false;
        }
        let mut region = region.or(expected.map(|(_, r)| r)).map(str::to_owned);
        let block = json!({"gameId":id,"localPlayer":{"puuid":puuid,"wins":wins,"losses":losses}});
        if let Some(pos) = self.0.iter().position(|o| {
            o.block["gameId"] == id
                && o.block["localPlayer"]["puuid"] == puuid
                && !matches!((&o.region,&region),(Some(a),Some(b)) if a!=b)
        }) {
            let previous = &mut self.0[pos];
            if previous.block == block {
                previous.region = previous.region.take().or(region);
                previous.queue = previous.queue.or(queue);
                return false;
            }
            region = region.or_else(|| previous.region.take());
            queue = queue.or(previous.queue);
            self.0.remove(pos);
        }
        if self.0.len() >= MAX_OBSERVATIONS {
            self.0.pop_front();
        }
        self.0.push_back(Observation {
            seen: at,
            region,
            queue,
            block,
        });
        true
    }

    fn latest(&mut self, puuid: &str, region: &str, at: u64) -> Option<Value> {
        self.expire(at);
        self.0
            .iter()
            .rev()
            .find(|o| o.matches(puuid, region, at))
            .map(|o| o.block.clone())
    }

    fn apply(&mut self, doc: &mut Value, games: &BTreeMap<i64, Value>, at: u64) -> bool {
        self.expire(at);
        let (Some(puuid), Some(region)) = (
            doc["account"]["puuid"].as_str(),
            doc["account"]["region"].as_str(),
        ) else {
            return false;
        };
        let mut counters = Vec::new();
        for o in self.0.iter().filter(|o| o.matches(puuid, region, at)) {
            let Some(mut counter) = verified_client_summary(&o.block, puuid, games) else {
                continue;
            };
            let Some(game) = counter["gameId"].as_i64().and_then(|id| games.get(&id)) else {
                continue;
            };
            if game["platformId"] != region
                || o.queue.is_some_and(|q| game["queueId"] != q)
                || !game["gameCreation"].as_i64().is_some_and(|t| t > 0)
                || !game["participants"].as_array().is_some_and(|players| {
                    players
                        .iter()
                        .any(|p| p["puuid"] == puuid && p["win"].is_boolean())
                })
            {
                continue;
            }
            counter["observedAt"] = json!(o.seen);
            counters.push(counter);
        }
        counters.sort_by_key(|c| c["gameCreation"].as_i64());
        let mut changed = false;
        for counter in counters {
            // Preserve each verified observation to explain later changes. A live
            // result overrides the weaker log sample for the same game.
            if let Some(id) = counter["gameId"].as_i64() {
                let key = id.to_string();
                let point = json!([counter["wins"], counter["losses"]]);
                if doc["clientChecks"][&key] != point {
                    doc["clientChecks"][key] = point;
                    changed = true;
                }
            }
            changed |= season::record(doc, games, counter)
        }
        changed
    }
}

static OBSERVED: Mutex<Pending> = Mutex::new(Pending(VecDeque::new()));

/// Never send the event, player identity or raw client data to the frontend.
pub(crate) fn observe(event: &Value) -> bool {
    OBSERVED
        .lock()
        .is_ok_and(|mut pending| pending.capture(event, None, now()))
}

pub(super) fn latest(event: Option<&Value>, puuid: &str, region: &str) -> Option<Value> {
    let mut pending = OBSERVED.lock().ok()?;
    let at = now();
    if let Some(event) = event {
        pending.capture(event, Some((puuid, region)), at);
    }
    pending.latest(puuid, region, at)
}

pub(super) fn apply(doc: &mut Value, games: &BTreeMap<i64, Value>) -> bool {
    OBSERVED
        .lock()
        .is_ok_and(|mut pending| pending.apply(doc, games, now()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::BTreeMap;

    fn event(id: i64) -> Value {
        json!({"gameId":id,"queueId":2400,"platformId":"TEST","localPlayer":{"puuid":"me","wins":17,"losses":13,"extra":"omit"},"teams":[{"extra":1}]})
    }

    fn record(id: i64) -> Value {
        json!({"gameId":id,"queueId":2400,"platformId":"TEST","gameVersion":"16.24","gameCreation":id*1000,
            "participants":[{"puuid":"me","win":true}]})
    }

    fn document() -> Value {
        json!({"account":{"region":"TEST","puuid":"me"}})
    }

    #[test]
    fn delayed_details_join_one_validated_observation_and_keep_its_actual_time() {
        let mut buffer = Pending::default();
        let mut doc = document();
        let mut games = BTreeMap::new();
        assert!(buffer.capture(&event(42), None, 100));
        assert!(!buffer.capture(&event(42), Some(("me", "TEST")), 102));
        assert!(!buffer.apply(&mut doc, &games, 115));
        assert!(doc["clientSummary"].is_null());
        let stored = buffer.latest("me", "TEST", 120).unwrap();
        assert!(stored.get("teams").is_none());
        assert!(stored["localPlayer"].get("extra").is_none());
        games.insert(42, record(42));
        assert!(buffer.apply(&mut doc, &games, 135));
        assert_eq!(doc["clientSummary"]["gameId"], 42);
        assert_eq!(doc["clientSummary"]["observedAt"], 100);
        assert_eq!(doc["clientSummaries"]["16:2400"]["wins"], 17);
        assert!(!buffer.apply(&mut doc, &games, 145));
        let mut correction = event(42);
        correction["localPlayer"]["losses"] = json!(14);
        assert!(buffer.capture(&correction, None, 150));
        assert!(buffer.apply(&mut doc, &games, 150));
        assert_eq!(doc["clientSummary"]["losses"], 14);
    }

    #[test]
    fn counters_expire_and_never_attach_to_another_account_region_or_queue() {
        let mut buffer = Pending::default();
        let mut doc = document();
        assert!(!buffer.capture(&event(42), Some(("someone", "TEST")), 50));
        assert!(!buffer.capture(&event(42), Some(("me", "OTHER")), 50));
        assert!(buffer.capture(&event(42), None, 100));
        assert!(buffer.latest("other", "TEST", 101).is_none());
        assert!(buffer.latest("me", "OTHER", 101).is_none());
        let mut wrong = record(42);
        wrong["queueId"] = json!(2410);
        assert!(!buffer.apply(&mut doc, &BTreeMap::from([(42, wrong)]), 101));
        let mut absent = record(42);
        absent["participants"][0]["puuid"] = json!("other");
        assert!(!buffer.apply(&mut doc, &BTreeMap::from([(42, absent)]), 101));
        let mut foreign = record(42);
        foreign["platformId"] = json!("OTHER");
        assert!(!buffer.apply(&mut doc, &BTreeMap::from([(42, foreign)]), 101));
        assert!(buffer.latest("me", "TEST", 401).is_none());
        assert!(!buffer.apply(&mut doc, &BTreeMap::from([(42, record(42))]), 401));
        assert!(doc["clientSummary"].is_null());
    }

    #[test]
    fn incomplete_and_repeated_events_do_not_create_refresh_loops() {
        let mut buffer = Pending::default();
        for invalid in [
            json!({}),
            event(-1),
            json!({"gameId":42,"localPlayer":{"puuid":"me","wins":0,"losses":0}}),
            json!({"gameId":42,"localPlayer":{"puuid":"me","wins":0,"losses":-1}}),
        ] {
            assert!(!buffer.capture(&invalid, None, 90));
        }
        let mut local = event(52);
        local.as_object_mut().unwrap().remove("queueId");
        local.as_object_mut().unwrap().remove("platformId");
        assert!(buffer.capture(&local, Some(("me", "TEST")), 100));
        assert!(!buffer.capture(&local, None, 120));
        assert!(buffer.latest("me", "OTHER", 120).is_none());
        let mut doc = document();
        assert!(buffer.apply(&mut doc, &BTreeMap::from([(52, record(52))]), 123));
        assert_eq!(doc["clientSummary"]["losses"], 13);
    }
}
