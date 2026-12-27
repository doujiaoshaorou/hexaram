//! Public OP.GG Mayhem item payloads. Never substitute another queue's stats.
use super::mayhem_stats::{public_page, valid_key, valid_patch};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    time::{SystemTime, UNIX_EPOCH},
};

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn percent(v: &Value) -> Option<f64> {
    v.as_f64()
        .filter(|v| v.is_finite() && (0.0..=100.0).contains(v))
        .map(|v| v / 100.0)
}
fn row(v: &Value) -> Option<Value> {
    let ids: Vec<_> = v["ids"]
        .as_array()?
        .iter()
        .filter_map(Value::as_i64)
        .filter(|id| *id > 0 && *id < 1_000_000)
        .collect();
    if ids.is_empty() || ids.len() > 6 {
        return None;
    }
    fn names(v: &Value, out: &mut BTreeMap<i64, String>) {
        match v {
            Value::Array(a) => {
                for x in a {
                    names(x, out);
                }
            }
            Value::Object(m) => {
                if let (Some(id), Some(name)) = (v["id"].as_i64(), v["name"].as_str()) {
                    out.insert(id, name.into());
                }
                for x in m.values() {
                    names(x, out);
                }
            }
            _ => {}
        }
    }
    let mut item_names = BTreeMap::new();
    names(v, &mut item_names);
    let play = v["play"]
        .as_u64()
        .or_else(|| v["play"].as_str()?.replace(',', "").parse().ok())
        .filter(|n| *n > 0);
    Some(
        json!({"items":ids.iter().map(|id|json!({"id":id,"name":item_names.get(id)})).collect::<Vec<_>>(),
        "play":play,"pickRate":percent(&v["pick_rate"]),"winRate":play.and_then(|_| percent(&v["win_rate"]))}),
    )
}

pub(crate) fn parse_items(html: &str, champion_id: i32, source: &str) -> Result<Value, String> {
    let stream = super::hexaram::next_data_stream(html);
    #[derive(Default)]
    struct ItemPage {
        groups: BTreeMap<String, Value>,
        champion: String,
        patch: String,
    }
    let mut page = ItemPage::default();
    fn title(v: &Value) -> Option<&str> {
        match v {
            Value::String(s) if ["核心装备", "鞋子", "出门装", "装备"].contains(&s.as_str()) => {
                Some(s)
            }
            Value::Array(a) => a.iter().find_map(title),
            Value::Object(m) => m.get("children").and_then(title),
            _ => None,
        }
    }
    fn walk(v: &Value, section: Option<&str>, page: &mut ItemPage) {
        match v {
            Value::Array(a) => {
                let section = if a.get(1).and_then(Value::as_str) == Some("section") {
                    a.get(3).and_then(title).or(section)
                } else {
                    section
                };
                for x in a {
                    walk(x, section, page);
                }
            }
            Value::Object(m) => {
                if let Some(name) = v["championName"].as_str().filter(|s| valid_key(s)) {
                    page.champion = name.to_owned();
                }
                if v["sub"] == "aram_mayhem"
                    && v["detail"] == "items"
                    && v["params"]["game_region"] == "global"
                {
                    page.patch = v["params"]["game_patch_version"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned();
                }
                if v["mode"] == "aram_mayhem" {
                    if let (Some(label), Some(data)) = (section, v["data"].as_array()) {
                        let key = match label {
                            "核心装备" => "core",
                            "鞋子" => "boots",
                            "出门装" => "starter",
                            _ => "items",
                        };
                        let rows: Vec<_> = data.iter().filter_map(row).collect();
                        if !rows.is_empty() {
                            page.groups
                                .insert(key.into(), json!({"key":key,"title":label,"rows":rows}));
                        }
                    }
                }
                for (key, x) in m {
                    if key != "messages" {
                        walk(x, section, page);
                    }
                }
            }
            _ => {}
        }
    }
    for line in stream.lines() {
        if let Some((_, data)) = line.split_once(':') {
            if let Ok(v) = serde_json::from_str::<Value>(data) {
                walk(&v, None, &mut page);
            }
        }
    }
    let ItemPage {
        mut groups,
        champion,
        patch,
    } = page;
    if !groups.contains_key("core")
        || !valid_patch(&patch)
        || !valid_key(&champion)
        || source != format!("https://op.gg/zh-cn/lol/modes/aram-mayhem/{champion}/items")
    {
        return Err("没有取得该英雄的海克斯出装，请稍后重试".into());
    }
    let ordered: Vec<_> = ["core", "boots", "starter", "items"]
        .iter()
        .filter_map(|key| groups.remove(*key))
        .collect();
    Ok(
        json!({"championId":champion_id,"mode":"aram-mayhem","region":"global","patch":patch,"fetchedAt":now(),"stale":false,"source":source,"groups":ordered}),
    )
}

#[tauri::command]
pub async fn get_mayhem_items(champion_id: i32, force: Option<bool>) -> Result<Value, String> {
    if !(1..=10000).contains(&champion_id) {
        return Err("无效英雄".into());
    }
    // Frontend requests are deduplicated per champion. The disk fallback
    // needs no global mutex across multiple independent network requests.
    let path = crate::paths::data_file(&format!("hexaram-data/mayhem-items/{champion_id}.json"));
    let cached = std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .filter(|v| {
            v["championId"] == champion_id
                && v["mode"] == "aram-mayhem"
                && v["region"] == "global"
                && v["groups"].is_array()
        });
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
    let result = async {
        let data = super::hexaram::get_mayhem_data(None).await?;
        let key = data["champions"]
            .as_array()
            .and_then(|a| a.iter().find(|v| v["champion_id"] == champion_id))
            .and_then(|v| v["key"].as_str())
            .ok_or("未找到英雄装备页面")?;
        if !valid_key(key) {
            return Err("无效英雄页面".into());
        }
        let source = format!("https://op.gg/zh-cn/lol/modes/aram-mayhem/{key}/items");
        let body = public_page(&source).await?;
        parse_items(&body, champion_id, &source)
    }
    .await;
    match result {
        Ok(v) => {
            if let Err(e) = super::hexaram::save_doc(&path, &v) {
                log::warn!("装备推荐缓存保存失败: {e}");
            }
            Ok(v)
        }
        Err(e) => {
            let mut backup = cached.ok_or(e)?;
            backup["stale"] = json!(true);
            Ok(backup)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn html(v: &Value) -> String {
        format!(
            "<script>self.__next_f.push({})</script>",
            json!([1, format!("1:{v}\n")])
        )
    }
    #[test]
    fn parses_real_mayhem_sections_and_percent_units() {
        let fixture: Value =
            serde_json::from_str(include_str!("mayhem_items_sample.json")).unwrap();
        let fixture = json!([{"championName":"jinx"},{"sub":"aram_mayhem","detail":"items","params":{"game_region":"global","game_patch_version":"16.24"}},fixture]);
        let result = parse_items(
            &html(&fixture),
            222,
            "https://op.gg/zh-cn/lol/modes/aram-mayhem/jinx/items",
        )
        .unwrap();
        let core = &result["groups"][0]["rows"][0];
        assert_eq!(result["groups"].as_array().unwrap().len(), 4);
        assert_eq!(core["items"][0]["id"], 3032);
        assert_eq!(core["play"], 1047);
        assert!((core["winRate"].as_f64().unwrap() - 0.6007640878701051).abs() < 0.000001);
        assert!((core["pickRate"].as_f64().unwrap() - 0.2127).abs() < 0.000001);
        assert!(parse_items(
            &html(
                &serde_json::from_str::<Value>(
                    &fixture.to_string().replace("aram_mayhem", "ranked")
                )
                .unwrap()
            ),
            222,
            "https://op.gg/zh-cn/lol/modes/aram-mayhem/jinx/items"
        )
        .is_err());
        assert!(parse_items("<html>blocked</html>", 222, "").is_err());
    }
    #[test]
    fn missing_or_invalid_rates_stay_unknown() {
        let r = row(&json!({"ids":[3031],"play":0,"win_rate":99})).unwrap();
        assert!(r["winRate"].is_null());
        assert!(r["pickRate"].is_null());
        assert!(percent(&json!(101)).is_none());
        assert_eq!(percent(&json!(0)), Some(0.0));
    }
    #[test]
    fn refuses_another_hero_or_page_before_caching_items() {
        let data: Value = serde_json::from_str(include_str!("mayhem_items_sample.json")).unwrap();
        let source = "https://op.gg/zh-cn/lol/modes/aram-mayhem/jinx/items";
        let document = |name: &str, sub: &str, detail: &str| {
            html(&json!([
                {"championName":name},{"main":"modes","sub":sub,"detail":detail,"params":{"game_region":"global","game_patch_version":"16.24"}},data
            ]))
        };
        assert!(parse_items(&document("jinx", "aram_mayhem", "items"), 222, source).is_ok());
        assert!(parse_items(&document("rell", "aram_mayhem", "items"), 222, source).is_err());
        assert!(parse_items(&document("jinx", "aram", "items"), 222, source).is_err());
        assert!(parse_items(&document("jinx", "aram_mayhem", "augments"), 222, source).is_err());
    }

    #[test]
    #[ignore = "public-page fixtures in HEXARAM_STATS_FIXTURES, not distributed"]
    fn verify_public_item_pages() {
        let root = std::path::PathBuf::from(std::env::var_os("HEXARAM_STATS_FIXTURES").unwrap());
        for (id, key) in [(526, "rell"), (910, "hwei")] {
            let html = std::fs::read_to_string(root.join(format!("items{key}.html"))).unwrap();
            let v = parse_items(
                &html,
                id,
                &format!("https://op.gg/zh-cn/lol/modes/aram-mayhem/{key}/items"),
            )
            .unwrap();
            let rows = v["groups"]
                .as_array()
                .unwrap()
                .iter()
                .find(|x| x["key"] == "items")
                .unwrap()["rows"]
                .as_array()
                .unwrap();
            assert!(rows.len() >= 6);
            assert!(rows
                .iter()
                .take(6)
                .all(|row| row["items"].as_array().unwrap().len() == 1
                    && row["play"].as_u64().is_some_and(|n| n > 0)
                    && row["winRate"]
                        .as_f64()
                        .is_some_and(|v| (0.0..=1.0).contains(&v))));
            println!(
                "{key} {}: {} items, first {}",
                v["patch"],
                rows.len(),
                rows[0]["items"][0]["name"]
            );
        }
    }
}
