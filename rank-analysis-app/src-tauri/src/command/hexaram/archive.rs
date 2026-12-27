//! Index for the one archive currently displayed. Never cache raw match details or log lines.
//! A revision is process-local and valid only for the same on-disk file.
use super::recovery_pending;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};

#[derive(Clone, PartialEq, Eq)]
pub(super) struct FileStamp {
    pub path: PathBuf,
    size: u64,
    modified: SystemTime,
}

impl FileStamp {
    pub fn read(path: &Path) -> Option<Self> {
        let meta = path.metadata().ok()?;
        Some(Self {
            path: path.to_owned(),
            size: meta.len(),
            modified: meta.modified().ok()?,
        })
    }
}

pub(super) fn legacy_files(dir: &Path) -> Result<Vec<FileStamp>, String> {
    let entries = match dir.read_dir() {
        Ok(files) => files,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err.to_string()),
    };
    let mut files = Vec::new();
    for entry in entries {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path.extension().is_some_and(|e| e == "json") {
            files.push(FileStamp::read(&path).ok_or("无法读取旧归档信息")?);
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

pub(super) fn check_account(doc: &Value, region: &str, puuid: &str) -> Result<(), String> {
    if doc["account"]["puuid"] != puuid || doc["account"]["region"] != region {
        return Err("归档账号或大区不匹配，已保留原文件".into());
    }
    if !doc["games"].is_array() {
        return Err("归档格式错误，已保留原文件".into());
    }
    for value in [
        &doc["clientChecks"],
        &doc["recovery"],
        &doc["recovery"]["retryAfter"],
    ] {
        if !value.is_null() && !value.is_object() {
            return Err("归档的核对或补录信息格式异常，已保留原文件".into());
        }
    }
    Ok(())
}

pub(super) fn take_records(doc: &mut Value, region: &str) -> Result<BTreeMap<i64, Value>, String> {
    let mut records = BTreeMap::new();
    for game in doc["games"].as_array_mut().ok_or("归档格式错误")?.drain(..) {
        let id = game["gameId"]
            .as_i64()
            .filter(|id| *id > 0)
            .ok_or("归档对局编号无效，已停止写入")?;
        if game["platformId"].as_str().is_some_and(|p| p != region)
            || records.insert(id, game).is_some()
        {
            return Err("归档包含大区不符或重复的对局，已停止写入".into());
        }
    }
    Ok(records)
}

pub(super) fn merge_legacy(
    records: &mut BTreeMap<i64, Value>,
    doc: &mut Value,
    region: &str,
    puuid: &str,
) -> Result<bool, String> {
    if doc["account"]["puuid"] != puuid || doc["account"]["region"] != region {
        return Ok(false);
    }
    let before = records.len();
    for (id, game) in take_records(doc, region)? {
        records.entry(id).or_insert(game);
    }
    Ok(records.len() > before)
}

#[derive(Default)]
pub(super) struct Recovery {
    pub excluded: BTreeSet<i64>,
    pub retry: BTreeMap<i64, u64>,
}

impl Recovery {
    pub fn delay(attempt: u64, newest: bool) -> u64 {
        match (newest, attempt) {
            (true, 0) => 15,
            (true, 1) => 60,
            (true, 2) => 300,
            _ => 3600,
        }
    }
    pub fn from_doc(doc: &Value) -> Self {
        let excluded: BTreeSet<i64> = doc["recovery"]["excludedIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_i64)
            .collect();
        let mut retry: BTreeMap<i64, u64> = doc["recovery"]["retryAfter"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(id, at)| Some((id.parse().ok()?, at.as_u64()?)))
            .filter(|(id, _)| !excluded.contains(id))
            .collect();
        // SGP may have settled a game since its last failed local lookup.
        if !retry.is_empty() {
            for game in doc["games"].as_array().into_iter().flatten() {
                if let Some(id) = game["gameId"].as_i64() {
                    retry.remove(&id);
                }
            }
        }
        Self { excluded, retry }
    }
}

pub(super) struct ArchiveIndex {
    account: Value,
    summary: Value,
    complete: bool,
    queues: BTreeMap<i64, i64>,
    checked_ids: BTreeSet<i64>,
    pub verified_ids: BTreeSet<i64>,
    recovery: Recovery,
}

impl ArchiveIndex {
    pub fn previously_excluded(&self, ids: &BTreeSet<i64>) -> bool {
        self.recovery
            .excluded
            .intersection(ids)
            .any(|id| !self.queues.contains_key(id))
    }
    fn new(doc: &Value) -> Option<Self> {
        let mut queues = BTreeMap::new();
        let mut verified_ids = BTreeSet::new();
        let owner = doc["account"]["puuid"].as_str()?;
        let region = doc["account"]["region"].as_str()?;
        for game in doc["games"].as_array()? {
            if let Some(id) = super::journal::confirmed(game, region, owner) {
                verified_ids.insert(id);
            }
            let id = game["gameId"].as_i64()?;
            if game["platformId"] != doc["account"]["region"]
                || id <= 0
                || queues.insert(id, game["queueId"].as_i64()?).is_some()
            {
                return None;
            }
        }
        Some(Self {
            account: doc["account"].clone(),
            summary: doc["clientSummary"].clone(),
            complete: doc["sync"]["coverage"] == "available-window"
                && doc["sync"]["warning"].as_str().unwrap_or("").is_empty(),
            queues,
            verified_ids,
            checked_ids: doc["clientChecks"]
                .as_object()
                .into_iter()
                .flat_map(|m| m.keys())
                .filter_map(|id| id.parse().ok())
                .collect(),
            recovery: Recovery::from_doc(doc),
        })
    }

    pub fn missing_settlement(&self, event: &Value) -> Option<i64> {
        event["gameId"]
            .as_i64()
            .filter(|id| *id > 0 && !self.queues.contains_key(id))
    }

    pub fn unchanged(
        &self,
        account: &Value,
        first: Option<&Value>,
        local: &[Value],
        eog: Option<&Value>,
    ) -> bool {
        let Some(page) = first.and_then(|v| v["games"].as_array()) else {
            return false;
        };
        if !self.complete || self.account != *account {
            return false;
        }
        let known = |g: &Value| {
            g["platformId"] == account["region"]
                && g["gameId"]
                    .as_i64()
                    .is_some_and(|id| self.queues.contains_key(&id))
        };
        if !page.iter().all(|wrapper| known(&wrapper["json"])) || !local.iter().all(known) {
            return false;
        }
        if let Some(eog) = eog {
            if let Some(id) = eog["gameId"].as_i64().filter(|v| *v > 0) {
                let Some(queue) = self.queues.get(&id) else {
                    return false;
                };
                let player = &eog["localPlayer"];
                if matches!(*queue, 2400 | 2410 | 2450) && player["puuid"] == account["puuid"] {
                    return self.summary["gameId"] == id
                        && self.summary["wins"] == player["wins"]
                        && self.summary["losses"] == player["losses"];
                }
            }
        }
        true
    }

    /// On first launch the old Electron files can be as large as the primary
    /// archive. Deserialize only the IDs unless there is actually a gap.
    pub fn covers_legacy(&self, files: &[FileStamp]) -> bool {
        #[derive(serde::Deserialize)]
        struct OldGame {
            #[serde(rename = "gameId")]
            id: i64,
        }
        #[derive(serde::Deserialize)]
        struct OldArchive {
            account: Value,
            games: Vec<OldGame>,
        }
        files.iter().all(|file| {
            let Ok(bytes) = std::fs::read(&file.path) else {
                return false;
            };
            let Ok(old) = serde_json::from_slice::<OldArchive>(&bytes) else {
                return false;
            };
            old.account["puuid"] != self.account["puuid"]
                || old.account["region"] != self.account["region"]
                || old.games.iter().all(|g| self.queues.contains_key(&g.id))
        })
    }

    pub fn tracks(&self, id: i64) -> bool {
        self.queues.contains_key(&id) || self.recovery.retry.contains_key(&id)
    }

    pub fn has_new_observations(&self, log: &super::discovery::ClientLog) -> bool {
        log.points.iter().any(|(id, point)| {
            point.is_some()
                && self
                    .queues
                    .get(id)
                    .is_some_and(|q| matches!(*q, 2400 | 2410 | 2450))
                && !self.checked_ids.contains(id)
        })
    }

    pub fn has_pending(&self, ids: &[i64], now: u64) -> bool {
        !recovery_pending(
            ids,
            &self.queues,
            &self.recovery.excluded,
            &self.recovery.retry,
            true,
            now,
        )
        .is_empty()
    }
}

#[derive(Clone)]
pub(super) struct Snapshot {
    stamp: FileStamp,
    revision: String,
    pub legacy: Vec<FileStamp>,
    pub index: Arc<ArchiveIndex>,
}

static CURRENT: Mutex<Option<Snapshot>> = Mutex::new(None);

pub(super) fn lookup(path: &Path, revision: Option<&str>) -> Option<Snapshot> {
    let revision = revision?;
    let current = CURRENT.lock().ok()?.clone()?;
    (revision == current.revision && current.stamp == FileStamp::read(path)?).then_some(current)
}

pub(super) fn remember(
    response: &mut Value,
    doc: &Value,
    stamp: Option<FileStamp>,
    legacy: Vec<FileStamp>,
) {
    let (Some(stamp), Some(index)) = (stamp, ArchiveIndex::new(doc)) else {
        return;
    };
    if let Ok(mut current) = CURRENT.lock() {
        let revision = uuid::Uuid::new_v4().to_string();
        response["revision"] = json!(revision);
        *current = Some(Snapshot {
            stamp,
            revision,
            legacy,
            index: Arc::new(index),
        });
    }
}

pub(super) fn mark_legacy_checked(revision: Option<&str>, legacy: Vec<FileStamp>) {
    if let Ok(mut current) = CURRENT.lock() {
        if let Some(view) = current
            .as_mut()
            .filter(|s| Some(s.revision.as_str()) == revision)
        {
            view.legacy = legacy;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn example() -> Value {
        json!({"account":{"puuid":"me","region":"NJ100","summonerLevel":30},
          "games":[{"platformId":"NJ100","gameId":42,"queueId":2400}],
          "sync":{"coverage":"available-window","warning":""},
          "clientSummary":{"gameId":42,"wins":5,"losses":4},
          "recovery":{"excludedIds":[11],"retryAfter":{"9":200}}})
    }

    #[test]
    fn newly_confirmed_ids_override_exclusions_and_temporary_outages_back_off() {
        let index = ArchiveIndex::new(&example()).unwrap();
        assert!(!index.previously_excluded(&BTreeSet::from([42])));
        assert!(index.previously_excluded(&BTreeSet::from([11, 42])));
        assert_eq!(Recovery::delay(0, true), 15);
        assert_eq!(Recovery::delay(1, true), 60);
        assert_eq!(Recovery::delay(2, true), 300);
        assert_eq!(Recovery::delay(999, true), 3600);
        assert_eq!(Recovery::delay(0, false), 3600);
    }

    #[test]
    fn only_known_and_complete_pages_are_unchanged() {
        let doc = example();
        let index = ArchiveIndex::new(&doc).unwrap();
        let page = json!({"games":[{"json":{"gameId":42,"platformId":"NJ100"}}]});
        let eog = json!({"gameId":42,"localPlayer":{"puuid":"me","wins":5,"losses":4}});
        let same = |account: &Value, page: &Value, local: &[Value], eog: &Value| {
            index.unchanged(account, Some(page), local, Some(eog))
        };
        let account = &doc["account"];
        assert!(same(account, &page, &[], &eog));
        assert!(!same(
            account,
            &json!({"games":[{"json":{"gameId":77,"platformId":"NJ100"}}]}),
            &[],
            &eog
        ));
        assert!(!same(
            account,
            &json!({"games":[{"json":{"gameId":42,"platformId":"HN1"}}]}),
            &[],
            &eog
        ));
        assert!(!same(
            account,
            &page,
            &[json!({"gameId":77,"platformId":"NJ100"})],
            &eog
        ));
        assert!(!same(account, &page, &[], &json!({"gameId":77})));
        assert!(!same(
            account,
            &page,
            &[],
            &json!({"gameId":42,"localPlayer":{"puuid":"me","wins":6,"losses":4}})
        ));
        assert!(!same(
            &json!({"puuid":"other","region":"NJ100"}),
            &page,
            &[],
            &eog
        ));
        assert!(!same(account, &json!({"error":true}), &[], &eog));
        assert!(!index.unchanged(account, None, &[], None));
        let mut partial = doc.clone();
        partial["sync"]["coverage"] = json!("partial");
        assert!(!ArchiveIndex::new(&partial)
            .unwrap()
            .unchanged(account, Some(&page), &[], None));
    }

    #[test]
    fn a_missing_settlement_needs_only_a_detail_lookup_until_it_is_ready() {
        let doc = example();
        let index = ArchiveIndex::new(&doc).unwrap();
        let account = &doc["account"];
        let page = json!({"games":[{"json":{"gameId":42,"platformId":"NJ100"}}]});
        let next = json!({"gameId":43,"localPlayer":{"puuid":"me","wins":6,"losses":4}});
        assert_eq!(index.missing_settlement(&next), Some(43));
        assert!(index.unchanged(account, Some(&page), &[], None));
        assert!(!index.unchanged(account, Some(&page), &[], Some(&next)));
        assert_eq!(index.missing_settlement(&json!({"gameId":42})), None);
        assert_eq!(index.missing_settlement(&json!({"gameId":-3})), None);
    }

    #[test]
    fn retries_become_eligible_without_reloading_the_archive() {
        let index = ArchiveIndex::new(&example()).unwrap();
        assert!(!index.has_pending(&[9, 11, 42], 199));
        assert!(index.has_pending(&[9, 11, 42], 200));
        assert!(index.has_pending(&[9, 11, 42, 71], 199));
    }

    #[test]
    fn file_change_or_stale_view_disables_the_shortcut() {
        let path = std::env::temp_dir().join(format!("hexaram-{}.json", uuid::Uuid::new_v4()));
        std::fs::write(&path, b"{}").unwrap();
        let stamp = FileStamp::read(&path).unwrap();
        let mut response = json!({});
        remember(&mut response, &example(), Some(stamp), Vec::new());
        let revision = response["revision"].as_str();
        assert!(revision.is_some());
        assert!(lookup(&path, revision).is_some());
        assert!(lookup(&path, Some("old")).is_none());
        assert!(lookup(&path, None).is_none());
        std::fs::write(&path, b"changed").unwrap();
        assert!(lookup(&path, revision).is_none());
        std::fs::remove_file(&path).unwrap();
        assert!(lookup(&path, revision).is_none());
    }

    #[test]
    fn legacy_probe_never_skips_a_new_game_or_an_unreadable_file() {
        let path = std::env::temp_dir().join(format!("hexaram-{}.json", uuid::Uuid::new_v4()));
        let index = ArchiveIndex::new(&example()).unwrap();
        let mut old = example();
        std::fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
        assert!(index.covers_legacy(&[FileStamp::read(&path).unwrap()]));
        old["games"][0]["gameId"] = json!(43);
        std::fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
        assert!(!index.covers_legacy(&[FileStamp::read(&path).unwrap()]));
        std::fs::write(&path, b"invalid").unwrap();
        assert!(!index.covers_legacy(&[FileStamp::read(&path).unwrap()]));
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn importing_old_archives_only_fills_gaps() {
        let mut records = BTreeMap::from([(42, json!({"gameId":42,"stats":"current"}))]);
        let mut legacy = json!({"account":{"puuid":"me","region":"NJ100"},
            "games":[{"gameId":42,"stats":"old"},{"gameId":73,"stats":"missing"}]});
        assert!(!merge_legacy(&mut records, &mut legacy, "NJ100", "other").unwrap());
        assert!(merge_legacy(&mut records, &mut legacy, "NJ100", "me").unwrap());
        assert_eq!(records[&42]["stats"], "current");
        assert_eq!(records[&73]["stats"], "missing");
    }
}
