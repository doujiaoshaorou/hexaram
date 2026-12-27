//! Public ARAM: Mayhem ratings and observed win rates. Only request the two
//! pages for the selected champion. No player identifiers leave the machine.
use super::hexaram::{next_data_stream, save_doc};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::Semaphore;

const BOARD: &str = "https://luandouwang.com/champions";
const MAX_HTML: usize = 5 * 1024 * 1024;
static REQUESTS: Semaphore = Semaphore::const_new(4);

#[derive(Copy, Clone)]
enum Feed {
    Board,
    Ratings(i32),
    WinRates(i32),
}

pub(super) fn valid_key(s: &str) -> bool {
    (1..=40).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

impl Feed {
    fn champion(self) -> i32 {
        match self {
            Self::Board => 0,
            Self::Ratings(id) | Self::WinRates(id) => id,
        }
    }
    fn provider(self) -> &'static str {
        if matches!(self, Self::Ratings(_)) {
            "opgg"
        } else {
            "luandou"
        }
    }
    fn url(self, key: &str) -> Result<String, String> {
        if matches!(self, Self::Board) {
            return Ok(BOARD.to_owned());
        }
        if !(1..3000).contains(&self.champion()) || !valid_key(key) {
            return Err("英雄编号或别名无效".into());
        }
        Ok(match self {
            Self::Ratings(_) => format!("https://op.gg/zh-cn/lol/modes/aram-mayhem/{key}/augments"),
            _ => format!("{BOARD}/{key}"),
        })
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn text(v: &Value, max: usize) -> &str {
    v.as_str()
        .filter(|s| s.len() <= max && !s.starts_with('$'))
        .unwrap_or_default()
}
fn rate(v: &Value) -> Option<f64> {
    v.as_f64()
        .filter(|n| (0.0..=100.0).contains(n))
        .map(|n| n / 100.0)
}
pub(super) fn valid_patch(p: &str) -> bool {
    p.split_once('.').is_some_and(|(a, b)| {
        [a, b]
            .iter()
            .all(|x| (1..=3).contains(&x.len()) && x.bytes().all(|n| n.is_ascii_digit()))
    })
}

fn map_row(item: &Value, feed: Feed) -> Option<Value> {
    let id = item["id"].as_i64().filter(|n| (1..1_000_000).contains(n))?;
    let name = text(&item["name"], 240);
    if matches!(feed, Feed::Ratings(_)) {
        let tier = item["tier"].as_u64().filter(|t| *t <= 5)?;
        let performance = item["performance"].as_f64()?;
        // Performance is an index, not a percentage. Keep rows without static
        // text as well. The local game catalog may have their translated names.
        return Some(json!({"id":id,"name":name,"desc":text(&item["desc"],4096),
            "tier":tier,"rarity":item["rarity"].as_u64(),"performance":performance,
            "popular":item["popular"].as_f64()}));
    }
    let games = item["n"]
        .as_u64()
        .filter(|n| *n > 0 && *n <= 1_000_000_000)?;
    let wr = rate(&item["wr"])?;
    if matches!(feed, Feed::Board) {
        let alias = text(&item["alias"], 40).to_ascii_lowercase();
        let tier = item["tier"].as_str()?;
        let rank = item["rank"].as_u64().filter(|n| (1..3000).contains(n))?;
        if id >= 3000 || !valid_key(&alias) || !matches!(tier, "S" | "A" | "B" | "C" | "D") {
            return None;
        }
        return Some(json!({"id":id,"name":name,"title":text(&item["title"],240),
            "key":alias,"tier":tier,"rank":rank,"winRate":wr,"games":games}));
    }
    let rarity = match item["rarity"].as_str() {
        Some("silver") => Some(1),
        Some("gold") => Some(4),
        Some("prismatic") => Some(8),
        _ => None,
    };
    Some(
        json!({"id":id,"name":name,"rarity":rarity,"winRate":wr,"pickRate":rate(&item["pr"]),"games":games}),
    )
}

#[derive(Default)]
struct Page {
    patch: String,
    date: String,
    matched_key: bool,
    matched_id: bool,
    rows: Vec<Value>,
}
impl Page {
    fn use_rows(&mut self, raw: &Value, feed: Feed) {
        let Some(data) = raw.as_array().filter(|a| a.len() <= 1500) else {
            return;
        };
        let mut seen = HashSet::new();
        let rows: Vec<_> = data
            .iter()
            .filter_map(|r| map_row(r, feed))
            .filter(|r| seen.insert(r["id"].as_i64()))
            .collect();
        if rows.len() > self.rows.len() {
            self.rows = rows
        }
    }

    // The rendered pages include unrelated translations, builds and subgroup
    // statistics. Only read explicit fields in the matching mode and scope.
    fn visit(&mut self, v: &Value, feed: Feed, key: &str) {
        if let Some(a) = v.as_array() {
            for x in a {
                self.visit(x, feed, key);
            }
            return;
        }
        let Some(fields) = v.as_object() else { return };
        match feed {
            Feed::Ratings(id) => {
                if v["sub"] == "aram_mayhem"
                    && v["detail"] == "augments"
                    && v["params"]["game_region"] == "global"
                {
                    self.patch = text(&v["params"]["game_patch_version"], 7).into();
                }
                if v["championName"] == key {
                    self.matched_key = true;
                }
                if v["champion_id"] == id && v["key"] == key {
                    self.matched_id = true;
                }
                if let Some(data) = fields.get("data") {
                    self.use_rows(data, feed);
                }
            }
            Feed::Board => {
                let meta = &v["initialMeta"];
                if meta["dataset"] == "all" && v["initialRows"].is_array() {
                    self.patch = text(&meta["patch"], 7).into();
                    self.date = text(&meta["dataDate"], 12).into();
                    self.use_rows(&v["initialRows"], feed);
                }
            }
            Feed::WinRates(id) => {
                if fields.len() == 1 && valid_patch(text(&v["patch"], 7)) && self.patch.is_empty() {
                    self.patch = text(&v["patch"], 7).into();
                }
                if v["champId"] == id && v["all"].is_array() {
                    self.use_rows(&v["all"], feed);
                    return;
                }
            }
        }
        for (k, x) in fields {
            if !matches!(k.as_str(), "messages" | "stages" | "initialRows" | "data") {
                self.visit(x, feed, key)
            }
        }
    }
}

fn parse(html: &str, feed: Feed, key: &str) -> Result<Value, String> {
    let url = feed.url(key)?;
    let mut page = Page::default();
    for line in next_data_stream(html).lines() {
        if let Some((_, payload)) = line.split_once(':') {
            if let Ok(v) = serde_json::from_str::<Value>(payload) {
                page.visit(&v, feed, key)
            }
        }
    }
    if page.rows.is_empty()
        || !valid_patch(&page.patch)
        || (matches!(feed, Feed::Ratings(_)) && !(page.matched_key && page.matched_id))
    {
        return Err("未取得该英雄同模式的有效统计".into());
    }
    Ok(
        json!({"mode":"aram-mayhem","championId":feed.champion(),"provider":feed.provider(),
        "patch":page.patch,"dataDate":page.date,"source":url,"stale":false,"fetchedAt":now(),"rows":page.rows}),
    )
}

fn usable(v: &Value, feed: Feed, key: &str) -> bool {
    let Ok(url) = feed.url(key) else { return false };
    v["mode"] == "aram-mayhem"
        && v["championId"] == feed.champion()
        && v["source"] == url
        && v["provider"] == feed.provider()
        && valid_patch(text(&v["patch"], 7))
        && v["rows"]
            .as_array()
            .is_some_and(|r| !r.is_empty() && r.len() <= 1500)
}
async fn fetch(feed: Feed, key: &str) -> Result<Value, String> {
    let url = feed.url(key)?;
    let body = public_page(&url).await?;
    parse(&body, feed, key)
}

// Bound all requests for public hero data together. A slow equipment page
// must not block the selected champion's other sources.
pub(super) async fn public_page(url: &str) -> Result<String, String> {
    let _permit = REQUESTS.acquire().await.map_err(|_| "榜单请求已关闭")?;
    let unavailable = |_: reqwest::Error| "当前无法读取公开榜单".to_owned();
    let mut response = reqwest::Client::builder()
        .user_agent(crate::opgg::api::USER_AGENT)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(14))
        .build()
        .map_err(unavailable)?
        .get(url)
        .send()
        .await
        .map_err(unavailable)?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|n| n > MAX_HTML as u64)
    {
        return Err("公开榜单响应异常".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(unavailable)? {
        if body.len() + chunk.len() > MAX_HTML {
            return Err("榜单数据过大".into());
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|_| "榜单编码异常".to_owned())
}

async fn load(feed: Feed, key: &str, force: Option<bool>) -> Result<Value, String> {
    feed.url(key)?;
    let path = crate::paths::data_file(&format!(
        "hexaram-data/mayhem-stats/{}-{}.json",
        feed.provider(),
        feed.champion()
    ));
    let cached = std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .filter(|v| usable(v, feed, key));
    if !force.unwrap_or(false) {
        if let Some(hit) = cached.as_ref().filter(|v| {
            v["fetchedAt"]
                .as_u64()
                .and_then(|ts| now().checked_sub(ts))
                .is_some_and(|age| age < 3600)
        }) {
            return Ok(hit.clone());
        }
    }
    match fetch(feed, key).await {
        Ok(data) => {
            if let Err(e) = save_doc(&path, &data) {
                log::warn!("英雄数据缓存保存失败: {e}");
            }
            Ok(data)
        }
        Err(error) => {
            let mut backup = cached.ok_or(error)?;
            backup["stale"] = json!(true);
            Ok(backup)
        }
    }
}

#[tauri::command]
pub async fn get_mayhem_rates(force: Option<bool>) -> Result<Value, String> {
    load(Feed::Board, "", force).await
}

#[tauri::command]
pub async fn get_mayhem_augments(
    champion_id: i32,
    key: String,
    provider: String,
    force: Option<bool>,
) -> Result<Value, String> {
    let feed = match provider.as_str() {
        "opgg" => Feed::Ratings(champion_id),
        "luandou" => Feed::WinRates(champion_id),
        _ => return Err("未知数据来源".into()),
    };
    load(feed, &key, force).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(v: Value) -> String {
        let row = format!("1:{}\n", v);
        format!("<script>self.__next_f.push({})</script>", json!([1, row]))
    }

    fn op_data() -> Value {
        json!([
            {"main":"modes","sub":"aram_mayhem","detail":"augments","params":{"game_region":"global","game_patch_version":"16.24"}},
            {"championName":"rell"},
            {"champions":[{"champion_id":526,"key":"rell","tier":2}]},
            {"data":[{"id":12,"tier":0,"performance":95.2,"popular":11.5,"name":"测试强化","rarity":4,"desc":"描述"},
                     {"id":14,"tier":5,"popular":0.1,"performance":101.54}]}
        ])
    }

    #[test]
    fn reads_per_champion_ratings_without_converting_performance_into_wins() {
        let data = parse(&page(op_data()), Feed::Ratings(526), "rell").unwrap();
        assert_eq!(data["rows"].as_array().unwrap().len(), 2);
        assert_eq!(data["rows"][0]["tier"], 0);
        assert!(data["rows"][0].get("winRate").is_none());
        assert_eq!(data["rows"][1]["id"], 14);
        assert_eq!(data["patch"], "16.24");
        assert_eq!(data["championId"], 526);
        assert_eq!(data["mode"], "aram-mayhem");
        assert!(data["source"].as_str().unwrap().ends_with("/rell/augments"));
    }

    #[test]
    fn never_accepts_a_different_hero_queue_or_page() {
        for (key, val) in [("sub", "aram"), ("detail", "items")] {
            let mut doc = op_data();
            doc[0][key] = json!(val);
            assert!(parse(&page(doc), Feed::Ratings(526), "rell").is_err());
        }
        let mut bad = op_data();
        bad[1]["championName"] = json!("hwei");
        assert!(parse(&page(bad), Feed::Ratings(526), "rell").is_err());
        assert!(parse(&page(op_data()), Feed::Ratings(910), "rell").is_err());
        assert!(parse("unavailable", Feed::Board, "").is_err());
        for key in [
            "",
            "https://test.invalid",
            "../../bad",
            "a?b",
            "a/b",
            "a#",
            "A",
        ] {
            assert!(Feed::WinRates(526).url(key).is_err());
        }
        assert!(Feed::Ratings(-1).url("a").is_err());
        assert!(Feed::WinRates(60001).url("a").is_err());
    }

    #[test]
    fn takes_overall_not_slot_rates_and_requires_a_positive_sample() {
        let row = json!({"id":12,"name":"测试","rarity":"gold","wr":58.25,"pr":2.6,"n":100});
        let doc = json!([{"patch":"16.24"},{"champId":526,"all":[row,row,{"id":14,"wr":95,"n":0},{"id":15,"wr":132,"n":48}],"stages":{"2":[{"id":12,"n":5,"wr":100}]}}]);
        let data = parse(&page(doc.clone()), Feed::WinRates(526), "rell").unwrap();
        assert_eq!(data["rows"].as_array().unwrap().len(), 1);
        assert_eq!(data["rows"][0]["winRate"], 0.5825);
        assert_eq!(data["rows"][0]["games"], 100);
        assert!(parse(&page(doc), Feed::WinRates(910), "hwei").is_err());
    }

    #[test]
    fn reads_the_actual_board_win_rate_separately_from_the_estimate() {
        let mut doc = json!({"initialMeta":{"patch":"16.24","dataset":"all","dataDate":"2026-12-25"},
        "initialRows":[{"id":526,"name":"镕铁少女","title":"芮尔","alias":"Rell","tier":"S","rank":10,"wr":54.25,"n":1337,"potential":{"wr":98}}]});
        let data = parse(&page(doc.clone()), Feed::Board, "").unwrap();
        assert_eq!(data["rows"][0]["tier"], "S");
        assert_eq!(data["rows"][0]["winRate"], 0.5425);
        assert_eq!(data["rows"][0]["games"], 1337);
        assert_eq!(data["rows"][0]["key"], "rell");
        assert!(usable(&data, Feed::Board, ""));
        assert!(!usable(&data, Feed::WinRates(526), "rell"));
        doc["initialMeta"]["dataset"] = json!("high");
        assert!(parse(&page(doc), Feed::Board, "").is_err());
    }

    #[test]
    #[ignore = "public-page fixtures in HEXARAM_STATS_FIXTURES, not distributed"]
    fn verify_public_examples() {
        let root = std::path::PathBuf::from(std::env::var_os("HEXARAM_STATS_FIXTURES").unwrap());
        let read = |base: &str| std::fs::read_to_string(root.join(format!("{base}.html"))).unwrap();
        let board = parse(&read("ld"), Feed::Board, "").unwrap();
        println!(
            "public board {} patch {}",
            board["rows"].as_array().unwrap().len(),
            board["patch"]
        );
        for (id, key) in [(526, "rell"), (910, "hwei")] {
            let op = parse(&read(&format!("op{key}")), Feed::Ratings(id), key).unwrap();
            let wr = parse(&read(&format!("ld{key}")), Feed::WinRates(id), key).unwrap();
            assert_eq!(op["patch"], wr["patch"]);
            assert_eq!(wr["patch"], board["patch"]);
            let a = op["rows"].as_array().unwrap();
            let b = wr["rows"].as_array().unwrap();
            assert!(a.len() > 100 && b.len() > 50);
            let common = b
                .iter()
                .filter(|row| a.iter().any(|r| r["id"] == row["id"]))
                .count();
            println!(
                "{key}: {} ratings / {} named / {} rates / {} matched",
                a.len(),
                a.iter()
                    .filter(|r| r["name"].as_str().is_some_and(|n| !n.is_empty()))
                    .count(),
                b.len(),
                common
            );
            assert!(common > 50);
        }
    }

    #[tokio::test]
    #[ignore = "reads the public Mayhem champion pages, no player data"]
    async fn verify_live_public_stats() {
        let board = fetch(Feed::Board, "").await.unwrap();
        assert!(usable(&board, Feed::Board, ""));
        for (id, key) in [(526, "rell"), (910, "hwei")] {
            let (op, ld) = tokio::join!(
                fetch(Feed::Ratings(id), key),
                fetch(Feed::WinRates(id), key)
            );
            let op = op.unwrap();
            let ld = ld.unwrap();
            assert!(usable(&op, Feed::Ratings(id), key) && usable(&ld, Feed::WinRates(id), key));
            let a = op["rows"].as_array().unwrap();
            let b = ld["rows"].as_array().unwrap();
            println!(
                "{key}: {} ratings for {}, {} win rates for {}",
                a.len(),
                op["patch"],
                b.len(),
                ld["patch"]
            );
            assert!(a.len() > 100 && b.len() > 50);
        }
    }
}
