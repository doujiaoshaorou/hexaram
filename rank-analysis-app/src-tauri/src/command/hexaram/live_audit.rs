//! Optional, aggregate-only cross-check of the signed-in player's own archive.
//! Never change client state, write to an archive or print a player / game identifier.
use super::*;
use crate::lcu::util::http::lcu_get;
use std::collections::BTreeSet;

#[tokio::test]
#[ignore = "requires a running League client; reads phase and roster counts only"]
async fn inspect_gameflow_read_only() {
    use crate::lcu::util::http::lcu_get;
    use serde_json::Value;
    for step in 1..=2 {
        let phase = lcu_get::<String>("/lol-gameflow/v1/gameflow-phase")
            .await
            .unwrap();
        let session = lcu_get::<Value>("/lol-gameflow/v1/session")
            .await
            .unwrap_or_default();
        let eog = lcu_get::<Value>("/lol-end-of-game/v1/eog-stats-block")
            .await
            .unwrap_or_default();
        let data = &session["gameData"];
        let count = |v: &Value| v.as_array().map_or(0, Vec::len);
        println!("check={step} phase={phase} session_phase={} queue={} team_slots={}/{} end_screen={} same_game={}",
            session["phase"],data["queue"]["id"],count(&data["teamOne"]),count(&data["teamTwo"]),eog["gameId"].is_number(),
            eog["gameId"].is_number() && eog["gameId"] == data["gameId"]);
        if step == 1 {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
    }
}

#[tokio::test]
#[ignore = "requires a logged-in League client and HEXARAM_TEST_ARCHIVE; GET only"]
async fn audit_own_history_read_only() -> Result<(), &'static str> {
    let path = std::path::PathBuf::from(
        std::env::var_os("HEXARAM_TEST_ARCHIVE").ok_or("no archive selected")?,
    );
    let me = Summoner::get_my_summoner()
        .await
        .map_err(|_| "client unavailable")?;
    let region = sgp::get_current_platform_id()
        .await
        .map_err(|_| "region unavailable")?;
    let mut doc = read_archive(&path, &region, &me.puuid)
        .map_err(|_| "wrong account/region or unreadable file")?;
    let games = archive::take_records(&mut doc, &region).map_err(|_| "invalid archive")?;
    println!("account and region verified, archived={}", games.len());
    let local = lcu_get::<Value>(&format!(
        "lol-match-history/v1/products/lol/{}/matches?begIndex=0&endIndex=49",
        me.puuid
    ))
    .await
    .map_err(|_| "recent history unavailable")?;
    let rows = local["games"]["games"].as_array().ok_or("bad history")?;
    let mut missing = 0;
    let mut summaries = 0;
    for g in rows {
        if g["platformId"] != region {
            continue;
        }
        if !games.contains_key(&g["gameId"].as_i64().ok_or("invalid id")?) {
            missing += 1
        }
        if g["participants"].as_array().is_some_and(|ps| ps.len() == 1) {
            summaries += 1
        }
    }
    println!(
        "client rows={}, one-player summaries={summaries}, unarchived={missing}",
        rows.len()
    );
    let mut full = BTreeSet::new();
    let mut new = BTreeSet::new();
    let mut bad = 0;
    let mut conflicts = 0;
    let mut different_remakes = 0;
    let mut oldest = None;
    let mut newest = None;
    for start in (0..=2500).step_by(100) {
        let raw = sgp::fetch_match_history_summary(&region, &me.puuid, start, 100)
            .await
            .map_err(|_| "history unavailable")?;
        let page = raw["games"].as_array().ok_or("invalid history")?;
        let before = full.len();
        for w in page {
            let g = &w["json"];
            let Some(p) = g["participants"]
                .as_array()
                .and_then(|ps| ps.iter().find(|p| p["puuid"] == me.puuid))
            else {
                bad += 1;
                continue;
            };
            if g["platformId"] != region || !p["win"].is_boolean() {
                bad += 1;
                continue;
            }
            let id = g["gameId"].as_i64().ok_or("invalid id")?;
            full.insert(id);
            let time = g["gameCreation"].as_i64().ok_or("invalid time")?;
            oldest = Some(oldest.map_or(time, |v: i64| v.min(time)));
            newest = Some(newest.map_or(time, |v: i64| v.max(time)));
            let Some(saved) = games.get(&id) else {
                new.insert(id);
                continue;
            };
            let Some(own) = saved["participants"]
                .as_array()
                .and_then(|ps| ps.iter().find(|p| p["puuid"] == me.puuid))
            else {
                bad += 1;
                continue;
            };
            if g["queueId"] != saved["queueId"]
                || p["win"] != own["win"]
                || p["championId"] != own["championId"]
            {
                conflicts += 1
            }
            let remake = |row: &Value| {
                row["participants"]
                    .as_array()
                    .is_some_and(|ps| ps.iter().any(|v| v["gameEndedInEarlySurrender"] == true))
            };
            if remake(g) != remake(saved) {
                different_remakes += 1
            }
        }
        println!("offset={start}, returned={}, unique={}, new={}, skipped={bad}, conflicts={conflicts}, remake changes={different_remakes}",page.len(),full.len(),new.len());
        if page.is_empty() || full.len() == before {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(280)).await;
    }
    if let (Some(lo), Some(hi)) = (oldest, newest) {
        let not_listed = games
            .iter()
            .filter(|(id, g)| {
                !full.contains(id)
                    && g["gameCreation"]
                        .as_i64()
                        .is_some_and(|n| n >= lo && n <= hi)
            })
            .count();
        println!("visible interval {lo}..{hi}, archived only inside interval={not_listed}");
    }
    Ok(())
}

/// Simulate two independent omissions in memory. Never pass the real path to
/// save_doc, never alter the installation or print identifiers.
#[tokio::test]
#[ignore = "requires an explicitly selected personal archive and logged-in client, GET only"]
async fn simulate_recovery_read_only() -> Result<(), &'static str> {
    let path = std::path::PathBuf::from(
        std::env::var_os("HEXARAM_TEST_ARCHIVE").ok_or("select an archive")?,
    );
    let me = Summoner::get_my_summoner()
        .await
        .map_err(|_| "client unavailable")?;
    let region = sgp::get_current_platform_id()
        .await
        .map_err(|_| "region unavailable")?;
    let mut doc =
        read_archive(&path, &region, &me.puuid).map_err(|_| "verify current player and archive")?;
    let mut records = archive::take_records(&mut doc, &region).map_err(|_| "bad archive")?;
    let local = lcu_get::<Value>(&format!(
        "lol-match-history/v1/products/lol/{}/matches?begIndex=0&endIndex=49",
        me.puuid
    ))
    .await
    .map_err(|_| "list unavailable")?;
    let recent = discovery::Recent::read(&local, &region, &me.puuid);
    let id = recent
        .ids
        .iter()
        .rev()
        .find(|id| records.contains_key(*id))
        .copied()
        .ok_or("no known recent game")?;
    let original = records.remove(&id).ok_or("bad sample")?;
    assert!(discovery::queue_missing(&mut doc, &records, &recent.ids));
    let retries = archive::Recovery::from_doc(&doc);
    assert!(recovery_pending(
        &[],
        &records,
        &retries.excluded,
        &retries.retry,
        true,
        now()
    )
    .contains(&id));
    let detail = local_settlement_game(id, &region, &me.puuid)
        .await
        .ok_or("detail not yet available")?;
    let identity = |g: &Value| {
        g["participants"]
            .as_array()
            .and_then(|ps| ps.iter().find(|p| p["puuid"] == me.puuid))
            .map(|p| {
                (
                    p["championId"].as_i64(),
                    p["win"].as_bool(),
                    p["kills"].as_i64(),
                    p["deaths"].as_i64(),
                    p["assists"].as_i64(),
                )
            })
    };
    assert!(
        identity(&detail) == identity(&original)
            && detail["gameCreation"] == original["gameCreation"]
    );
    records.insert(id, detail);
    assert!(discovery::queue_missing(&mut doc, &records, &recent.ids));
    println!("recent summary -> durable ID -> local detail with matching KDA -> cleared retry");
    let mut scan = window::Window::new(true);
    let mut held = None;
    for start in (0..=2000).step_by(100) {
        let raw = sgp::fetch_match_history_summary(&region, &me.puuid, start, 100)
            .await
            .map_err(|_| "server unavailable")?;
        if start == 200 {
            let id = raw["games"]
                .as_array()
                .ok_or("invalid page")?
                .iter()
                .filter_map(|w| w["json"]["gameId"].as_i64())
                .find(|id| records.contains_key(id) && !recent.ids.contains(id))
                .ok_or("no known third-page game")?;
            held = records.remove(&id).map(|g| (id, g));
        }
        match scan.read(&raw, &mut records, &region, &me.puuid)? {
            window::Step::End => break,
            window::Step::CaughtUp => return Err("unexpected early stop"),
            window::Step::Next(_) => {}
        }
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
    }
    let (id, saved) = held.ok_or("not enough pages")?;
    let restored = records.get(&id).ok_or("missing after scan")?;
    assert!(
        identity(&saved) == identity(restored) && saved["gameCreation"] == restored["gameCreation"]
    );
    println!("third-page gap restored, {} verified, {} inserted (including simulated gap), {} incomplete",scan.seen.len(),scan.inserted,scan.incomplete.len());
    Ok(())
}

/// Use only explicitly selected local data. This check performs no network I/O.
#[test]
#[ignore = "requires HEXARAM_TEST_ARCHIVE and HEXARAM_TEST_GAME_ROOT, read-only"]
fn inspect_local_sources() -> Result<(), &'static str> {
    let path = std::path::PathBuf::from(
        std::env::var_os("HEXARAM_TEST_ARCHIVE").ok_or("select an archive")?,
    );
    let root = std::path::PathBuf::from(
        std::env::var_os("HEXARAM_TEST_GAME_ROOT").ok_or("select a game installation")?,
    );
    let mut doc: Value = serde_json::from_slice(&std::fs::read(path).map_err(|_| "read failed")?)
        .map_err(|_| "invalid archive")?;
    let account = doc["account"].clone();
    let user = account["puuid"].as_str().ok_or("missing identity")?;
    let region = account["region"].as_str().ok_or("missing platform")?;
    let records = archive::take_records(&mut doc, region).map_err(|_| "bad archive")?;
    let start = std::time::Instant::now();
    let logs = scan_local_game_ids(&root, region, false).map_err(|_| "missing game logs")?;
    let evidence = discovery::scan(&root, user, false);
    let cold = start.elapsed();
    let follow = std::time::Instant::now();
    let cached = discovery::scan(&root, user, true);
    let warm = follow.elapsed();
    assert!(cached.ids == evidence.ids && cached.points == evidence.points);
    let unique: BTreeSet<_> = logs.iter().chain(evidence.ids.iter()).collect();
    let unknown = unique
        .iter()
        .filter(|id| !records.contains_key(**id))
        .count();
    discovery::merge_points(&mut doc, &records, &evidence);
    assert!(!discovery::merge_points(&mut doc, &records, &evidence));
    let count = doc["clientChecks"].as_object().map_or(0, |m| m.len());
    println!("games={}, logs={}, client ids={}, unique={}, unarchived={unknown}, observations={count}, cold={cold:?}, client cache={warm:?}",records.len(),logs.len(),evidence.ids.len(),unique.len());
    Ok(())
}

#[tokio::test]
#[ignore = "requires a logged-in League client and HEXARAM_TEST_ARCHIVE; GET only"]
async fn verify_own_remake_details() -> Result<(), &'static str> {
    let path = std::path::PathBuf::from(
        std::env::var_os("HEXARAM_TEST_ARCHIVE").ok_or("no archive selected")?,
    );
    let me = Summoner::get_my_summoner()
        .await
        .map_err(|_| "client unavailable")?;
    let region = sgp::get_current_platform_id()
        .await
        .map_err(|_| "region unavailable")?;
    let mut doc = read_archive(&path, &region, &me.puuid)
        .map_err(|_| "wrong account/region or unreadable file")?;
    let games = archive::take_records(&mut doc, &region).map_err(|_| "invalid archive")?;
    let local = lcu_get::<Value>(&format!(
        "lol-match-history/v1/products/lol/{}/matches?begIndex=0&endIndex=49",
        me.puuid
    ))
    .await
    .map_err(|_| "recent history unavailable")?;
    let rows = local["games"]["games"].as_array().ok_or("bad history")?;
    let personal = rows
        .iter()
        .filter(|g| {
            g["participantIdentities"]
                .as_array()
                .is_some_and(|ids| ids.iter().any(|i| i["player"]["puuid"] == me.puuid))
        })
        .count();
    println!("client rows={}, with own identity={personal}", rows.len());
    let last = games
        .get(
            &doc["clientSummary"]["gameId"]
                .as_i64()
                .ok_or("missing counter")?,
        )
        .ok_or("no source")?;
    let season = last["gameVersion"]
        .as_str()
        .and_then(|s| s.split_once('.'))
        .ok_or("no season")?
        .0;
    let early = |g: &Value| {
        g["participants"]
            .as_array()
            .is_some_and(|ps| ps.iter().any(|p| p["gameEndedInEarlySurrender"] == true))
    };
    let mut request = 0;
    let mut verified = 0;
    let mut conflicts = 0;
    let mut unavailable = 0;
    for (id, saved) in &games {
        if saved["queueId"] != last["queueId"]
            || !saved["gameVersion"]
                .as_str()
                .is_some_and(|s| s.starts_with(&format!("{season}.")))
            || !early(saved)
        {
            continue;
        }
        if request >= 60 {
            break;
        }
        request += 1;
        tokio::time::sleep(std::time::Duration::from_millis(450)).await;
        let Some(raw) = local_settlement_game(*id, &region, &me.puuid).await else {
            unavailable += 1;
            continue;
        };
        let player = |g: &Value| {
            g["participants"]
                .as_array()
                .and_then(|ps| ps.iter().find(|p| p["puuid"] == me.puuid))
                .map(|p| {
                    (
                        p["championId"].as_i64(),
                        p["win"].as_bool(),
                        p["kills"].as_i64(),
                        p["deaths"].as_i64(),
                        p["assists"].as_i64(),
                    )
                })
        };
        if early(&raw)
            && player(&raw) == player(saved)
            && raw["queueId"] == saved["queueId"]
            && raw["gameCreation"] == saved["gameCreation"]
        {
            verified += 1
        } else {
            conflicts += 1
        }
    }
    println!("remake lookups={request}, same participant/queue/result/KDA/time and early flag={verified}, conflicts={conflicts}, unavailable={unavailable}");
    Ok(())
}
