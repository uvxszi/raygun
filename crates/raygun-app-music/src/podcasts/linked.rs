//! Resolving a browser's request is deliberately independent of the native playback queue.
//! Its progress comes back with both IDs, never a best guess from a title or a stream URL.
use super::*;
use raygun_model::{SpokenEntry, SpokenRequest};

pub(super) fn spoken(episode: &EpisodeRow) -> SpokenItem {
    let book = episode.podcast_kind == AUDIOBOOK;
    let (show, author) = if book {
        let name = titles::book(&episode.podcast_title, episode.podcast_author.as_deref());
        (name.title, name.author)
    } else {
        (
            episode.podcast_title.clone(),
            episode.podcast_author.clone(),
        )
    };
    SpokenItem {
        kind: if book {
            SpokenKind::Audiobook
        } else {
            SpokenKind::Podcast
        },
        podcast_id: episode.podcast_id.clone(),
        episode_id: episode.id.clone(),
        show,
        author,
    }
}

async fn chapters_from(
    db: &raygun_db::Db,
    id: &str,
    chapter_id: Option<&str>,
) -> Result<Vec<EpisodeRow>, String> {
    let mut chapters = store::episodes(db, id).await.map_err(to_message)?;
    let start = chapter_start(&chapters, chapter_id)?;
    Ok(chapters.split_off(start))
}

impl PodcastService {
    pub async fn resolve(&self, request: SpokenRequest) -> Result<Vec<SpokenEntry>, String> {
        let db = self.db();
        let rows = match request {
            SpokenRequest::Episode { episode_id } => vec![self.episode(&episode_id).await?],
            SpokenRequest::Bookmark { episode_id } => {
                let episode = self.episode(&episode_id).await?;
                if episode.podcast_kind == AUDIOBOOK {
                    chapters_from(&db, &episode.podcast_id, Some(&episode_id)).await?
                } else {
                    vec![episode]
                }
            }
            SpokenRequest::Audiobook { id, chapter_id } => {
                chapters_from(&db, &id, chapter_id.as_deref()).await?
            }
            SpokenRequest::Picks { picks } => {
                let gathered = bulk::gather(&db, &picks).await.map_err(to_message)?;
                let mut rows = vec![];
                for id in bulk::to_queue(&gathered) {
                    rows.push(self.episode(&id).await?);
                }
                rows
            }
        };
        let mut options = HashMap::<String, SpokenOptions>::new();
        let mut entries = Vec::with_capacity(rows.len());
        for row in rows {
            let prefs = match options.get(&row.podcast_id) {
                Some(value) => value.clone(),
                None => {
                    let prefs = self.options(&row.podcast_id).await?;
                    options.insert(row.podcast_id.clone(), prefs.clone());
                    prefs
                }
            };
            let book = (row.podcast_kind == AUDIOBOOK)
                .then(|| titles::book(&row.podcast_title, row.podcast_author.as_deref()));
            entries.push(SpokenEntry {
                // Only a portable enclosure. A local download's filesystem path stays on this device.
                item: self.item_for(&row, None, book.as_ref()),
                spoken: spoken(&row),
                resume_ms: preferences::start_ms(&row, &prefs, now_ms()),
                speed: row.podcast_speed,
                options: prefs,
            });
        }
        Ok(entries)
    }

    pub async fn save_position(
        &self,
        podcast_id: &str,
        episode_id: &str,
        position_ms: f64,
        finished: bool,
    ) -> Result<(), String> {
        if crate::privacy::incognito(&self.app) {
            return Ok(());
        }
        let db = self.db();
        let episode = self.episode(episode_id).await?;
        if episode.podcast_id != podcast_id || !position_ms.is_finite() || position_ms < 0.0 {
            return Err("The position does not match this episode".into());
        }
        if finished {
            store::set_played(&db, episode_id, Some(now_ms()))
                .await
                .map_err(to_message)?;
        } else {
            store::set_position(&db, episode_id, position_ms as i64, now_ms())
                .await
                .map_err(to_message)?;
        }
        self.changed(podcast_id);
        Ok(())
    }
}
