//! The built-in browser's bookmarks (M46.59), per site, in the order they were added. One live
//! row per site and address: adding an address again renames it.

use sqlx::Row;
use uuid::Uuid;

use crate::{Db, DbError, hlc, persist_hlc};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bookmark {
    pub url: String,
    pub title: String,
    pub added_at: i64,
}

pub async fn list(db: &Db, site_id: &str) -> Result<Vec<Bookmark>, DbError> {
    let rows = sqlx::query(
        "SELECT url, title, added_at FROM website_bookmark
         WHERE site_id = ?1 AND deleted = 0 ORDER BY position, added_at",
    )
    .bind(site_id)
    .fetch_all(db.pool())
    .await?;
    Ok(rows
        .iter()
        .map(|row| Bookmark {
            url: row.get("url"),
            title: row.get("title"),
            added_at: row.get("added_at"),
        })
        .collect())
}

/// Adds `url` to a site's bookmarks under `title`, at the end; one already there takes the title.
pub async fn add(db: &Db, site_id: &str, url: &str, title: &str) -> Result<(), DbError> {
    let stamp = db.tick();
    let mut transaction = db.pool().begin().await?;
    let renamed = sqlx::query(
        "UPDATE website_bookmark SET title = ?3, updated_at_hlc = ?4, origin_device = ?5
         WHERE site_id = ?1 AND url = ?2 AND deleted = 0",
    )
    .bind(site_id)
    .bind(url)
    .bind(title)
    .bind(stamp as i64)
    .bind(db.device_id().to_string())
    .execute(&mut *transaction)
    .await?
    .rows_affected();
    if renamed == 0 {
        let next: i64 = sqlx::query(
            "SELECT COALESCE(MAX(position), -1) + 1 AS next FROM website_bookmark
             WHERE site_id = ?1 AND deleted = 0",
        )
        .bind(site_id)
        .fetch_one(&mut *transaction)
        .await?
        .get("next");
        sqlx::query(
            "INSERT INTO website_bookmark (id, site_id, url, title, position, added_at,
                                           updated_at_hlc, origin_device, deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0)",
        )
        .bind(Uuid::now_v7().to_string())
        .bind(site_id)
        .bind(url)
        .bind(title)
        .bind(next)
        .bind(hlc::now_ms() as i64)
        .bind(stamp as i64)
        .bind(db.device_id().to_string())
        .execute(&mut *transaction)
        .await?;
    }
    persist_hlc(&mut *transaction, stamp).await?;
    transaction.commit().await?;
    Ok(())
}

/// Renames a bookmark; nothing happens when the site has none at `url`.
pub async fn rename(db: &Db, site_id: &str, url: &str, title: &str) -> Result<(), DbError> {
    let stamp = db.tick();
    let mut transaction = db.pool().begin().await?;
    sqlx::query(
        "UPDATE website_bookmark SET title = ?3, updated_at_hlc = ?4, origin_device = ?5
         WHERE site_id = ?1 AND url = ?2 AND deleted = 0",
    )
    .bind(site_id)
    .bind(url)
    .bind(title)
    .bind(stamp as i64)
    .bind(db.device_id().to_string())
    .execute(&mut *transaction)
    .await?;
    persist_hlc(&mut *transaction, stamp).await?;
    transaction.commit().await?;
    Ok(())
}

pub async fn remove(db: &Db, site_id: &str, url: &str) -> Result<(), DbError> {
    let stamp = db.tick();
    let mut transaction = db.pool().begin().await?;
    sqlx::query(
        "UPDATE website_bookmark SET deleted = 1, updated_at_hlc = ?3, origin_device = ?4
         WHERE site_id = ?1 AND url = ?2 AND deleted = 0",
    )
    .bind(site_id)
    .bind(url)
    .bind(stamp as i64)
    .bind(db.device_id().to_string())
    .execute(&mut *transaction)
    .await?;
    persist_hlc(&mut *transaction, stamp).await?;
    transaction.commit().await?;
    Ok(())
}

/// A site removed: its bookmarks go with it.
pub async fn remove_site(db: &Db, site_id: &str) -> Result<(), DbError> {
    let stamp = db.tick();
    let mut transaction = db.pool().begin().await?;
    clear_site_in(&mut transaction, site_id, stamp, db).await?;
    persist_hlc(&mut *transaction, stamp).await?;
    transaction.commit().await?;
    Ok(())
}

pub(super) async fn clear_site_in(
    transaction: &mut sqlx::SqliteConnection,
    site_id: &str,
    stamp: u64,
    db: &Db,
) -> Result<(), DbError> {
    sqlx::query(
        "UPDATE website_bookmark SET deleted = 1, url = '', title = '', added_at = 0, position = 0,
             updated_at_hlc = ?2, origin_device = ?3
         WHERE site_id = ?1 AND (deleted = 0 OR url != '' OR title != '')",
    )
    .bind(site_id)
    .bind(stamp as i64)
    .bind(db.device_id().to_string())
    .execute(transaction)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::*;

    fn titles(list: &[Bookmark]) -> Vec<(&str, &str)> {
        list.iter()
            .map(|bookmark| (bookmark.url.as_str(), bookmark.title.as_str()))
            .collect()
    }

    #[tokio::test]
    async fn bookmarks_are_kept_per_site_once_per_address() {
        let temp = TempDir::new().unwrap();
        let db = Db::open(&temp.path().join("raygun.db")).await.unwrap();
        add(&db, "a", "https://a.org/1", "One").await.unwrap();
        add(&db, "a", "https://a.org/2", "Two").await.unwrap();
        add(&db, "b", "https://b.org/", "Other site").await.unwrap();
        // The same address again takes the new name and keeps its place.
        add(&db, "a", "https://a.org/1", "First").await.unwrap();
        assert_eq!(
            titles(&list(&db, "a").await.unwrap()),
            [("https://a.org/1", "First"), ("https://a.org/2", "Two")]
        );

        rename(&db, "a", "https://a.org/2", "Second").await.unwrap();
        remove(&db, "a", "https://a.org/1").await.unwrap();
        assert_eq!(
            titles(&list(&db, "a").await.unwrap()),
            [("https://a.org/2", "Second")]
        );

        // Removed, then added again: a new row at the end.
        add(&db, "a", "https://a.org/1", "Back").await.unwrap();
        assert_eq!(
            titles(&list(&db, "a").await.unwrap()),
            [("https://a.org/2", "Second"), ("https://a.org/1", "Back")]
        );

        remove_site(&db, "a").await.unwrap();
        assert!(list(&db, "a").await.unwrap().is_empty());
        assert_eq!(list(&db, "b").await.unwrap().len(), 1);
    }
}
