//! Candidate IDs are hints. Only a complete detail for the same player and
//! platform can become an archived match. No raw client log lines leave this module.
use super::archive_game_from_lcu;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::SystemTime,
};

#[derive(Default)]
pub(super) struct Recent {
    pub ids: BTreeSet<i64>,
    pub complete: Vec<Value>,
}

impl Recent {
    pub fn read(response: &Value, region: &str, puuid: &str) -> Self {
        let mut recent = Self::default();
        for game in response["games"]["games"].as_array().into_iter().flatten() {
            let Some(id) = game["gameId"].as_i64().filter(|id| *id > 0) else {
                continue;
            };
            if game["platformId"] != region
                || !matches!(game["queueId"].as_i64(), Some(2400 | 2410 | 2450))
                || !game["participantIdentities"]
                    .as_array()
                    .is_some_and(|ids| ids.iter().any(|p| p["player"]["puuid"] == puuid))
            {
                continue;
            }
            if !recent.ids.insert(id) {
                continue;
            }
            // The actual list often contains only the querying player's row.
            if let Ok(Some(mut raw)) = archive_game_from_lcu(game, id, region, puuid) {
                raw["archiveSource"] = json!("local-client-detail");
                recent.complete.push(raw);
            }
        }
        recent
    }
}

/// Reuse the archive's retry map so a summary outlives the client cache, process,
/// and original log. A confirmed recent identity overrides an old exclusion.
pub(super) fn queue_missing(
    doc: &mut Value,
    records: &BTreeMap<i64, Value>,
    ids: &BTreeSet<i64>,
) -> bool {
    let mut changed = false;
    for field in ["retryAfter", "retryAttempts"] {
        let Some(retry) = doc["recovery"][field].as_object_mut() else {
            continue;
        };
        let before = retry.len();
        retry.retain(|key, _| !key.parse::<i64>().is_ok_and(|id| records.contains_key(&id)));
        changed |= before != retry.len();
    }
    if let Some(excluded) = doc["recovery"]["excludedIds"].as_array_mut() {
        let before = excluded.len();
        excluded.retain(|v| {
            !v.as_i64()
                .is_some_and(|id| ids.contains(&id) || records.contains_key(&id))
        });
        changed |= before != excluded.len();
    }
    for id in ids
        .iter()
        .filter(|&&id| id > 0 && !records.contains_key(&id))
    {
        let key = id.to_string();
        if doc["recovery"]["retryAfter"][&key].as_u64().is_none() {
            doc["recovery"]["retryAfter"][key] = json!(0);
            changed = true;
        }
    }
    changed
}

#[derive(Default)]
pub(super) struct ClientLog {
    pub ids: BTreeSet<i64>,
    // None marks conflicting positive readings for one game. The client can
    // first send 0/0, or repeat its final value many times.
    pub points: BTreeMap<i64, Option<[u64; 2]>>,
}

fn observation(line: &str) -> Option<(i64, [u64; 2])> {
    let (_, s) = line.split_once("rcp-fe-lol-postgame| Lifetime stats EOG observation: gameId=")?;
    let (id, s) = s.split_once(", wins=")?;
    let (wins, losses) = s.split_once(", losses=")?;
    let id = id.parse::<i64>().ok()?;
    let wins = wins.parse::<u64>().ok()?;
    let losses = losses.trim().strip_suffix('.')?.parse::<u64>().ok()?;
    (id > 0 && (1..=1_000_000).contains(&wins.checked_add(losses)?)).then_some((id, [wins, losses]))
}

impl ClientLog {
    fn insert(&mut self, id: i64, value: Option<[u64; 2]>) {
        self.points
            .entry(id)
            .and_modify(|prior| {
                if *prior != value {
                    *prior = None
                }
            })
            .or_insert(value);
    }

    pub fn read(mut source: impl BufRead, puuid: &str) -> std::io::Result<Self> {
        let marker = format!("\"puuid\":\"{puuid}\"");
        let mut out = Self::default();
        let mut line = Vec::with_capacity(4096);
        // Client lines may be truncated JSON or non-UTF8. Match only the small,
        // fixed fields we need. Ignore very long lines without buffering them.
        let mut skipped = false;
        loop {
            line.clear();
            if (&mut source).take(32 * 1024).read_until(b'\n', &mut line)? == 0 {
                break;
            }
            let partial = !line.ends_with(b"\n") && line.len() == 32 * 1024;
            if skipped || partial {
                skipped = partial;
                continue;
            }
            let Ok(text) = std::str::from_utf8(&line) else {
                continue;
            };
            if let Some((_, rest)) = text.split_once("\"gameData\":{\"gameId\":") {
                if rest.contains("\"gameMode\":\"KIWI\"") && rest.contains(&marker) {
                    if let Some(id) = rest
                        .split_once(',')
                        .and_then(|(n, _)| n.parse::<i64>().ok())
                        .filter(|&id| id > 0)
                    {
                        out.ids.insert(id);
                    }
                }
            } else if let Some((id, point)) = observation(text) {
                out.insert(id, Some(point));
            }
        }
        out.points.retain(|id, _| out.ids.contains(id));
        Ok(out)
    }
}

struct LogEntry {
    len: u64,
    modified: SystemTime,
    data: ClientLog,
}

#[derive(Default)]
struct Index {
    owner: String,
    files: BTreeMap<PathBuf, LogEntry>,
}

static CLIENT_LOGS: LazyLock<Mutex<Index>> = LazyLock::new(|| Mutex::new(Index::default()));

pub(super) fn scan(root: &Path, puuid: &str, automatic: bool) -> ClientLog {
    let Ok(mut guard) = CLIENT_LOGS.lock() else {
        return ClientLog::default();
    };
    if guard.owner != puuid || !automatic {
        *guard = Index {
            owner: puuid.to_owned(),
            ..Index::default()
        };
    }
    let mut next = BTreeMap::new();
    let mut out = ClientLog::default();
    for dir in [
        root.join("LeagueClient"),
        root.join("Game/Logs/LeagueClient Logs"),
        root.join("Logs/LeagueClient Logs"),
    ] {
        let Ok(entries) = dir.read_dir() else {
            continue;
        };
        for e in entries.flatten() {
            let name = e.file_name();
            let Some(name) = name.to_str() else { continue };
            if !name.ends_with("_LeagueClientUx.log")
                || super::log_predates_mayhem(name)
                || !e.file_type().is_ok_and(|t| t.is_file())
            {
                continue;
            }
            let Ok(meta) = e.metadata() else { continue };
            let Ok(modified) = meta.modified() else {
                continue;
            };
            let len = meta.len();
            if len == 0 || len > 64 * 1024 * 1024 {
                continue;
            }
            let path = e.path();
            let entry = match guard.files.remove(&path) {
                Some(previous) if previous.len == len && previous.modified == modified => previous,
                _ => {
                    let Ok(file) = std::fs::File::open(&path) else {
                        continue;
                    };
                    let Ok(data) = ClientLog::read(BufReader::new(file.take(len)), puuid) else {
                        continue;
                    };
                    LogEntry {
                        len,
                        modified,
                        data,
                    }
                }
            };
            out.ids.extend(&entry.data.ids);
            for (&id, &point) in &entry.data.points {
                out.insert(id, point)
            }
            next.insert(path, entry);
        }
    }
    guard.files = next;
    out
}

/// A log observation is only evidence for reconciliation. It never changes
/// a match, the authoritative end-of-game counter or a champion's statistics.
pub(super) fn merge_points(
    doc: &mut Value,
    records: &BTreeMap<i64, Value>,
    log: &ClientLog,
) -> bool {
    let mut changed = false;
    for (&id, point) in &log.points {
        let Some(point) = point else { continue };
        let Some(g) = records.get(&id) else { continue };
        let key = id.to_string();
        if doc["clientChecks"].get(&key).is_some()
            || !matches!(g["queueId"].as_i64(), Some(2400 | 2410 | 2450))
            || g["platformId"] != doc["account"]["region"]
            || !g["participants"].as_array().is_some_and(|ps| {
                ps.iter()
                    .any(|p| p["puuid"] == doc["account"]["puuid"] && p["win"].is_boolean())
            })
        {
            continue;
        }
        doc["clientChecks"][key] = json!(point);
        changed = true;
    }
    changed
}
