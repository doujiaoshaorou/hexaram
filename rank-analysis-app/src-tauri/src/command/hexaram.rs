//! Hexaram additions to Rank Analysis. Reuses the upstream SGP mapper and JSON storage.
mod archive;
mod discovery;
mod journal;
#[cfg(test)]
mod live_audit;
mod season;
pub(crate) mod settlement;
mod window;
use crate::lcu::api::{match_history::MatchHistory, sgp, summoner::Summoner};
use serde_json::{json, Value};
use std::sync::Arc;
use std::{collections::BTreeMap, sync::LazyLock};
use tokio::sync::Mutex;

static SYNC_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
static MAYHEM: LazyLock<Mutex<Option<(u64, Value)>>> = LazyLock::new(|| Mutex::new(None));

/// Read-only review evidence. Never execute paths supplied by a model or return raw client data.
#[tauri::command]
pub async fn get_mayhem_review_context(
    game_id: i64,
    champion_ids: Vec<i32>,
) -> Result<Value, String> {
    if game_id <= 0
        || champion_ids.len() > 10
        || champion_ids.iter().any(|id| *id <= 0 || *id > 10000)
    {
        return Err("无效的复盘对局或英雄".into());
    }
    async fn read(path: String) -> Option<Value> {
        tokio::time::timeout(
            std::time::Duration::from_secs(4),
            crate::lcu::util::http::lcu_get::<Value>(&path),
        )
        .await
        .ok()?
        .ok()
    }
    let timeline_job = read(format!("lol-match-history/v1/game-timelines/{game_id}"));
    let champions_job = async {
        let mut champions = Vec::new();
        for chunk in champion_ids.chunks(5) {
            let mut jobs = tokio::task::JoinSet::new();
            for &id in chunk {
                jobs.spawn(async move {
                    let data = read(format!("lol-game-data/assets/v1/champions/{id}.json")).await?;
                    let spells: Vec<Value> = data["spells"].as_array()?.iter().map(|s| json!({"name":s["name"], "description":s["description"]})).collect();
                    Some(json!({"id":id,"name":data["name"],"roles":data["roles"],"passive":{"name":data["passive"]["name"],"description":data["passive"]["description"]},"spells":spells}))
                });
            }
            while let Some(result) = jobs.join_next().await {
                if let Ok(Some(value)) = result {
                    champions.push(value);
                }
            }
        }
        champions
    };
    let (timeline, champions) = tokio::join!(timeline_job, champions_job);
    let mut events = Vec::new();
    if let Some(frames) = timeline.as_ref().and_then(|t| t["frames"].as_array()) {
        for frame in frames {
            for event in frame["events"].as_array().into_iter().flatten() {
                let kind = event["type"].as_str().unwrap_or("");
                if ![
                    "CHAMPION_KILL",
                    "BUILDING_KILL",
                    "ITEM_PURCHASED",
                    "ITEM_SOLD",
                    "ITEM_UNDO",
                ]
                .contains(&kind)
                {
                    continue;
                }
                if event["timestamp"].as_i64().is_none() {
                    continue;
                }
                let mut filtered = serde_json::Map::new();
                for key in [
                    "type",
                    "timestamp",
                    "killerId",
                    "victimId",
                    "assistingParticipantIds",
                    "participantId",
                    "itemId",
                    "teamId",
                    "buildingType",
                    "towerType",
                    "beforeId",
                    "afterId",
                ] {
                    if let Some(value) = event.get(key) {
                        filtered.insert(key.into(), value.clone());
                    }
                }
                filtered.insert("id".into(), json!(events.len() + 1));
                events.push(Value::Object(filtered));
                if events.len() >= 600 {
                    break;
                }
            }
            if events.len() >= 600 {
                break;
            }
        }
    }
    Ok(
        json!({"champions":champions,"events":events,"timelineAvailable":!events.is_empty(),"timelineTruncated":events.len()>=600}),
    )
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

// Parse only JSON in Next's server-rendered data stream; never execute remote scripts.
pub(crate) fn next_data_stream(html: &str) -> String {
    let re = regex::Regex::new(r"(?s)self\.__next_f\.push\((\[.*?\])\)</script>").unwrap();
    let mut stream = String::new();
    for cap in re.captures_iter(html) {
        if let Ok(v) = serde_json::from_str::<Value>(&cap[1]) {
            if let Some(s) = v.get(1).and_then(Value::as_str) {
                stream.push_str(s);
            }
        }
    }
    stream
}

pub fn parse_mayhem(html: &str) -> Result<Value, String> {
    let stream = next_data_stream(html);
    fn walk(v: &Value, champions: &mut Vec<Value>, augments: &mut Vec<Value>) {
        match v {
            Value::Array(a) => {
                if let Some(first) = a.first() {
                    if first.get("champion_id").is_some() && first.get("tier").is_some() {
                        *champions = a.clone();
                        return;
                    }
                    if first.get("champion_ids").is_some() && first.get("smallIcon").is_some() {
                        *augments = a.clone();
                        return;
                    }
                }
                for x in a {
                    walk(x, champions, augments);
                }
            }
            Value::Object(m) => {
                for (k, x) in m {
                    if k != "messages" {
                        walk(x, champions, augments);
                    }
                }
            }
            _ => (),
        }
    }
    let (mut champions, mut augments) = (Vec::new(), Vec::new());
    for line in stream.lines() {
        if let Some((_, data)) = line.split_once(':') {
            if let Ok(v) = serde_json::from_str::<Value>(data) {
                walk(&v, &mut champions, &mut augments);
            }
        }
    }
    if champions.is_empty() || augments.is_empty() {
        return Err("OP.GG 海克斯页面结构已变化，无法读取榜单".into());
    }
    let patch_re = regex::Regex::new(r#""game_patch_version":"([0-9.]+)""#).unwrap();
    let patch = patch_re
        .captures(&stream)
        .map(|c| c[1].to_string())
        .unwrap_or_default();
    Ok(
        json!({"champions":champions,"augments":augments,"patch":patch,"fetchedAt":now(),"stale":false,"source":"https://op.gg/zh-cn/lol/modes/aram-mayhem"}),
    )
}

/// The client reports the same internal version as the game archive.
#[tauri::command]
pub async fn get_hex_game_version() -> Result<String, String> {
    let config = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        crate::lcu::api::replay::get_replay_configuration(),
    )
    .await
    .map_err(|_| "客户端版本读取超时")??;
    Ok(config.game_version)
}

#[tauri::command]
pub async fn get_mayhem_data(force: Option<bool>) -> Result<Value, String> {
    let mut cache = MAYHEM.lock().await;
    let disk = crate::paths::data_file("hexaram-data/mayhem-cache.json");
    if cache.is_none() {
        if let Ok(bytes) = std::fs::read(&disk) {
            if let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
                if v["champions"].is_array() && v["augments"].is_array() {
                    *cache = Some((v["fetchedAt"].as_u64().unwrap_or(0), v));
                }
            }
        }
    }
    if let Some((at, v)) = cache.as_ref() {
        if !force.unwrap_or(false) && now().saturating_sub(*at) < 3600 {
            return Ok(v.clone());
        }
    }
    let result = async {
        let client = reqwest::Client::builder()
            .user_agent(crate::opgg::api::USER_AGENT)
            .timeout(std::time::Duration::from_secs(25))
            .build()
            .map_err(|e| e.to_string())?;
        let body = client
            .get("https://op.gg/zh-cn/lol/modes/aram-mayhem")
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?
            .text()
            .await
            .map_err(|e| e.to_string())?;
        parse_mayhem(&body)
    }
    .await;
    match result {
        Ok(v) => {
            if let Err(e) = save_doc(&disk, &v) {
                log::warn!("海克斯榜单缓存保存失败: {e}");
            }
            *cache = Some((now(), v.clone()));
            Ok(v)
        }
        Err(e) => {
            if let Some((_, v)) = cache.as_ref() {
                let mut v = v.clone();
                v["stale"] = json!(true);
                Ok(v)
            } else {
                Err(e)
            }
        }
    }
}

fn archive_path(region: &str, puuid: &str) -> Result<std::path::PathBuf, String> {
    if crate::constant::game::get_sgp_host(region).is_none() {
        return Err("无效的大区".into());
    }
    if puuid.is_empty()
        || !puuid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("无效的账号标识".into());
    }
    Ok(crate::paths::data_file(&format!(
        "hexaram-data/{region}-{puuid}.json"
    )))
}

fn mapped(doc: &Value) -> Result<Value, String> {
    let puuid = doc["account"]["puuid"].as_str().ok_or("归档缺少账号")?;
    let region = doc["account"]["region"].as_str().ok_or("归档缺少大区")?;
    let games = doc["games"].as_array().ok_or("归档格式错误")?;
    let mh = archived_games(games, region, puuid);
    let mut recovery = doc["recovery"].clone();
    if let Some(info) = recovery.as_object_mut() {
        info.remove("excludedIds");
        info.remove("retryAttempts");
        if info.remove("retryAfter").is_some() {
            info.insert(
                "retryCount".into(),
                json!(archive::Recovery::from_doc(doc).retry.len()),
            );
        }
    }
    Ok(
        json!({"account":doc["account"],"games":mh.games.games,"sync":doc["sync"],
        "clientSummary":doc["clientSummary"],"clientSummaries":doc["clientSummaries"],
        "clientChecks":doc["clientChecks"],"recovery":recovery}),
    )
}

fn archived_games(games: &[Value], region: &str, puuid: &str) -> MatchHistory {
    let entries = games.iter().filter(|game| {
        game["participants"].as_array().is_some_and(|players| {
            players
                .iter()
                .any(|p| p["puuid"].as_str() == Some(puuid) && p["win"].is_boolean())
        })
    });
    sgp::map_games(entries, region, puuid)
}

fn read_archive(path: &std::path::Path, region: &str, puuid: &str) -> Result<Value, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let doc: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("归档损坏，已保留原文件：{e}"))?;
    archive::check_account(&doc, region, puuid)?;
    Ok(doc)
}

fn display_archive(
    doc: &Value,
    stamp: Option<archive::FileStamp>,
    legacy: Vec<archive::FileStamp>,
) -> Result<Value, String> {
    let mut response = mapped(doc)?;
    archive::remember(&mut response, doc, stamp, legacy);
    Ok(response)
}

#[tauri::command]
pub async fn load_hex_history(region: String, puuid: String) -> Result<Option<Value>, String> {
    let _guard = SYNC_LOCK.lock().await;
    let path = archive_path(&region, &puuid)?;
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    tokio::task::spawn_blocking(move || {
        let stamp = archive::FileStamp::read(&path);
        let doc = read_archive(&path, &region, &puuid)?;
        display_archive(&doc, stamp, Vec::new()).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn hex_season_reference(
    region: String,
    puuid: String,
    values: Option<Value>,
) -> Result<Value, String> {
    let path = archive_path(&region, &puuid)?.with_extension("reference.json");
    if let Some(values) = values {
        let object = values.as_object().ok_or("无效赛段参考")?;
        if object.len() > 20
            || object
                .iter()
                .any(|(key, value)| key.len() > 64 || !value.as_u64().is_some_and(|n| n <= 100000))
        {
            return Err("无效赛段或场数".into());
        }
        let _guard = SYNC_LOCK.lock().await;
        save_doc(&path, &values)?;
        return Ok(values);
    }
    if !path.exists() {
        return Ok(json!({}));
    }
    serde_json::from_slice(&std::fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

async fn local_settlement_game(id: i64, region: &str, puuid: &str) -> Option<Value> {
    let uri = format!("lol-match-history/v1/games/{id}");
    let game = tokio::time::timeout(
        std::time::Duration::from_secs(4),
        crate::lcu::util::http::lcu_get::<Value>(&uri),
    )
    .await
    .ok()?
    .ok()?;
    let mut raw = archive_game_from_lcu(&game, id, region, puuid).ok()??;
    raw["archiveSource"] = json!("local-client-detail");
    Some(raw)
}

#[tauri::command]
pub async fn sync_hex_history(
    known_revision: Option<String>,
    verify_window: Option<bool>,
) -> Result<Value, String> {
    let verify_window = verify_window.unwrap_or(false);
    let _guard = SYNC_LOCK.lock().await;
    let me = Summoner::get_my_summoner().await?;
    let region = sgp::get_current_platform_id().await?;
    let path = archive_path(&region, &me.puuid)?;
    let account = json!({"puuid":me.puuid,"region":region,"riotId":format!("{}#{}",me.game_name,me.tag_line),"profileIconId":me.profile_icon_id,"summonerLevel":me.summoner_level});

    // Always check both sources. A just-finished game may be absent from either one.
    let local_uri = format!(
        "lol-match-history/v1/products/lol/{}/matches?begIndex=0&endIndex=49",
        me.puuid
    );
    let (recent, eog, first) = tokio::join!(
        tokio::time::timeout(
            std::time::Duration::from_secs(5),
            crate::lcu::util::http::lcu_get::<Value>(&local_uri)
        ),
        crate::lcu::util::http::lcu_get::<Value>("lol-end-of-game/v1/eog-stats-block"),
        sgp::fetch_match_history_summary(&region, &me.puuid, 0, 100)
    );
    let eog = settlement::latest(eog.as_ref().ok(), &me.puuid, &region);
    let discovery::Recent {
        mut ids,
        complete: local,
    } = match recent {
        Ok(Ok(value)) => discovery::Recent::read(&value, &region, &me.puuid),
        _ => discovery::Recent::default(),
    };
    if let Some(id) = eog
        .as_ref()
        .and_then(|v| v["gameId"].as_i64())
        .filter(|&id| id > 0)
    {
        ids.insert(id);
    }

    let legacy = archive::legacy_files(&crate::paths::data_file("user-data/archives"))?;
    let snapshot = archive::lookup(&path, known_revision.as_deref());
    let legacy_checked = snapshot
        .as_ref()
        .is_some_and(|s| s.legacy == legacy || s.index.covers_legacy(&legacy));
    if let Some(current) = &snapshot {
        // A not-yet-readable match must be persisted once. After that recovery
        // owns the retry schedule, even when the client drops the original row.
        let missing = eog
            .as_ref()
            .and_then(|e| current.index.missing_settlement(e));
        if !verify_window
            && legacy_checked
            && ids.iter().all(|&id| current.index.tracks(id))
            && current.index.unchanged(
                &account,
                first.as_ref().ok(),
                &local,
                if missing.is_some() {
                    None
                } else {
                    eog.as_ref()
                },
            )
        {
            if current.legacy != legacy {
                archive::mark_legacy_checked(known_revision.as_deref(), legacy);
            }
            return Ok(Value::Null);
        }
    }

    let mut stamp = archive::FileStamp::read(&path);
    let mut doc = if path.try_exists().map_err(|e| e.to_string())? {
        read_archive(&path, &region, &me.puuid)?
    } else {
        json!({"schema":1,"account":account,"games":[]})
    };
    let mut records = archive::take_records(&mut doc, &region)?;
    let mut changed = false;
    if !legacy_checked {
        for file in &legacy {
            let mut old: Value =
                serde_json::from_slice(&std::fs::read(&file.path).map_err(|e| e.to_string())?)
                    .map_err(|e| format!("旧归档损坏，已保留原文件：{e}"))?;
            changed |= archive::merge_legacy(&mut records, &mut old, &region, &me.puuid)?;
        }
    }
    // Previously imported games may already contain richer SGP data.
    for game in local {
        if let Some(id) = game["gameId"].as_i64() {
            if let std::collections::btree_map::Entry::Vacant(slot) = records.entry(id) {
                slot.insert(game);
                changed = true;
            }
        }
    }
    if let Some(id) = eog
        .as_ref()
        .and_then(|e| e["gameId"].as_i64())
        .filter(|id| *id > 0 && !records.contains_key(id))
    {
        if let Some(raw) = local_settlement_game(id, &region, &me.puuid).await {
            records.insert(id, raw);
            changed = true;
        }
    }

    let checked =
        doc["sync"]["coverage"] == "available-window" || doc["sync"]["windowChecked"] == true;
    let mut window = window::Window::new(verify_window || !checked);
    let mut boundary = 0;
    let mut complete = false;
    let mut reached_end = false;
    let mut warning = String::new();
    let mut next = Some(first);
    for start in (0..10000).step_by(100) {
        let result = match next.take() {
            Some(first) => first,
            None => sgp::fetch_match_history_summary(&region, &me.puuid, start, 100).await,
        };
        let raw = match result {
            Ok(v) => v,
            Err(e) => {
                warning = e;
                break;
            }
        };
        boundary = start;
        let page_changed = match window.read(&raw, &mut records, &region, &me.puuid) {
            Ok(window::Step::End) => {
                complete = true;
                reached_end = true;
                break;
            }
            Ok(window::Step::CaughtUp) => {
                complete = true;
                boundary = doc["sync"]["boundaryOffset"].as_i64().unwrap_or(0) as i32;
                break;
            }
            Ok(window::Step::Next(changed)) => changed,
            Err(message) => {
                warning = message.to_owned();
                break;
            }
        };
        // Keep the crash-recovery checkpoint only for pages that added information.
        if page_changed {
            changed = true;
            let mut checkpoint = doc.clone();
            checkpoint["account"] = account.clone();
            checkpoint["games"] = json!(records.values().collect::<Vec<_>>());
            checkpoint["sync"] = json!({"coverage":"partial","windowChecked":false,"boundaryOffset":start,"audit":doc["sync"]["audit"]});
            if stamp != archive::FileStamp::read(&path) {
                return Err("归档文件已更改，请重新同步".into());
            }
            save_doc(&path, &checkpoint)?;
            stamp = archive::FileStamp::read(&path);
        }
    }
    if !complete && warning.is_empty() {
        warning = "已达到本次核对上限，仍可能有更早的记录".into();
    }
    ids.extend(&window.incomplete);
    if records.is_empty() && ids.is_empty() && !warning.is_empty() {
        return Err(warning);
    }
    let mut metadata_changed = doc["account"] != account;
    metadata_changed |= discovery::queue_missing(&mut doc, &records, &ids);
    let mut audit = doc["sync"]["audit"].clone();
    if window.full && reached_end {
        audit = json!({"at":now(),"checked":window.seen.len(),"added":window.inserted,"incomplete":window.incomplete.len()});
        metadata_changed = true;
    }
    doc["account"] = account;
    metadata_changed |= settlement::apply(&mut doc, &records);
    let coverage = if complete {
        "available-window"
    } else {
        "partial"
    };
    metadata_changed |= doc["sync"]["coverage"] != coverage
        || doc["sync"]["boundaryOffset"] != boundary
        || doc["sync"]["warning"].as_str().unwrap_or("") != warning;
    // The first check after launching may have inspected legacy files. Reuse the
    // current view when none of them introduced a game or changed its metadata.
    if !changed && !metadata_changed && snapshot.is_some() {
        archive::mark_legacy_checked(known_revision.as_deref(), legacy);
        return Ok(Value::Null);
    }
    doc["games"] = Value::Array(records.into_values().collect());
    let mut saved = stamp;
    if changed || metadata_changed || saved.is_none() {
        doc["sync"] = json!({"coverage":coverage,"boundaryOffset":boundary,"warning":warning,"at":now(),"audit":audit});
        if saved != archive::FileStamp::read(&path) {
            return Err("归档文件已更改，请重新同步".into());
        }
        save_doc(&path, &doc)?;
        saved = archive::FileStamp::read(&path);
    }
    if changed {
        crate::game_cache::invalidate_all("个人战绩归档已更新");
    }
    display_archive(&doc, saved, legacy)
}

fn verified_client_summary(
    eog: &Value,
    puuid: &str,
    records: &BTreeMap<i64, Value>,
) -> Option<Value> {
    let player = &eog["localPlayer"];
    if player["puuid"].as_str() != Some(puuid) {
        return None;
    }
    let game_id = eog["gameId"].as_i64()?;
    let game = records.get(&game_id)?;
    let queue = game["queueId"].as_i64()?;
    if !matches!(queue, 2400 | 2410 | 2450) {
        return None;
    }
    let wins = player["wins"].as_u64()?;
    let losses = player["losses"].as_u64()?;
    if wins.checked_add(losses)? == 0 {
        return None;
    }
    Some(
        json!({"queueId":queue,"wins":wins,"losses":losses,"gameId":game_id,"gameCreation":game["gameCreation"],"observedAt":now()}),
    )
}

pub(crate) fn save_doc(path: &std::path::Path, doc: &Value) -> Result<(), String> {
    use std::io::Write;
    std::fs::create_dir_all(path.parent().ok_or("无效路径")?).map_err(|e| e.to_string())?;
    let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let stamp = archive::FileStamp::read(path);
    let file = std::fs::File::create_new(&temp).map_err(|e| e.to_string())?;
    // Do not allocate a second archive-sized byte array, or replace the last
    // good snapshot before all bytes have been flushed to disk.
    let result = (move || -> std::io::Result<()> {
        let mut writer = std::io::BufWriter::with_capacity(256 * 1024, file);
        serde_json::to_writer(&mut writer, doc)?;
        writer.flush()?;
        writer.get_ref().sync_all()
    })()
    .and_then(|_| {
        if stamp != archive::FileStamp::read(path) {
            return Err(std::io::Error::other("写入期间文件已更改，请重新同步"));
        }
        std::fs::rename(&temp, path)
    });
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result.map_err(|e| e.to_string())
}

// The history list has a server-side window, but older games can still be read
// by ID. Local game logs provide those IDs without inspecting game memory.
fn game_id_from_log(text: &str, region: &str) -> Option<i64> {
    static ID: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?:-GameID=|GameStartData::GameID=)(\d+)").unwrap());
    static PLATFORM: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"-PlatformID=([A-Za-z0-9]+)").unwrap());
    if PLATFORM.captures(text)?.get(1)?.as_str() != region {
        return None;
    }
    ID.captures(text)?.get(1)?.as_str().parse().ok()
}

/// Convert nested LCU data to the existing raw archive format, after validating
/// game, region and account. Never substitute the first player for a missing me.
fn archive_game_from_lcu(
    game: &Value,
    game_id: i64,
    region: &str,
    puuid: &str,
) -> Result<Option<Value>, String> {
    if game["gameId"].as_i64() != Some(game_id) || game["platformId"].as_str() != Some(region) {
        return Err("对局 ID 或大区不匹配".into());
    }
    let identities = game["participantIdentities"]
        .as_array()
        .ok_or("缺少玩家身份")?;
    let queue = game["queueId"]
        .as_i64()
        .filter(|q| *q > 0)
        .ok_or("缺少模式")?;
    if !matches!(queue, 2400 | 2410 | 2450) {
        return Ok(None);
    }
    // An incomplete list is a transient result, not evidence of a different account.
    if identities.len() != 10
        || identities
            .iter()
            .any(|p| p["player"]["puuid"].as_str().is_none_or(str::is_empty))
    {
        return Err("玩家身份尚未齐全".into());
    }
    if !identities
        .iter()
        .any(|p| p["player"]["puuid"].as_str() == Some(puuid))
    {
        return Ok(None);
    }
    let participants = game["participants"].as_array().ok_or("缺少结算数据")?;
    if participants.len() != 10 || game["gameCreation"].as_i64().unwrap_or(0) <= 0 {
        return Err("对局结算数据不完整".into());
    }
    let mut flat = Vec::new();
    let mut participant_ids = std::collections::BTreeSet::new();
    for p in participants {
        if !p["participantId"]
            .as_i64()
            .is_some_and(|i| participant_ids.insert(i))
        {
            return Err("结算玩家编号重复或缺失".into());
        }
        let id = identities
            .iter()
            .find(|id| id["participantId"] == p["participantId"])
            .ok_or("玩家身份无法匹配")?;
        let mut row = p["stats"].as_object().ok_or("缺少结算统计")?.clone();
        if row.get("win").and_then(Value::as_bool).is_none() {
            return Err("缺少胜负结果".into());
        }
        for key in [
            "participantId",
            "teamId",
            "championId",
            "spell1Id",
            "spell2Id",
        ] {
            row.insert(key.into(), p[key].clone());
        }
        let player = &id["player"];
        for key in ["puuid", "summonerId", "summonerName"] {
            row.insert(key.into(), player[key].clone());
        }
        row.insert("riotIdGameName".into(), player["gameName"].clone());
        row.insert("riotIdTagline".into(), player["tagLine"].clone());
        flat.push(Value::Object(row));
    }
    let mut raw = game.clone();
    raw["participants"] = json!(flat);
    raw["archiveSource"] = json!("local-log-lcu-detail");
    raw.as_object_mut().unwrap().remove("participantIdentities");
    Ok(Some(raw))
}

#[derive(Default)]
struct LogHeaders {
    region: String,
    files: BTreeMap<std::path::PathBuf, (u64, std::time::SystemTime, Option<i64>)>,
}

static LOG_HEADERS: LazyLock<std::sync::Mutex<LogHeaders>> =
    LazyLock::new(|| std::sync::Mutex::new(LogHeaders::default()));

fn scan_local_game_ids(
    root: &std::path::Path,
    region: &str,
    automatic: bool,
) -> Result<Vec<i64>, String> {
    use std::io::Read;
    let mut guard = LOG_HEADERS.lock().map_err(|_| "日志索引暂时不可用")?;
    let mut next = LogHeaders {
        region: region.to_owned(),
        ..Default::default()
    };
    let reuse = automatic && guard.region == region;
    let mut ids = std::collections::BTreeSet::new();
    let mut found_directory = false;
    for base in [root.join("Game/Logs/GameLogs"), root.join("Logs/GameLogs")] {
        let Ok(dirs) = std::fs::read_dir(&base) else {
            continue;
        };
        found_directory = true;
        for dir in dirs.flatten() {
            if !dir.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            if log_predates_mayhem(&dir.file_name().to_string_lossy()) {
                continue;
            }
            let Ok(files) = std::fs::read_dir(dir.path()) else {
                continue;
            };
            for file in files.flatten() {
                if !file.file_type().is_ok_and(|t| t.is_file())
                    || !file.file_name().to_string_lossy().ends_with("_r3dlog.txt")
                {
                    continue;
                }
                let path = file.path();
                // Windows directory enumeration already provides size and modification time.
                let meta = file
                    .metadata()
                    .ok()
                    .and_then(|m| Some((m.len(), m.modified().ok()?)));
                let cached = guard
                    .files
                    .get(&path)
                    .filter(|(size, stamp, _)| reuse && meta == Some((*size, *stamp)));
                let id = if let Some((_, _, id)) = cached {
                    *id
                } else {
                    let Ok(f) = std::fs::File::open(&path) else {
                        continue;
                    };
                    let mut header = Vec::new();
                    // Keep only the parsed ID, never the raw header or its connection key.
                    if f.take(64 * 1024).read_to_end(&mut header).is_err() {
                        continue;
                    }
                    game_id_from_log(&String::from_utf8_lossy(&header), region)
                };
                if let Some((size, stamp)) = meta {
                    next.files.insert(path, (size, stamp, id));
                }
                if let Some(id) = id {
                    ids.insert(id);
                }
            }
        }
    }
    if !found_directory {
        return Err("未找到本机游戏日志，请在保存旧日志的电脑上补齐历史".into());
    }
    *guard = next;
    Ok(ids.into_iter().collect())
}

fn log_predates_mayhem(name: &str) -> bool {
    let Some(date) = name.get(..10) else {
        return false;
    };
    let parts: Vec<_> = date.split('-').collect();
    if parts.len() != 3 || parts[0].len() != 4 || parts[1].len() != 2 || parts[2].len() != 2 {
        return false;
    }
    let (Ok(year), Ok(month), Ok(day)) = (
        parts[0].parse::<u32>(),
        parts[1].parse::<u32>(),
        parts[2].parse::<u32>(),
    ) else {
        return false;
    };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let max_day = match month {
        2 => {
            if leap {
                29
            } else {
                28
            }
        }
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    (2009..=9999).contains(&year) && day > 0 && day <= max_day && date < "2025-10-22"
}

fn recovery_pending<T>(
    ids: &[i64],
    known: &BTreeMap<i64, T>,
    excluded: &std::collections::BTreeSet<i64>,
    retry_after: &BTreeMap<i64, u64>,
    automatic: bool,
    at: u64,
) -> Vec<i64> {
    // Retry hints even if the original client list or log is no longer present.
    ids.iter()
        .chain(retry_after.keys())
        .copied()
        .filter(|id| *id > 0 && !known.contains_key(id) && !excluded.contains(id))
        .filter(|id| !automatic || retry_after.get(id).is_none_or(|time| *time <= at))
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .rev()
        .take(if automatic { 30 } else { usize::MAX })
        .collect()
}

#[tauri::command]
pub async fn recover_hex_history(
    app: tauri::AppHandle,
    automatic: Option<bool>,
    known_revision: Option<String>,
) -> Result<Value, String> {
    use tauri::Emitter;
    let _guard = SYNC_LOCK.lock().await;
    let me = Summoner::get_my_summoner().await?;
    let region = sgp::get_current_platform_id().await?;
    let root = crate::lcu::util::token::get_client_install_root();
    let scan_region = region.clone();
    let owner = me.puuid.clone();
    let automatic = automatic.unwrap_or(false);
    let (ids, evidence) = tokio::task::spawn_blocking(move || {
        let Some(root) = root else {
            return (Vec::new(), discovery::ClientLog::default());
        };
        let logs = scan_local_game_ids(&root, &scan_region, automatic).unwrap_or_default();
        (logs, discovery::scan(&root, &owner, automatic))
    })
    .await
    .map_err(|e| e.to_string())?;
    let path = archive_path(&region, &me.puuid)?;
    let current = archive::lookup(&path, known_revision.as_deref());
    let mut journal = journal::Journal::load(&path, &region, &me.puuid);
    let mut journal_issue = journal.as_ref().err().cloned();
    let mut confirmed = evidence.ids.clone();
    if let Ok(book) = &mut journal {
        confirmed.extend(&book.ids);
        if let Some(view) = &current {
            journal_issue = book.remember(view.index.verified_ids.iter().copied()).err();
        }
    }
    let candidates: Vec<_> = ids.iter().chain(&confirmed).copied().collect();
    if automatic
        && current.as_ref().is_some_and(|s| {
            !s.index.has_pending(&candidates, now())
                && !s.index.has_new_observations(&evidence)
                && !s.index.previously_excluded(&confirmed)
        })
    {
        if let Some(issue) = journal_issue {
            return Err(issue);
        }
        return Ok(Value::Null);
    }
    let mut stamp = archive::FileStamp::read(&path);
    let mut doc: Value = if path.try_exists().map_err(|e| e.to_string())? {
        read_archive(&path, &region, &me.puuid)?
    } else {
        json!({"schema":1,"account":{"puuid":me.puuid,"region":region,"riotId":format!("{}#{}",me.game_name,me.tag_line),"profileIconId":me.profile_icon_id,"summonerLevel":me.summoner_level},"games":[],"sync":{"coverage":"partial","at":now()}})
    };
    let archive::Recovery {
        mut excluded,
        retry: mut retry_after,
    } = archive::Recovery::from_doc(&doc);
    let mut attempts: BTreeMap<i64, u64> = doc["recovery"]["retryAttempts"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(k, v)| Some((k.parse().ok()?, v.as_u64()?)))
        .filter(|(id, _)| retry_after.contains_key(id))
        .collect();
    let mut records = archive::take_records(&mut doc, &region)?;
    excluded.retain(|id| !confirmed.contains(id));
    let pending = recovery_pending(
        &candidates,
        &records,
        &excluded,
        &retry_after,
        automatic,
        now(),
    );
    let newest: std::collections::BTreeSet<_> = candidates
        .iter()
        .chain(retry_after.keys())
        .copied()
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .rev()
        .take(5)
        .collect();
    let started = std::time::Instant::now();
    let (mut processed, mut added, mut failures, mut consecutive_failures) = (0, 0, 0, 0);
    let mut warning = String::new();
    let mut last_saved = 0;
    for id in &pending {
        let response = tokio::time::timeout(
            std::time::Duration::from_secs(if automatic { 3 } else { 15 }),
            crate::lcu::util::http::lcu_get_with_status(&format!(
                "lol-match-history/v1/games/{id}"
            )),
        )
        .await;
        let not_found = matches!(&response, Ok(Ok((404, _))));
        let fetched: Result<Value, String> = match response {
            Ok(Ok((200, body))) => serde_json::from_str(&body).map_err(|_| "无效对局数据".into()),
            _ => Err("对局暂时不可读取".into()),
        };
        match fetched.and_then(|g| archive_game_from_lcu(&g, *id, &region, &me.puuid)) {
            Ok(Some(g)) => {
                records.insert(*id, g);
                retry_after.remove(id);
                attempts.remove(id);
                added += 1;
                consecutive_failures = 0;
            }
            Ok(None) if !confirmed.contains(id) => {
                excluded.insert(*id);
                retry_after.remove(id);
                attempts.remove(id);
                consecutive_failures = 0;
            }
            Ok(None) | Err(_) => {
                let attempt = attempts.entry(*id).or_default();
                let delay = archive::Recovery::delay(*attempt, newest.contains(id));
                retry_after.insert(*id, now() + delay);
                *attempt = attempt.saturating_add(1);
                failures += 1;
                if !not_found {
                    consecutive_failures += 1;
                } else {
                    consecutive_failures = 0;
                }
            }
        }
        processed += 1;
        let progress =
            json!({"processed":processed,"total":pending.len(),"added":added,"failures":failures});
        let _ = app.emit("hex-history-recovery-progress", &progress);
        if processed % 20 == 0 && processed < pending.len() && added > last_saved {
            doc["games"] = json!(records.values().collect::<Vec<_>>());
            doc["recovery"] = json!({"logIds":ids.len(),"processed":processed,"total":pending.len(),"added":added,"failures":failures,"excludedIds":excluded,"retryAfter":retry_after,"retryAttempts":attempts,"at":now()});
            if stamp != archive::FileStamp::read(&path) {
                return Err("归档文件已更改，请重新同步".into());
            }
            save_doc(&path, &doc)?;
            stamp = archive::FileStamp::read(&path);
            doc["games"] = Value::Null;
            last_saved = added;
        }
        if !automatic && consecutive_failures >= 5 {
            warning = "连续读取失败，已保存成功补录的对局；稍后可继续补齐".into();
            break;
        }
        if automatic && started.elapsed() >= std::time::Duration::from_secs(20) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let recovered_total = records
        .values()
        .filter(|g| g["archiveSource"] == "local-log-lcu-detail")
        .count();
    // A brief end-of-game response may already be gone when a log fills the gap.
    let checks_changed = discovery::merge_points(&mut doc, &records, &evidence);
    if let Ok(book) = &mut journal {
        if current.is_none() || added > 0 {
            journal_issue = book
                .remember(
                    records
                        .values()
                        .filter_map(|game| journal::confirmed(game, &region, &me.puuid)),
                )
                .err();
        }
    }
    if let Some(issue) = journal_issue {
        warning = issue;
    }
    let counter_changed = settlement::apply(&mut doc, &records);
    doc["games"] = Value::Array(records.into_values().collect());
    doc["recovery"] = json!({"logIds":ids.len(),"processed":processed,"total":pending.len(),"added":added,"recoveredTotal":recovered_total,"failures":failures,"excludedIds":excluded,"retryAfter":retry_after,"retryAttempts":attempts,"warning":warning,"at":now()});
    if ids.is_empty() && evidence.ids.is_empty() && !automatic && warning.is_empty() {
        doc["recovery"]["warning"] =
            json!("未找到本机对局日志，仍已检查可用的客户端战绩和待补录编号");
    }
    if checks_changed || counter_changed || processed > 0 || stamp.is_none() || !automatic {
        if stamp != archive::FileStamp::read(&path) {
            return Err("归档文件已更改，请重新同步".into());
        }
        save_doc(&path, &doc)?;
        stamp = archive::FileStamp::read(&path);
    }
    if added > 0 {
        crate::game_cache::invalidate_all("本机历史已自动补齐");
    }
    display_archive(&doc, stamp, current.map(|s| s.legacy).unwrap_or_default())
}

/// LCU's existing history cache is reused; filter before taking the requested count.
static RECENT: LazyLock<moka::future::Cache<String, Arc<MatchHistory>>> = LazyLock::new(|| {
    moka::future::Cache::builder()
        .max_capacity(100)
        .expire_after(crate::game_cache::GameScopedExpiry)
        .build()
});
pub fn invalidate_recent() {
    RECENT.invalidate_all();
}
pub async fn recent_hex(puuid: &str, count: usize, queue: i32) -> Result<MatchHistory, String> {
    recent_hex_in_season(puuid, count, queue, None).await
}

pub(super) async fn recent_hex_in_season(
    puuid: &str,
    count: usize,
    queue: i32,
    season: Option<i32>,
) -> Result<MatchHistory, String> {
    let region = sgp::get_current_platform_id().await?;
    let limit = if count > 100 { 200 } else { 100 };
    let mh = RECENT
        .try_get_with(format!("{region}:{puuid}:{limit}"), async {
            let mut result = MatchHistory::default();
            result.platform_id = region.clone();
            // Prefer complete local archive for the owner, merge with fresh server summaries.
            if let Ok(path) = archive_path(&region, puuid) {
                if let Ok(doc) = read_archive(&path, &region, puuid) {
                    if let Some(records) = doc["games"].as_array() {
                        result = archived_games(records, &region, puuid);
                    }
                }
            }
            let mut seen: std::collections::HashSet<_> =
                result.games.games.iter().map(|g| g.game_id).collect();
            for offset in (0..limit).step_by(100) {
                match sgp::fetch_match_history_summary(&region, puuid, offset, 100).await {
                    Ok(raw) => {
                        let page = sgp::map_sgp_to_match_history(&raw, &region, puuid);
                        let n = page.games.games.len();
                        for g in page.games.games {
                            if seen.insert(g.game_id) {
                                result.games.games.push(g);
                            }
                        }
                        if n < 100 {
                            break;
                        }
                    }
                    Err(_) => {
                        if result.games.games.is_empty() {
                            result = MatchHistory::get_match_history_by_puuid(puuid, 0, 49).await?;
                        }
                        break;
                    }
                }
            }
            result
                .games
                .games
                .sort_by(|a, b| b.game_creation_date.cmp(&a.game_creation_date));
            Ok::<Arc<MatchHistory>, String>(Arc::new(result))
        })
        .await
        .map_err(|e| e.to_string())?;
    Ok(season::recent(&mh, count, queue, season))
}

#[tauri::command]
pub async fn query_hex_history(
    region: String,
    name: String,
    beg_index: i32,
    queue: i32,
    champion: i32,
    page_size: Option<usize>,
    season: Option<i32>,
) -> Result<MatchHistory, String> {
    let page_size = page_size.unwrap_or(10).clamp(1, 100);
    let region = if region.is_empty() {
        sgp::get_current_platform_id().await?
    } else {
        region
    };
    let (game_name, tag) = name.rsplit_once('#').ok_or("请填写完整的 名字#TAG")?;
    let puuid = sgp::resolve_puuid_by_riot_id(game_name, tag).await?;
    let mut result = MatchHistory::default();
    result.platform_id = region.clone();
    result.beg_index = beg_index;
    result.end_index = beg_index;
    let mut seen = std::collections::HashSet::new();
    for start in (beg_index.max(0)..10000).step_by(100) {
        let raw = sgp::fetch_match_history_summary(&region, &puuid, start, 100).await?;
        let page = sgp::map_sgp_to_match_history(&raw, &region, &puuid);
        if page.games.games.is_empty() {
            break;
        }
        let fingerprint = page
            .games
            .games
            .iter()
            .map(|g| g.game_id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        if !seen.insert(fingerprint) {
            return Err("接口返回重复页，请稍后重试".into());
        }
        for (i, g) in page.games.games.into_iter().enumerate() {
            result.end_index = start + i as i32;
            if matches!(g.queue_id, 2400 | 2410 | 2450)
                && season::matches(&g.game_detail.game_version, season)
                && (queue == 0 || g.queue_id == queue)
                && (champion <= 0
                    || g.participants
                        .first()
                        .is_some_and(|p| p.champion_id == champion))
            {
                result.games.games.push(g);
                if result.games.games.len() == page_size {
                    result.enrich_info_cn().ok();
                    return Ok(result);
                }
            }
        }
    }
    result.enrich_info_cn().ok();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_identity_is_retryable_even_when_player_is_not_visible_yet() {
        let stub = json!({"gameId":11,"platformId":"NJ100","queueId":2400,"participantIdentities":[],"participants":[]});
        assert!(archive_game_from_lcu(&stub, 11, "NJ100", "me").is_err());
        let mut waiting = stub.clone();
        waiting["participantIdentities"] = json!([{"participantId":1,"player":{"puuid":"me"}}]);
        waiting["queueId"] = Value::Null;
        assert!(archive_game_from_lcu(&waiting, 11, "NJ100", "me").is_err());
    }

    #[test]
    fn retry_survives_a_rotated_game_log_and_ignores_already_synced_ids() {
        let retry = BTreeMap::from([(70, 100), (71, 100), (72, 200), (73, 0)]);
        let excluded = std::collections::BTreeSet::from([73]);
        let known = BTreeMap::from([(71, ())]);
        assert_eq!(
            recovery_pending(&[], &known, &excluded, &retry, true, 100),
            vec![70]
        );
        assert_eq!(
            recovery_pending(&[72, 70, 70], &known, &excluded, &retry, false, 100),
            vec![72, 70]
        );
    }

    #[test]
    fn summaries_are_hints_only_and_waiting_for_complete_details_is_durable() {
        let mut data = json!({"games":{"games":[{"gameId":12,"queueId":2400,"platformId":"NJ100",
            "participantIdentities":[{"participantId":1,"player":{"puuid":"me"}}],
            "participants":[{"participantId":1,"stats":{"win":true}}]}]}});
        let hints = discovery::Recent::read(&data, "NJ100", "me");
        assert_eq!(hints.ids.iter().copied().collect::<Vec<_>>(), vec![12]);
        assert!(hints.complete.is_empty());
        assert!(discovery::Recent::read(&data, "NJ100", "another")
            .ids
            .is_empty());
        assert!(discovery::Recent::read(&data, "HN1", "me").ids.is_empty());
        data["games"]["games"][0]["queueId"] = json!(450);
        assert!(discovery::Recent::read(&data, "NJ100", "me").ids.is_empty());

        let mut doc =
            json!({"games":[],"recovery":{"excludedIds":[12,13],"retryAfter":{"22":900}}});
        let mut records = BTreeMap::new();
        assert!(discovery::queue_missing(&mut doc, &records, &hints.ids));
        let state = archive::Recovery::from_doc(&doc);
        assert_eq!(state.retry.get(&12), Some(&0));
        assert_eq!(state.retry.get(&22), Some(&900));
        assert!(state.excluded.contains(&13));
        assert!(!state.excluded.contains(&12));
        assert!(!discovery::queue_missing(&mut doc, &records, &hints.ids));
        records.insert(12, json!({"gameId":12}));
        assert!(discovery::queue_missing(&mut doc, &records, &hints.ids));
        assert!(doc["recovery"]["retryAfter"].get("12").is_none());
    }

    #[test]
    fn client_log_needs_same_game_account_and_positive_stable_totals() {
        let line = |id, w, l| {
            format!("OKAY|  rcp-fe-lol-postgame| Lifetime stats EOG observation: gameId={id}, wins={w}, losses={l}.\n")
        };
        let flow = |id, p: &str| {
            format!(
                r#"flow {{"gameData":{{"gameId":{id},"champions":[{{"puuid":"{p}"}}],"queue":{{"gameMode":"KIWI"}}}}}}"#
            )
        };
        let samples = format!(
            "{}\n{}\n{}\n{}\n{}{}{}{}{}{}{}{}",
            flow(10, "me"),
            flow(11, "other"),
            flow(12, "me"),
            flow(13, "me"),
            line(10, 0, 0),
            line(10, 7, 8),
            line(10, 7, 8),
            line(11, 7, 8),
            line(12, 5, 2),
            line(12, 5, 3),
            line(13, 0, 0),
            line(14, 1, 2)
        );
        let parsed = discovery::ClientLog::read(samples.as_bytes(), "me").unwrap();
        assert_eq!(parsed.ids.into_iter().collect::<Vec<_>>(), [10, 12, 13]);
        assert_eq!(parsed.points.get(&10), Some(&Some([7, 8])));
        assert_eq!(parsed.points.get(&12), Some(&None));
        for id in [11, 13, 14] {
            assert!(!parsed.points.contains_key(&id))
        }
    }
    /// Optional local QA. Reads an explicit archive and reports aggregate counts only.
    #[test]
    #[ignore = "requires HEXARAM_TEST_ARCHIVE; never writes to the archive"]
    fn inspect_real_archive_read_only() {
        let path = std::path::PathBuf::from(
            std::env::var_os("HEXARAM_TEST_ARCHIVE").expect("set HEXARAM_TEST_ARCHIVE"),
        );
        let start = std::time::Instant::now();
        let doc: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let account = &doc["account"];
        let puuid = account["puuid"].as_str().unwrap();
        let region = account["region"].as_str().unwrap();
        archive::check_account(&doc, region, puuid).unwrap();
        let games = doc["games"].as_array().unwrap();
        let expected: Vec<_> = games
            .iter()
            .filter_map(|game| {
                let player = game["participants"]
                    .as_array()?
                    .iter()
                    .find(|p| p["puuid"] == puuid)?;
                Some((
                    game["gameId"].as_i64()?,
                    player["win"].as_bool()?,
                    player["kills"].as_i64()?,
                    game["gameVersion"].as_str().unwrap_or_default(),
                    player["championId"].as_i64()?,
                ))
            })
            .collect();
        let response = display_archive(&doc, archive::FileStamp::read(&path), Vec::new()).unwrap();
        let rows = response["games"].as_array().unwrap();
        assert_eq!(rows.len(), expected.len());
        assert!(response["clientSummary"] == doc["clientSummary"]);
        assert!(response["clientSummaries"] == doc["clientSummaries"]);
        for (row, (id, win, kills, version, champion)) in rows.iter().zip(expected) {
            assert!(row["gameId"] == id);
            assert!(row["participants"][0]["stats"]["win"] == win);
            assert!(row["participants"][0]["stats"]["kills"] == kills);
            assert!(row["participants"][0]["championId"] == champion);
            assert!(row["gameDetail"]["gameVersion"] == version);
        }
        let normal = rows
            .iter()
            .filter(|r| {
                matches!(r["queueId"].as_i64(), Some(2400 | 2410 | 2450))
                    && !r["gameDetail"]["participants"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|p| p["stats"]["gameEndedInEarlySurrender"] == true)
            })
            .count();
        let elapsed = start.elapsed();
        // Simulate a first page containing only known games, without contacting a server.
        let page = json!({"games":games.iter().rev().take(100).map(|g|json!({"json":{"gameId":g["gameId"],"platformId":g["platformId"]}})).collect::<Vec<_>>()});
        let revision = response["revision"].as_str();
        let check = std::time::Instant::now();
        let known: Vec<_> = games.iter().filter_map(|g| g["gameId"].as_i64()).collect();
        for _ in 0..100 {
            let view = archive::lookup(&path, revision).expect("view changed during check");
            assert!(view.index.unchanged(account, Some(&page), &[], None));
            assert!(!view.index.has_pending(&known, now()));
        }
        println!(
            "rows={} normal={} retryCount={} load_and_check={:?} known_pages_100={:?}",
            rows.len(),
            normal,
            response["recovery"]["retryCount"],
            elapsed,
            check.elapsed()
        );
    }

    #[test]
    fn local_log_index_detects_new_and_changed_files_and_isolates_regions() {
        let root = std::env::temp_dir().join(format!("hexaram-{}", uuid::Uuid::new_v4()));
        let dir = root.join("Logs/GameLogs/2026-10-01");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("sample_r3dlog.txt");
        std::fs::write(&path, "-PlatformID=NJ100 -GameID=42").unwrap();
        assert_eq!(scan_local_game_ids(&root, "NJ100", true).unwrap(), vec![42]);
        assert!(scan_local_game_ids(&root, "HN1", true).unwrap().is_empty());
        std::fs::write(&path, "-PlatformID=NJ100 -GameID=564").unwrap();
        assert_eq!(
            scan_local_game_ids(&root, "NJ100", true).unwrap(),
            vec![564]
        );
        std::fs::remove_file(&path).unwrap();
        assert!(scan_local_game_ids(&root, "NJ100", true)
            .unwrap()
            .is_empty());
        std::fs::remove_dir(&dir).unwrap();
        std::fs::remove_dir(root.join("Logs/GameLogs")).unwrap();
        std::fs::remove_dir(root.join("Logs")).unwrap();
        std::fs::remove_dir(&root).unwrap();
    }

    #[test]
    fn recovery_summary_counts_deferred_games_without_exposing_internal_ids() {
        let doc = json!({
            "account":{"puuid":"me","region":"NJ100"}, "games":[{"gameId":19}],
            "recovery":{"failures":0,"retryAfter":{"3":400,"5":500,"19":600,"12":700},"excludedIds":[11,12]},
            "sync":{"coverage":"available-window"}
        });
        let result = mapped(&doc).unwrap();
        assert_eq!(result["recovery"]["retryCount"], 2);
        assert!(result["recovery"].get("retryAfter").is_none());
        assert!(result["recovery"].get("excludedIds").is_none());
        assert_eq!(doc["recovery"]["retryAfter"]["3"], 400);
    }

    #[test]
    fn archived_results_never_substitute_another_player_or_an_unsettled_game() {
        let doc = json!({"account":{"puuid":"me","region":"NJ100"}, "games":[
            {"gameId":42,"participants":[{"puuid":"other","win":true}]},
            {"gameId":43,"participants":[{"puuid":"me","kills":5}]}
        ]});
        assert_eq!(mapped(&doc).unwrap()["games"], json!([]));
    }

    #[test]
    fn archive_mapping_keeps_the_correct_player_and_match_details() {
        let game = json!({"gameId":42,"platformId":"NJ100","queueId":2400,
            "gameCreation":1700000000000_i64,"gameDuration":500,
            "participants":[{"participantId":1,"puuid":"teammate","championId":22},
                {"participantId":2,"puuid":"me","championId":55,"kills":7,"win":true}]});
        let doc = json!({"account":{"puuid":"me","region":"NJ100"}, "games":[game]});
        let result = mapped(&doc).unwrap();
        let mapped = &result["games"][0];
        assert_eq!(mapped["gameId"], 42);
        assert_eq!(mapped["participants"][0]["championId"], 55);
        assert_eq!(mapped["participants"][0]["stats"]["kills"], 7);
        assert_eq!(
            mapped["gameDetail"]["participants"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn automatic_recovery_continues_past_already_saved_recent_logs() {
        let ids: Vec<_> = (1..=100).collect();
        let known: BTreeMap<_, _> = (71..=100).map(|id| (id, json!({}))).collect();
        let excluded = std::collections::BTreeSet::from([70]);
        let retry = BTreeMap::from([(69, 200)]);
        let pending = recovery_pending(&ids, &known, &excluded, &retry, true, 100);
        assert_eq!(pending.len(), 30);
        assert_eq!(pending[0], 68);
        assert!(!pending.contains(&69));
        assert!(recovery_pending(&ids, &known, &excluded, &retry, true, 201).contains(&69));
        assert!(recovery_pending(&ids, &known, &excluded, &retry, false, 100).contains(&69));
    }
    #[test]
    fn log_index_only_accepts_game_id_in_matching_region() {
        assert_eq!(
            game_id_from_log("-GameID=901234567890 -PlatformID=NJ100", "NJ100"),
            Some(901234567890)
        );
        assert_eq!(
            game_id_from_log("-GameID=901234567890 -PlatformID=TJ100", "NJ100"),
            None
        );
        assert_eq!(
            game_id_from_log("-GameID=wrong -PlatformID=NJ100", "NJ100"),
            None
        );
        assert!(log_predates_mayhem("2025-10-01T22-31-03"));
        assert!(!log_predates_mayhem("2025-10-23T20-17-19"));
        assert!(!log_predates_mayhem("unknown-old-logs"));
    }
    #[test]
    fn recovered_details_preserve_stats_and_require_the_actual_player() {
        let identities:Vec<Value>=(1..=10).map(|i|json!({"participantId":i,"player":{"puuid":if i==7{"me"}else{"other"},"gameName":"player","tagLine":"1"}})).collect();
        let participants:Vec<Value>=(1..=10).map(|i|json!({"participantId":i,"teamId":if i<=5{100}else{200},"championId":22,"stats":{"win":i<=5,"kills":i,"playerAugment1":1058,"item0":3006,"totalDamageDealtToChampions":2000}})).collect();
        let raw = json!({"gameId":42,"platformId":"NJ100","queueId":2400,"gameCreation":1700000000000_i64,"participants":participants,"participantIdentities":identities});
        let recovered = archive_game_from_lcu(&raw, 42, "NJ100", "me")
            .unwrap()
            .unwrap();
        assert_eq!(recovered["participants"][6]["puuid"], "me");
        assert_eq!(recovered["participants"][6]["kills"], 7);
        assert_eq!(recovered["participants"][6]["playerAugment1"], 1058);
        assert_eq!(recovered["participants"][6]["item0"], 3006);
        assert!(archive_game_from_lcu(&raw, 42, "NJ100", "absent")
            .unwrap()
            .is_none());
        assert!(archive_game_from_lcu(&raw, 43, "NJ100", "me").is_err());
        assert!(archive_game_from_lcu(&raw, 42, "TJ100", "me").is_err());
        let mut non_mayhem = raw.clone();
        non_mayhem["queueId"] = json!(450);
        assert!(archive_game_from_lcu(&non_mayhem, 42, "NJ100", "me")
            .unwrap()
            .is_none());
        let mut partial = raw.clone();
        partial["participants"].as_array_mut().unwrap().pop();
        assert!(archive_game_from_lcu(&partial, 42, "NJ100", "me").is_err());
    }
    #[test]
    fn client_counter_requires_matching_identity_game_and_mayhem_queue() {
        let eog = json!({"gameId":42,"localPlayer":{"puuid":"me","wins":552,"losses":559}});
        let mut records =
            BTreeMap::from([(42, json!({"gameId":42,"queueId":2400,"gameCreation":1}))]);
        let c = verified_client_summary(&eog, "me", &records).unwrap();
        assert_eq!(c["wins"], 552);
        assert_eq!(c["losses"], 559);
        assert_eq!(c["queueId"], 2400);
        assert!(verified_client_summary(&eog, "other", &records).is_none());
        records.get_mut(&42).unwrap()["queueId"] = json!(420);
        assert!(verified_client_summary(&eog, "me", &records).is_none());
        assert!(verified_client_summary(&eog, "me", &BTreeMap::new()).is_none());
    }
    #[test]
    fn parses_split_flight_without_executing_scripts() {
        let data = json!({"champions":[{"champion_id":57,"tier":2,"rank":20}],"data":[{"id":1068,"champion_ids":[],"smallIcon":"icon","performance":84.84}]});
        let stream = format!("13:{}\n", data);
        let (a, b) = stream.split_at(20);
        let html = format!(
            "<script>self.__next_f.push({})</script><script>self.__next_f.push({})</script>",
            json!([1, a]),
            json!([1, b])
        );
        let out = parse_mayhem(&html).unwrap();
        assert_eq!(out["champions"][0]["champion_id"], 57);
        assert!(out["augments"][0].get("winRate").is_none());
        assert!(parse_mayhem("<html>blocked</html>").is_err());
    }
    #[test]
    fn accounts_are_isolated_by_region_and_paths_are_validated() {
        assert_ne!(
            archive_path("NJ100", "abc").unwrap(),
            archive_path("HN1", "abc").unwrap()
        );
        assert!(archive_path("NJ100", "../account").is_err());
        assert!(archive_path("../../", "abc").is_err());
    }
}

#[tauri::command]
pub async fn get_hex_champion_pool() -> Result<Value, String> {
    use crate::lcu::util::http::lcu_get;
    let flow: Value = lcu_get("/lol-gameflow/v1/session").await?;
    let queue = flow
        .pointer("/gameData/queue/id")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let phase = flow["phase"].as_str().unwrap_or("");
    if phase != "ChampSelect" || ![2400, 2410, 2450].contains(&queue) {
        return Ok(json!({"phase":phase,"queue":queue,"current":0,"bench":[],"allies":[]}));
    }
    let session: Value = lcu_get("/lol-champ-select/v1/session").await?;
    let local = session["localPlayerCellId"].as_i64().unwrap_or(-1);
    let mut current = 0;
    let mut allies = Vec::new();
    if let Some(team) = session["myTeam"].as_array() {
        for player in team {
            let id = player["championId"].as_i64().unwrap_or(0);
            if player["cellId"].as_i64() == Some(local) {
                current = id;
            } else if id > 0 {
                allies.push(id);
            }
        }
    }
    let bench: Vec<i64> = session["benchChampions"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v["championId"].as_i64())
                .filter(|id| *id > 0)
                .collect()
        })
        .unwrap_or_default();
    Ok(json!({"phase":phase,"queue":queue,"current":current,"bench":bench,"allies":allies}))
}
