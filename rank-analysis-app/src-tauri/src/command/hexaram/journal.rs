//! Keep a compact union of previously verified match IDs. Independent of the
//! rolling server list and game logs. This file cannot supply wins or player data.
use super::save_doc;
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

pub(super) struct Journal {
    pub ids: BTreeSet<i64>,
    region: String,
    owner: String,
    path: PathBuf,
}
pub(super) fn confirmed(game: &Value, region: &str, owner: &str) -> Option<i64> {
    let id = game["gameId"].as_i64()?;
    (id > 0
        && game["platformId"] == region
        && matches!(game["queueId"].as_i64(), Some(2400 | 2410 | 2450))
        && game["participants"]
            .as_array()?
            .iter()
            .any(|p| p["puuid"] == owner && p["win"].is_boolean()))
    .then_some(id)
}

impl Journal {
    pub fn load(archive: &Path, region: &str, owner: &str) -> Result<Self, String> {
        let path = archive
            .parent()
            .ok_or("无效归档路径")?
            .join("recovery")
            .join(archive.file_name().ok_or("无效归档名称")?);
        let mut ids = BTreeSet::new();
        match std::fs::metadata(&path) {
            Ok(meta) => {
                if !meta.is_file() || meta.len() > 4 * 1024 * 1024 {
                    return Err("编号清单异常，已保留原文件".into());
                }
                let bytes = std::fs::read(&path).map_err(|_| "无法读取编号清单")?;
                let data: Value =
                    serde_json::from_slice(&bytes).map_err(|_| "编号清单损坏，已保留原文件")?;
                if data["schema"] != 1 || data["region"] != region || data["puuid"] != owner {
                    return Err("编号清单版本或账号不匹配，已保留原文件".into());
                }
                let list = data["ids"].as_array().ok_or("编号清单格式不正确")?;
                for n in list {
                    ids.insert(
                        n.as_i64()
                            .filter(|&i| i > 0)
                            .ok_or("清单中有无效的对局编号")?,
                    );
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("无法检查历史对局编号清单".into()),
        }
        Ok(Self {
            path,
            region: region.into(),
            owner: owner.into(),
            ids,
        })
    }

    pub fn remember(&mut self, verified: impl IntoIterator<Item = i64>) -> Result<bool, String> {
        let size = self.ids.len();
        self.ids.extend(verified.into_iter().filter(|i| *i > 0));
        if self.ids.len() == size {
            return Ok(false);
        }
        save_doc(
            &self.path,
            &json!({"schema":1,"puuid":self.owner,"region":self.region,"ids":self.ids}),
        )
        .map_err(|_| "无法保存编号清单，已保留主归档")?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn an_older_archive_cannot_remove_known_ids_or_mix_accounts() {
        let root = std::env::temp_dir().join(format!("hexaram-recovery-{}", uuid::Uuid::new_v4()));
        let file = root.join("synthetic.json");
        let mut book = Journal::load(&file, "TEST", "abc").unwrap();
        assert!(book.remember([9, 12, 9]).unwrap());
        assert!(!book.remember([9]).unwrap());
        let mut prior = Journal::load(&file, "TEST", "abc").unwrap();
        assert!(prior.remember([15]).unwrap());
        let book = Journal::load(&file, "TEST", "abc").unwrap();
        assert_eq!(book.ids, BTreeSet::from([9, 12, 15]));
        assert!(Journal::load(&file, "ALT", "abc").is_err());
        assert!(Journal::load(&file, "TEST", "xyz").is_err());
        assert!(!file.exists());
        let actual = book.path.clone();
        let data: Value = serde_json::from_slice(&std::fs::read(&actual).unwrap()).unwrap();
        assert!(data.get("games").is_none() && data.get("participants").is_none());
        std::fs::write(&actual, b"invalid").unwrap();
        assert!(Journal::load(&file, "TEST", "abc").is_err());
        assert_eq!(std::fs::read(&actual).unwrap(), b"invalid");
        std::fs::remove_file(&actual).unwrap();
        std::fs::remove_dir(actual.parent().unwrap()).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
    #[test]
    fn records_only_this_players_verified_hex_games() {
        let row = json!({"gameId":42,"platformId":"TEST","queueId":2400,"participants":[{"puuid":"abc","win":true}]});
        assert_eq!(confirmed(&row, "TEST", "abc"), Some(42));
        assert_eq!(confirmed(&row, "TEST", "other"), None);
        assert_eq!(confirmed(&row, "ALT", "abc"), None);
        let mut partial = row.clone();
        partial["participants"][0]["win"] = Value::Null;
        assert_eq!(confirmed(&partial, "TEST", "abc"), None);
        let mut foreign = row;
        foreign["queueId"] = json!(450);
        assert_eq!(confirmed(&foreign, "TEST", "abc"), None);
    }
}
