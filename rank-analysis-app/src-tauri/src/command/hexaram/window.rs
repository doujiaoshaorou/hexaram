//! A normal refresh can stop on a known page. An explicit reconciliation must
//! keep looking, including when an older hole sits behind a complete first page.
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashSet};

#[derive(Default)]
pub(super) struct Window {
    pub full: bool,
    pub seen: BTreeSet<i64>,
    pub inserted: usize,
    pub incomplete: BTreeSet<i64>,
    pages: HashSet<Vec<i64>>,
}

#[derive(Debug, PartialEq)]
pub(super) enum Step {
    End,
    CaughtUp,
    Next(bool),
}

impl Window {
    pub fn new(full: bool) -> Self {
        Self {
            full,
            ..Self::default()
        }
    }

    pub fn read(
        &mut self,
        raw: &Value,
        records: &mut BTreeMap<i64, Value>,
        region: &str,
        puuid: &str,
    ) -> Result<Step, &'static str> {
        let rows = raw["games"]
            .as_array()
            .ok_or("战绩响应格式异常，已保留本机数据")?;
        if rows.is_empty() {
            return Ok(Step::End);
        }
        let mut ids = Vec::with_capacity(rows.len());
        for wrapper in rows {
            let g = &wrapper["json"];
            if g["platformId"] != region {
                return Err("战绩大区变化，已停止本次核对");
            }
            let id = g["gameId"]
                .as_i64()
                .filter(|&n| n > 0)
                .ok_or("战绩缺少有效编号")?;
            ids.push(id);
        }
        if ids.iter().collect::<BTreeSet<_>>().len() != ids.len() {
            return Err("服务器返回重复的对局编号，已保留原记录");
        }
        if !self.full && ids.iter().all(|id| records.contains_key(id)) {
            return Ok(Step::CaughtUp);
        }
        if !self.pages.insert(ids.clone()) {
            return Err("接口返回重复页，历史可能不完整");
        }
        // Validate the complete page before committing any of its rows.
        let mut accepted = Vec::new();
        for (wrapper, id) in rows.iter().zip(ids) {
            let g = &wrapper["json"];
            let players = g["participants"]
                .as_array()
                .ok_or("服务器战绩还没有玩家信息")?;
            let me = players
                .iter()
                .find(|p| p["puuid"] == puuid)
                .ok_or("无法核实战绩所属账号，已停止本次核对")?;
            // Never replace a ten-player detail with a partial server summary.
            if !g["queueId"].as_i64().is_some_and(|q| q > 0)
                || !me["win"].is_boolean()
                || !g["gameCreation"].as_i64().is_some_and(|t| t > 0)
                || (matches!(g["queueId"].as_i64(), Some(2400 | 2410 | 2450))
                    && (players.len() != 10 || players.iter().any(|p| !p["win"].is_boolean())))
            {
                self.incomplete.insert(id);
                continue;
            }
            self.incomplete.remove(&id);
            self.seen.insert(id);
            if let Some(prior) = records.get(&id) {
                // Preserve the original evidence on conflicting responses.
                let own = prior["participants"]
                    .as_array()
                    .and_then(|ps| ps.iter().find(|p| p["puuid"] == puuid));
                if prior["queueId"] != g["queueId"]
                    || prior["gameCreation"] != g["gameCreation"]
                    || own.is_some_and(|p| {
                        (p["win"].is_boolean() && p["win"] != me["win"])
                            || (p["championId"].as_i64().is_some_and(|n| n > 0)
                                && p["championId"] != me["championId"])
                    })
                {
                    return Err("客户端与归档存在不同的对局信息，已保留原记录");
                }
                if own.is_some_and(|p| p["win"].is_boolean())
                    && prior["participants"]
                        .as_array()
                        .is_some_and(|ps| ps.len() >= players.len())
                {
                    continue;
                }
            }
            accepted.push((id, g));
        }
        let changed = !accepted.is_empty();
        for (id, g) in accepted {
            if records.insert(id, g.clone()).is_none() {
                self.inserted += 1;
            }
        }
        Ok(Step::Next(changed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn game(id: i64) -> Value {
        let ps: Vec<_> = (0..10)
            .map(|i| json!({"puuid":if i==0{"me"}else{"other"},"championId":i+1,"win":i<5}))
            .collect();
        json!({"gameId":id,"gameCreation":id*100,"queueId":2400,"platformId":"NJ100","participants":ps})
    }

    #[test]
    fn a_conflicting_page_is_not_committed_partway_through() {
        let mut records = BTreeMap::from([(1, game(1))]);
        let mut conflict = game(1);
        conflict["participants"][0]["win"] = json!(false);
        let page = json!({"games":[{"json":game(2)},{"json":conflict}]});
        let mut window = Window::new(true);
        assert!(window.read(&page, &mut records, "NJ100", "me").is_err());
        assert_eq!(records.len(), 1);
        assert_eq!(records[&1], game(1));
        let repeated = json!({"games":[{"json":game(2)},{"json":game(2)}]});
        assert!(window.read(&repeated, &mut records, "NJ100", "me").is_err());
    }

    #[test]
    fn deep_scan_finds_a_hole_after_a_known_page_and_stops_on_real_end() {
        let mut known = BTreeMap::from([(3, game(3)), (1, game(1))]);
        let first = json!({"games":[{"json":game(3)}]});
        let mut quick = Window::new(false);
        assert_eq!(
            quick.read(&first, &mut known, "NJ100", "me"),
            Ok(Step::CaughtUp)
        );
        let mut full = Window::new(true);
        assert_eq!(
            full.read(&first, &mut known, "NJ100", "me"),
            Ok(Step::Next(false))
        );
        let next = json!({"games":[{"json":game(2)},{"json":game(1)}]});
        assert_eq!(
            full.read(&next, &mut known, "NJ100", "me"),
            Ok(Step::Next(true))
        );
        assert_eq!(
            full.read(&json!({"games":[]}), &mut known, "NJ100", "me"),
            Ok(Step::End)
        );
        assert_eq!((known.len(), full.seen.len(), full.inserted), (3, 3, 1));
        assert!(full.read(&next, &mut known, "NJ100", "me").is_err());
    }

    #[test]
    fn full_window_rejects_cross_account_data_conflicts_and_partial_rows() {
        let mut known = BTreeMap::from([(1, game(1))]);
        let mut partial = game(2);
        partial["participants"].as_array_mut().unwrap().truncate(1);
        let mut scan = Window::new(true);
        let page = json!({"games":[{"json":partial}]});
        assert_eq!(
            scan.read(&page, &mut known, "NJ100", "me"),
            Ok(Step::Next(false))
        );
        assert!(scan.incomplete.contains(&2));
        assert!(scan.read(&page, &mut known, "other", "me").is_err());
        let mut conflict = game(1);
        conflict["participants"][0]["win"] = json!(false);
        assert!(scan
            .read(
                &json!({"games":[{"json":conflict}]}),
                &mut known,
                "NJ100",
                "me"
            )
            .is_err());
        assert!(scan
            .read(
                &json!({"games":[{"json":game(3)}]}),
                &mut known,
                "NJ100",
                "foreign"
            )
            .is_err());
        assert_eq!(known.len(), 1);
        assert_eq!(known[&1], game(1));
    }
}
