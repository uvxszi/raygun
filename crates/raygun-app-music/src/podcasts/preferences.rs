//! Device-local spoken audio defaults and opt-in download retention.
use super::*;

const DEFAULT_SPEED: &str = "podcasts.defaultSpeed";
pub(super) const LONG_PAUSE: i64 = 5 * 60 * 1000;
fn options_key(id: &str) -> String {
    format!("podcasts.options.{id}")
}

pub(super) fn auto_key(id: &str) -> String {
    format!("podcasts.automatic.{id}")
}
pub(super) fn missing_key(id: &str) -> String {
    format!("podcasts.missing.{id}")
}

fn normalize(mut value: SpokenOptions) -> SpokenOptions {
    value.rewind_seconds = value.rewind_seconds.min(120);
    value.intro_seconds = value.intro_seconds.min(600);
    value.outro_seconds = value.outro_seconds.min(600);
    value.keep_downloads = value.keep_downloads.clamp(1, 30);
    value.default_speed = value
        .default_speed
        .filter(|r| r.is_finite())
        .map(|r| r.clamp(0.5, 2.0));
    value
}

pub(super) async fn prefs(db: &raygun_db::Db, id: &str) -> Result<SpokenOptions, String> {
    let mut opts: SpokenOptions = raygun_db::local_value(db, &options_key(id))
        .await
        .map_err(to_message)?
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    opts.default_speed = raygun_db::local_value(db, DEFAULT_SPEED)
        .await
        .map_err(to_message)?
        .and_then(|s| s.parse().ok());
    Ok(normalize(opts))
}

pub(super) fn start_ms(episode: &EpisodeRow, opts: &SpokenOptions, now: i64) -> f64 {
    let position = resume_ms(episode);
    let rewind = if episode
        .listened_at
        .is_some_and(|at| now.saturating_sub(at) >= LONG_PAUSE)
    {
        f64::from(opts.rewind_seconds) * 1000.0
    } else {
        0.0
    };
    (position - rewind).max(intro_ms(opts, episode.fields.duration_ms.map(|d| d as f64)))
}

// Don't skip a short trailer or a short chapter in its entirety.
pub(super) fn intro_ms(opts: &SpokenOptions, duration: Option<f64>) -> f64 {
    let intro = f64::from(opts.intro_seconds) * 1000.0;
    let both = intro + f64::from(opts.outro_seconds) * 1000.0;
    if duration.is_some_and(|d| d <= both + 1000.0) {
        0.0
    } else {
        intro
    }
}

pub(super) fn at_outro(opts: &SpokenOptions, position: f64, duration: f64) -> bool {
    let end = duration - f64::from(opts.outro_seconds) * 1000.0;
    opts.outro_seconds > 0
        && end > f64::from(opts.intro_seconds) * 1000.0 + 1000.0
        && position >= end
}

/// Feed order is newest-first. A failed transfer, an in-progress download or a manual copy
/// must never consume a place in the retention limit.
pub(super) async fn automatic_excess<'a>(
    root: &Path,
    episodes: &'a [EpisodeRow],
    downloads: &HashMap<String, store::EpisodeDownload>,
    automatic: &HashMap<String, String>,
    keep: u32,
) -> Vec<&'a EpisodeRow> {
    let mut remaining = keep.max(1);
    let mut excess = Vec::new();
    for episode in episodes {
        if automatic.get(&auto_key(&episode.id)).map(String::as_str) != Some("1") {
            continue;
        }
        let Some(download) = downloads.get(&episode.id).filter(|d| d.state == "done") else {
            continue;
        };
        let Some(relative) = download.path.as_deref().map(Path::new) else {
            continue;
        };
        // A stale database entry or an unavailable folder can't take the place of a
        // working copy. Only manage regular files in this show's own directory.
        let mut parts = relative.components();
        use std::path::Component::Normal;
        if !matches!((parts.next(), parts.next(), parts.next(), parts.next()),
            (Some(Normal(folder)), Some(Normal(show)), Some(Normal(_)), None)
            if folder == FOLDER && show == episode.podcast_id.as_str()
        ) {
            continue;
        }
        let Ok(metadata) = tokio::fs::symlink_metadata(root.join(relative)).await else {
            continue;
        };
        if !metadata.is_file() || metadata.len() < download.received_bytes.max(1) as u64 {
            continue;
        }
        if remaining > 0 {
            remaining -= 1;
        } else {
            excess.push(episode);
        }
    }
    excess
}

impl PodcastService {
    pub async fn options(&self, id: &str) -> Result<SpokenOptions, String> {
        prefs(&self.db(), id).await
    }

    pub async fn set_options(&self, id: &str, value: SpokenOptions) -> Result<(), String> {
        let row = self.row(id).await?;
        let db = self.db();
        let mut opts = normalize(value);
        opts.auto_download &= row.subscribed_at.is_some() && row.fields.kind != AUDIOBOOK;
        let default_speed = opts.default_speed.take();
        raygun_db::set_local_value(
            &db,
            &options_key(id),
            &serde_json::to_string(&opts).map_err(to_message)?,
        )
        .await
        .map_err(to_message)?;
        if let Some(speed) = default_speed {
            raygun_db::set_local_value(&db, DEFAULT_SPEED, &speed.to_string())
                .await
                .map_err(to_message)?;
        } else {
            raygun_db::remove_local_value(&db, DEFAULT_SPEED)
                .await
                .map_err(to_message)?;
        }
        opts.default_speed = default_speed;
        let change = {
            let mut follow = self.follow.lock().unwrap_or_else(|p| p.into_inner());
            if follow.podcast_id.as_deref() == Some(id) {
                follow.options = opts.clone();
            }
            if follow.podcast_id.is_some() && follow.show_speed.is_none() {
                follow.use_speed(None, default_speed)
            } else {
                None
            }
        };
        if let Some(rate) = change {
            self.set_rate(rate);
        }
        self.changed(id);
        if opts.auto_download {
            self.trim_automatic(id).await?;
        }
        Ok(())
    }

    /// Only genuinely new, unplayed episodes of an already followed feed are eligible.
    /// A failed transfer never evicts a working offline copy.
    pub(super) async fn after_refresh(
        &self,
        id: &str,
        incoming: &[EpisodeFields],
        added: Vec<String>,
    ) -> Result<(), String> {
        let db = self.db();
        let episodes = store::episodes(&db, id).await.map_err(to_message)?;
        let listed: HashSet<_> = incoming.iter().map(|f| &f.guid).collect();
        let missing: Vec<_> = episodes
            .iter()
            .filter(|row| !listed.contains(&row.fields.guid))
            .map(|row| &row.id)
            .collect();
        let key = missing_key(id);
        if missing.is_empty() {
            raygun_db::remove_local_value(&db, &key)
                .await
                .map_err(to_message)?;
        } else {
            raygun_db::set_local_value(
                &db,
                &key,
                &serde_json::to_string(&missing).map_err(to_message)?,
            )
            .await
            .map_err(to_message)?;
        }
        if added.is_empty() || crate::privacy::incognito(&self.app) {
            return Ok(());
        }
        let opts = self.options(id).await?;
        if !opts.auto_download || self.row(id).await?.subscribed_at.is_none() {
            return Ok(());
        }
        let added: HashSet<_> = added.into_iter().collect();
        for episode in episodes
            .iter()
            .filter(|e| added.contains(&e.id) && e.played_at.is_none())
            .take(opts.keep_downloads as usize)
        {
            if store::download(&db, &episode.id)
                .await
                .map_err(to_message)?
                .is_none()
            {
                self.queue_download(&episode.id, true).await?;
            }
        }
        Ok(())
    }

    /// Only copies saved by this feature count. Explicitly kept, received and currently playing
    /// episodes are never removed. Re-read the marker before deleting a candidate.
    pub(super) async fn trim_automatic(&self, id: &str) -> Result<(), String> {
        let _lock = self.download_changes.lock().await;
        let db = self.db();
        let opts = self.options(id).await?;
        if !opts.auto_download || self.row(id).await?.subscribed_at.is_none() {
            return Ok(());
        }
        let episodes = store::episodes(&db, id).await.map_err(to_message)?;
        let downloads = self.downloads_by_episode().await?;
        let automatic = raygun_db::local_values_with_prefix(&db, "podcasts.automatic.")
            .await
            .map_err(to_message)?;
        let excess = automatic_excess(
            &self.downloads_dir,
            &episodes,
            &downloads,
            &automatic,
            opts.keep_downloads,
        )
        .await;
        for old in excess {
            if self.playing_episode().as_ref() == Some(&old.id) || self.is_downloading(&old.id) {
                continue;
            }
            if raygun_db::local_value(&db, &auto_key(&old.id))
                .await
                .map_err(to_message)?
                .is_some()
            {
                self.remove_download_locked(&old.id).await?;
            }
        }
        Ok(())
    }
}

impl Follow {
    /// Capture the music rate only once, even when adjacent shows have different overrides.
    pub(super) fn use_speed(&mut self, speed: Option<f64>, fallback: Option<f64>) -> Option<f64> {
        self.show_speed = speed;
        let wanted = match speed.or(fallback) {
            Some(speed) => {
                self.rate_before_show.get_or_insert(self.rate);
                Some(speed)
            }
            None => self.rate_before_show.take(),
        };
        self.awaiting_rate =
            wanted.filter(|r| (self.rate - r).abs() >= SAME_RATE || self.awaiting_rate.is_some());
        self.awaiting_rate
    }
}
