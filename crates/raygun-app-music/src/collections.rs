//! Favorites, playlists and play history (M18). Saved tracks are metadata that works on any
//! device: playing one prefers the same song in the local library, then a stored portable stream,
//! then the resolver. A song is found among them by the names any screen shows for it
//! (`identity`, M46.48), so saving, unsaving and the saved marks agree everywhere.

pub mod identity;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use raygun_db::collections::{self, SavedRef, TrackFields};
use raygun_db::local_music::TrackRow;
use raygun_model::{
    Collection, CollectionLength, CollectionPlayRequest, DetailTarget, HistoryEntry, MediaKind,
    MediaSource, OnlineTrack, PlaylistAdded, PlaylistDetail, PlaylistItem, PlaylistSummary,
    QueueItem, QueueItemInput, SavedSong, SavedTrack, SourceChoice, TrackImportStatus, TrackInput,
    TrackQuery, TrackSaves,
};
use tauri::{AppHandle, Manager};

use crate::details::DetailService;
use crate::library::LibraryService;
use crate::playback::PlaybackService;
use crate::startup::AppDb;
use identity::{SavedIndex, SongSet, keys_of};

/// Distinct artworks on a playlist cover.
const COVER_ARTWORKS: usize = 4;
/// Longest playlist name kept.
const MAX_NAME_CHARS: usize = 100;

/// The `local_meta` key of what was played from lately (M46.37), and how many are kept.
pub const RECENT_CONTEXTS: &str = "music.recentContexts";
pub const RECENT_CONTEXTS_KEPT: usize = 24;
/// The `local_meta` key of the songs saved or played that their source marked explicit, by
/// song key (the saved tables don't store the mark), and how many are kept.
const EXPLICIT_SONGS: &str = "music.explicitSongs";
const EXPLICIT_SONGS_KEPT: usize = 5000;
/// The `local_meta` key set once saved songs were repaired (M46.48, see [`repair`]).
const REPAIRED: &str = "collections.identityRepaired";

pub struct CollectionsService {
    app: AppHandle,
}

impl CollectionsService {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }

    fn db(&self) -> &raygun_db::Db {
        &self.app.state::<AppDb>().inner().0
    }

    // ---- Favorites ----

    pub async fn favorites(&self) -> Result<Vec<SavedTrack>, String> {
        let rows = collections::favorites(self.db())
            .await
            .map_err(to_message)?;
        let added: Vec<i64> = rows.iter().map(|row| row.added_at).collect();
        let tracks = self
            .saved(rows.into_iter().map(|row| row.track).collect())
            .await?;
        Ok(with_dates(tracks, added))
    }

    /// Songs downloaded into the app, newest first (M46.18): Library → Audio → Downloaded. They
    /// play from their saved files (`music_downloads::offline_item`).
    pub async fn downloaded(&self) -> Result<Vec<SavedTrack>, String> {
        let rows: Vec<_> = raygun_db::music_downloads::all(self.db())
            .await
            .map_err(to_message)?
            .into_iter()
            .filter(|row| row.state == raygun_db::music_downloads::DONE)
            .collect();
        let added: Vec<i64> = rows
            .iter()
            .map(|row| row.finished_at.unwrap_or(row.created_at))
            .collect();
        let fields = rows
            .into_iter()
            .map(|row| collections::TrackFields {
                track_key: row.song.track_key,
                title: row.song.title,
                artist: row.song.artist,
                album: row.song.album,
                // The length of what plays: the downloaded file, measured when it was saved.
                duration_ms: row.file_ms.filter(|ms| *ms > 0).or(row.song.duration_ms),
                artwork_url: row.song.artwork_url,
                source: row.song.source,
            })
            .collect();
        Ok(with_dates(self.saved(fields).await?, added))
    }

    /// Every saved copy with the keys it answers to (M46.48).
    pub async fn index(&self) -> Result<SavedIndex, String> {
        let rows = collections::saved_refs(self.db())
            .await
            .map_err(to_message)?;
        let details = self.app.state::<Arc<DetailService>>();
        Ok(SavedIndex::new(rows, |row| {
            details.shown_names(&row.track_key, &row.title, row.artist.as_deref())
        }))
    }

    /// The saved copies of a song, by the names a screen shows for it (M46.48).
    pub async fn copies(&self, track: &TrackInput) -> Result<Vec<SavedRef>, String> {
        let index = self.index().await?;
        Ok(index
            .copies(&identity::input_keys(track))
            .into_iter()
            .cloned()
            .collect())
    }

    /// Where a song is saved: Favorites and the playlists holding it (M46.8), whatever names it
    /// was saved with (M46.48).
    pub async fn saves(&self, track: TrackInput) -> Result<TrackSaves, String> {
        let index = self.index().await?;
        Ok(index.saves(&identity::input_keys(&track)))
    }

    /// Every saved song with the keys it answers to and where it is (M46.48): one list that every
    /// saved mark and Save button reads.
    pub async fn saved_index(&self) -> Result<Vec<SavedSong>, String> {
        Ok(self.index().await?.songs())
    }

    /// Makes a song saved exactly where `saves` says: Favorites on or off, added to the playlists
    /// listed that don't hold it, every copy taken out of the ones not listed (M46.8, M46.48).
    pub async fn set_saves(&self, track: TrackInput, saves: TrackSaves) -> Result<(), String> {
        crate::server_sync::lists_changed(&self.app);
        let index = self.index().await?;
        let keys = identity::input_keys(&track);
        let plan = index.plan(&keys, &saves);
        self.note_explicit(std::slice::from_ref(&track)).await;
        let mut saved = fields(track);
        // A new copy plays what the others do (a source the user picked, M46.48).
        if saved.source.is_none() {
            saved.source = index.source_of(&keys);
        }
        let db = self.db();
        let now = now_ms();
        collections::remove_saved(db, &plan.remove_favorites, &plan.remove_items)
            .await
            .map_err(to_message)?;
        if plan.add_favorite {
            collections::set_favorite(db, &saved, true, now)
                .await
                .map_err(to_message)?;
        }
        for id in &plan.add_to {
            // A playlist deleted meanwhile (here or on another device) gets nothing.
            if collections::playlist(db, id)
                .await
                .map_err(to_message)?
                .is_some()
            {
                collections::add_to_playlist(db, id, std::slice::from_ref(&saved), now)
                    .await
                    .map_err(to_message)?;
            }
        }
        Ok(())
    }

    /// A source the user picked for a song (M46.31, M46.48). With `choice.assign`, every saved
    /// copy and the song in the queue take its stream (a lookup under the source's names when it
    /// has no stream of its own, so the song plays what the preview played), the resolver plays
    /// it first and tries again what failed before, and the unavailable mark goes. The details
    /// `choice` ticks become the song's own (Edit details reverts them); keys stay as they were.
    pub async fn assign_source(
        &self,
        song: TrackInput,
        chosen: OnlineTrack,
        choice: SourceChoice,
    ) -> Result<(), String> {
        let copies = self.copies(&song).await?;
        let picked = if choice.assign {
            Some(
                assign_stream(
                    self.db(),
                    &copies,
                    &song,
                    &chosen,
                    choice.source_name.as_deref(),
                )
                .await?,
            )
        } else {
            None
        };
        let details = SourceDetails::of(&chosen, &choice);
        if !details.is_empty() {
            self.use_details(&song, &copies, &details).await?;
            // Without a stream of its own the song is looked up by the names it shows: what
            // played it under the old names plays it under the new ones.
            if picked.is_none() {
                carry_picks(self.db(), &song, &copies, &details).await;
            }
        }
        if picked.is_none() && details.is_empty() {
            return Ok(());
        }
        // The song in the queue: its stream from its next load, its names at once.
        let song_keys = identity::input_keys(&song);
        let artwork = details.artwork.as_deref().map(|url| {
            self.app
                .state::<raygun_net::ImageLinks>()
                .kept_cover(url, &Default::default())
        });
        self.app.state::<PlaybackService>().update_items(|item| {
            if item.source.is_live()
                || !identity::any_same(&keys_of(&item.title, item.artist.as_deref()), &song_keys)
            {
                return false;
            }
            if let Some(source) = &picked {
                item.media_kind = media_kind(source);
                item.source = source.clone();
            }
            details.apply_to(item, artwork.clone());
            true
        });
        Ok(())
    }

    /// The source Raygun found for a song by itself and played it from: the names that stream
    /// source gave it, with the album, cover and length its catalogue has for the same song when
    /// it has one, for "Use details from…". `None` until a stream source played the song.
    pub async fn found_source(
        &self,
        song: &TrackInput,
    ) -> Result<Option<raygun_model::SongCandidate>, String> {
        let keys = self.mark_keys(song).await;
        let Some(pick) = raygun_db::streams::found_pick(self.db(), &keys)
            .await
            .map_err(to_message)?
        else {
            return Ok(None);
        };
        let provider_name = self
            .app
            .state::<Arc<crate::resolver::ResolverService>>()
            .provider_name(&pick.provider_id)
            .await;
        let query = TrackQuery {
            title: pick.title.clone(),
            artist: pick.artist.clone().or_else(|| song.artist.clone()),
            album: None,
            duration_ms: None,
        };
        let terms = [query.artist.as_deref().unwrap_or_default(), &query.title].join(" ");
        let extension_id = pick.provider_id.split('/').next().unwrap_or_default();
        let answers = self
            .app
            .state::<Arc<crate::extensions::ExtensionService>>()
            .search_of(extension_id, &terms)
            .await;
        let catalogue = crate::import::best_answers(&query, answers, 1)
            .into_iter()
            .next()
            .map(|answer| answer.track);
        Ok(Some(raygun_model::SongCandidate {
            provider_id: pick.provider_id,
            provider_name,
            track: found_track(pick.title, pick.artist, catalogue),
            points: 0,
        }))
    }

    /// The keys a song's marks go under: its saved copies' and the names it shows.
    async fn mark_keys(&self, song: &TrackInput) -> Vec<String> {
        let mut keys: Vec<String> = self
            .copies(song)
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|row| row.track_key)
            .collect();
        keys.push(shown_key_of(&song.title, song.artist.as_deref()));
        keys.sort_unstable();
        keys.dedup();
        keys
    }

    /// No source played a song, however long playback looked: it's marked as one no source has,
    /// as songs no source had when imported are (lists offer Find a source for it).
    pub async fn mark_unplayable(&self, song: &TrackInput) {
        // Offline Mode: no source was asked, so none is known not to have it.
        if raygun_net::network_mode::offline() {
            return;
        }
        let keys = self.mark_keys(song).await;
        if let Err(error) = collections::mark_unavailable(self.db(), &keys, now_ms()).await {
            tracing::warn!(%error, "couldn't mark a song no source played");
        }
        self.marks_changed(song);
    }

    /// Lists showing a song's marks and saved copies look again.
    fn marks_changed(&self, song: &TrackInput) {
        use tauri_specta::Event;
        if let Err(error) = crate::events::UnavailableEvent(song.title.clone()).emit(&self.app) {
            tracing::warn!(%error, "couldn't announce a song's marks");
        }
    }

    /// Playback found a song a source after what it had stopped working: the song's marks go,
    /// and `dead`, its own stream that stopped working, leaves every saved copy that carried it
    /// and the queue (they find their stream by their names, the found one first).
    pub async fn source_found(&self, song: &TrackInput, dead: Option<&MediaSource>) {
        let db = self.db();
        for key in self.mark_keys(song).await {
            if let Err(error) = collections::clear_unavailable(db, &key).await {
                tracing::warn!(%error, "couldn't clear a song's mark");
            }
        }
        let Some(dead) = dead.filter(|source| matches!(source, MediaSource::Url { .. })) else {
            self.marks_changed(song);
            return;
        };
        let carrying = |row: &&SavedRef| {
            row.source
                .as_deref()
                .and_then(|json| serde_json::from_str::<MediaSource>(json).ok())
                .is_some_and(|source| &source == dead)
        };
        let copies = self.copies(song).await.unwrap_or_default();
        let (favorites, items): (Vec<&SavedRef>, Vec<&SavedRef>) = copies
            .iter()
            .filter(carrying)
            .partition(|row| row.is_favorite());
        let ids = |rows: Vec<&SavedRef>| -> Vec<String> {
            rows.into_iter().map(|row| row.id.clone()).collect()
        };
        let none = TrackFields {
            track_key: String::new(),
            title: song.title.clone(),
            artist: song.artist.clone(),
            album: None,
            duration_ms: None,
            artwork_url: None,
            source: None,
        };
        if let Err(error) =
            collections::set_track_source_of(db, &ids(favorites), &ids(items), &none, false).await
        {
            tracing::warn!(%error, "couldn't take a stream that stopped working off a song");
        }
        let dead = dead.clone();
        self.app.state::<PlaybackService>().update_items(|item| {
            if item.source != dead {
                return false;
            }
            item.source = MediaSource::Lookup {
                title: item.title.clone(),
                artist: item.artist.clone(),
                album: item.album.clone(),
                duration_ms: item.duration_ms,
            };
            true
        });
        self.marks_changed(song);
    }

    /// Saves the source's details as the song's own, under every key its copies have, so each
    /// copy shows them (M46.30's edits, merged with what the user set before).
    async fn use_details(
        &self,
        song: &TrackInput,
        copies: &[SavedRef],
        details: &SourceDetails,
    ) -> Result<(), String> {
        // Each copy by its own names (an edit is kept under the key they make); a song saved
        // nowhere by the names it showed.
        let mut targets: Vec<(String, Option<String>)> = Vec::new();
        let mut seen: Vec<String> = Vec::new();
        for row in copies {
            if !seen.contains(&row.track_key) {
                seen.push(row.track_key.clone());
                targets.push((row.title.clone(), row.artist.clone()));
            }
        }
        if targets.is_empty() {
            targets.push((song.title.clone(), song.artist.clone()));
        }
        let service = self.app.state::<Arc<DetailService>>();
        for (title, artist) in targets {
            let target = DetailTarget::Song {
                query: TrackQuery {
                    title,
                    artist,
                    album: None,
                    duration_ms: None,
                },
            };
            let mut edit = service.get(&target);
            details.merge_into(&mut edit);
            service.set(&target, edit).await?;
        }
        Ok(())
    }

    /// Where a saved song came from (M46.48): Import songs, and whether no source had it.
    pub async fn import_status(&self, song: &TrackInput) -> Result<TrackImportStatus, String> {
        let mut keys: Vec<String> = self
            .copies(song)
            .await?
            .into_iter()
            .map(|row| row.track_key)
            .collect();
        keys.push(shown_key_of(&song.title, song.artist.as_deref()));
        let db = self.db();
        Ok(TrackImportStatus {
            imported: !collections::imported(db, &keys)
                .await
                .map_err(to_message)?
                .is_empty(),
            unavailable: !collections::unavailable(db, &keys)
                .await
                .map_err(to_message)?
                .is_empty(),
        })
    }

    pub async fn is_favorite(&self, track: TrackInput) -> Result<bool, String> {
        let index = self.index().await?;
        Ok(index.holds(None, &identity::input_keys(&track)))
    }

    /// Favorites a song once, or takes every copy of it out of Favorites (M46.48).
    pub async fn set_favorite(&self, track: TrackInput, favorite: bool) -> Result<(), String> {
        crate::server_sync::lists_changed(&self.app);
        let copies: Vec<String> = self
            .copies(&track)
            .await?
            .into_iter()
            .filter(SavedRef::is_favorite)
            .map(|row| row.id)
            .collect();
        let db = self.db();
        if !favorite {
            return collections::remove_saved(db, &copies, &[])
                .await
                .map_err(to_message);
        }
        self.note_explicit(std::slice::from_ref(&track)).await;
        if !copies.is_empty() {
            return Ok(());
        }
        collections::set_favorite(db, &fields(track), true, now_ms())
            .await
            .map_err(to_message)
    }

    /// Favorites several songs at once, or takes every copy of them out of Favorites, reading the
    /// saved songs once (M46.49). The first song given is the newest favorite.
    pub async fn set_favorites(
        &self,
        tracks: Vec<TrackInput>,
        favorite: bool,
    ) -> Result<(), String> {
        crate::server_sync::lists_changed(&self.app);
        let index = self.index().await?;
        let favorites_of = |track: &TrackInput| -> Vec<String> {
            index
                .copies(&identity::input_keys(track))
                .into_iter()
                .filter(|row| row.is_favorite())
                .map(|row| row.id.clone())
                .collect()
        };
        let db = self.db();
        if !favorite {
            let mut ids: Vec<String> = tracks.iter().flat_map(favorites_of).collect();
            ids.sort();
            ids.dedup();
            return collections::remove_saved(db, &ids, &[])
                .await
                .map_err(to_message);
        }
        self.note_explicit(&tracks).await;
        let now = now_ms();
        for (place, track) in tracks.into_iter().enumerate() {
            if !favorites_of(&track).is_empty() {
                continue;
            }
            let added_at = now - i64::try_from(place).unwrap_or(i64::MAX / 2);
            collections::set_favorite(db, &fields(track), true, added_at)
                .await
                .map_err(to_message)?;
        }
        Ok(())
    }

    // ---- Playlists ----

    pub async fn playlists(&self) -> Result<Vec<PlaylistSummary>, String> {
        let rows = collections::playlists(self.db())
            .await
            .map_err(to_message)?;
        self.summaries(rows).await
    }

    pub async fn playlist(&self, id: &str) -> Result<PlaylistDetail, String> {
        let db = self.db();
        let row = collections::playlist(db, id)
            .await
            .map_err(to_message)?
            .ok_or_else(|| "This playlist no longer exists".to_owned())?;
        let rows = collections::playlist_items(db, id)
            .await
            .map_err(to_message)?;
        let ids: Vec<String> = rows.iter().map(|row| row.id.clone()).collect();
        let added: Vec<i64> = rows.iter().map(|row| row.added_at).collect();
        let tracks = self
            .saved(rows.into_iter().map(|row| row.track).collect())
            .await?;
        let tracks = with_dates(tracks, added);
        Ok(PlaylistDetail {
            playlist: self.summary(row).await?,
            items: ids
                .into_iter()
                .zip(tracks)
                .map(|(id, track)| PlaylistItem { id, track })
                .collect(),
        })
    }

    pub async fn create_playlist(&self, name: &str) -> Result<PlaylistSummary, String> {
        crate::server_sync::lists_changed(&self.app);
        let name = playlist_name(name)?;
        let db = self.db();
        let id = collections::create_playlist(db, &name, now_ms())
            .await
            .map_err(to_message)?;
        let row = collections::playlist(db, &id)
            .await
            .map_err(to_message)?
            .ok_or_else(|| "The new playlist went missing".to_owned())?;
        let summary = self.summary(row).await?;
        crate::quick_access::add(
            &self.app,
            crate::quick_access::page_pin(
                "playlist",
                "/library/playlist",
                &summary.id,
                &summary.name,
                None,
            ),
        )
        .await;
        Ok(summary)
    }

    pub async fn rename_playlist(&self, id: &str, name: &str) -> Result<(), String> {
        crate::server_sync::lists_changed(&self.app);
        let name = playlist_name(name)?;
        if collections::rename_playlist(self.db(), id, &name)
            .await
            .map_err(to_message)?
        {
            // Quick access sorts by name too.
            crate::quick_access::changed(&self.app, "/library/playlist");
            Ok(())
        } else {
            Err("This playlist no longer exists".into())
        }
    }

    pub async fn delete_playlist(&self, id: &str) -> Result<(), String> {
        crate::server_sync::lists_changed(&self.app);
        collections::delete_playlist(self.db(), id)
            .await
            .map_err(to_message)?;
        let search = [("id".to_owned(), id.to_owned())].into_iter().collect();
        crate::quick_access::remove(&self.app, "/library/playlist", &search).await;
        Ok(())
    }

    /// A new playlist of `ids`' songs, playlist after playlist in the order given (M46.45);
    /// `skip_duplicates` keeps each song once, whatever names its copies have (M46.48). The
    /// merged playlists stay unless `remove_merged`.
    pub async fn merge_playlists(
        &self,
        ids: &[String],
        name: &str,
        skip_duplicates: bool,
        remove_merged: bool,
    ) -> Result<PlaylistSummary, String> {
        if ids.len() < 2 {
            return Err("Pick at least two playlists".into());
        }
        let db = self.db();
        let details = self.app.state::<Arc<DetailService>>();
        let mut fields: Vec<TrackFields> = Vec::new();
        let mut seen = SongSet::default();
        for id in ids {
            for item in collections::playlist_items(db, id)
                .await
                .map_err(to_message)?
            {
                let track = &item.track;
                let keys = if let Some(key) = identity::stored_station(track.source.as_deref()) {
                    vec![key]
                } else {
                    identity::row_keys(
                        &track.track_key,
                        &track.title,
                        track.artist.as_deref(),
                        details.shown_names(
                            &track.track_key,
                            &track.title,
                            track.artist.as_deref(),
                        ),
                    )
                };
                if !skip_duplicates || seen.insert(keys) {
                    fields.push(item.track);
                }
            }
        }
        let summary = self.create_playlist(name).await?;
        collections::add_to_playlist(db, &summary.id, &fields, now_ms())
            .await
            .map_err(to_message)?;
        if remove_merged {
            for id in ids {
                self.delete_playlist(id).await?;
            }
        }
        let row = collections::playlist(db, &summary.id)
            .await
            .map_err(to_message)?
            .ok_or_else(|| "The new playlist went missing".to_owned())?;
        self.summary(row).await
    }

    /// Adds songs to the end of a playlist, in their order (M46.48): songs it already holds, under
    /// any of their names, stay out unless `duplicates` (Add anyway).
    pub async fn add_to_playlist(
        &self,
        id: &str,
        tracks: Vec<TrackInput>,
        duplicates: bool,
    ) -> Result<PlaylistAdded, String> {
        let added = self.add_tracks(id, tracks, duplicates).await?;
        let count = added.iter().filter(|added| **added).count() as u32;
        Ok(PlaylistAdded {
            added: count,
            already: added.len() as u32 - count,
        })
    }

    /// [`Self::add_to_playlist`], saying for each song whether it was added.
    pub async fn add_tracks(
        &self,
        id: &str,
        tracks: Vec<TrackInput>,
        duplicates: bool,
    ) -> Result<Vec<bool>, String> {
        crate::server_sync::lists_changed(&self.app);
        let db = self.db();
        if collections::playlist(db, id)
            .await
            .map_err(to_message)?
            .is_none()
        {
            return Err("This playlist no longer exists".into());
        }
        let index = self.index().await?;
        self.note_explicit(&tracks).await;
        let mut added = Vec::with_capacity(tracks.len());
        let mut adding: Vec<TrackFields> = Vec::new();
        for track in tracks {
            let keys = identity::input_keys(&track);
            let held = !duplicates && index.holds(Some(id), &keys);
            added.push(!held);
            if !held {
                let mut saved = fields(track);
                // A new copy plays what the others do (a source the user picked, M46.48).
                if saved.source.is_none() {
                    saved.source = index.source_of(&keys);
                }
                adding.push(saved);
            }
        }
        if !adding.is_empty() {
            collections::add_to_playlist(db, id, &adding, now_ms())
                .await
                .map_err(to_message)?;
        }
        Ok(added)
    }

    pub async fn remove_playlist_item(&self, item_id: &str) -> Result<(), String> {
        crate::server_sync::lists_changed(&self.app);
        collections::remove_playlist_item(self.db(), item_id)
            .await
            .map_err(to_message)
    }

    pub async fn move_playlist_item(
        &self,
        item_id: &str,
        before_item_id: Option<&str>,
    ) -> Result<(), String> {
        crate::server_sync::lists_changed(&self.app);
        collections::move_playlist_item(self.db(), item_id, before_item_id)
            .await
            .map_err(to_message)
    }

    /// Keys of every song in Favorites or a playlist (M46.45), with every other key their copies
    /// answer to (M46.48: the names they show with the user's details too).
    pub async fn saved_keys(&self) -> Result<Vec<String>, String> {
        Ok(self.index().await?.all_keys())
    }

    /// Saves a playlist in the order of `item_ids` (M46.44).
    pub async fn set_playlist_order(
        &self,
        playlist_id: &str,
        item_ids: &[String],
    ) -> Result<(), String> {
        crate::server_sync::lists_changed(&self.app);
        collections::set_playlist_order(self.db(), playlist_id, item_ids)
            .await
            .map_err(to_message)
    }

    /// Moves a favorite before another, or last (M46.44).
    pub async fn move_favorite(&self, track_key: &str, before: Option<&str>) -> Result<(), String> {
        collections::move_favorite(self.db(), track_key, before)
            .await
            .map_err(to_message)
    }

    /// Saves Favorites in the order of `track_keys` (M46.44).
    pub async fn set_favorites_order(&self, track_keys: &[String]) -> Result<(), String> {
        collections::set_favorites_order(self.db(), track_keys)
            .await
            .map_err(to_message)
    }

    // ---- History ----

    pub async fn history(&self, limit: u32) -> Result<Vec<HistoryEntry>, String> {
        let rows = collections::recent_history(self.db(), limit.into())
            .await
            .map_err(to_message)?;
        let played: Vec<i64> = rows.iter().map(|row| row.played_at).collect();
        let tracks = self
            .saved(rows.into_iter().map(|row| row.track).collect())
            .await?;
        // A song played before and after the user renamed it is one song (M46.48): its latest
        // play stands for it.
        let mut seen = std::collections::HashSet::new();
        Ok(tracks
            .into_iter()
            .zip(played)
            .filter(|(track, _)| seen.insert(shown_key(track)))
            .map(|(track, played_at)| HistoryEntry {
                track,
                played_at: played_at as f64,
            })
            .collect())
    }

    /// Takes songs (by track key) out of Recently played: every play of each is forgotten.
    /// Returns how many had plays.
    pub async fn forget_plays(&self, track_keys: &[String]) -> Result<u32, String> {
        collections::forget_plays(self.db(), track_keys)
            .await
            .map_err(to_message)
    }

    pub async fn clear_history(&self) -> Result<(), String> {
        collections::clear_history(self.db())
            .await
            .map_err(to_message)
    }

    /// What was played from lately (M46.37), newest first: device-local, like history's order.
    /// Their pictures show through the cover cache.
    pub async fn recent_contexts(&self) -> Result<Vec<raygun_model::PlayContext>, String> {
        let images = self.app.state::<raygun_net::ImageLinks>();
        Ok(self
            .stored_contexts()
            .await?
            .into_iter()
            .map(|context| raygun_model::PlayContext {
                artwork_url: context.artwork_url.map(|url| {
                    let relinked = images.relink(&url);
                    if images.is_remote(&relinked) {
                        images.cover(&relinked, &Default::default())
                    } else {
                        relinked
                    }
                }),
                ..context
            })
            .collect())
    }

    async fn stored_contexts(&self) -> Result<Vec<raygun_model::PlayContext>, String> {
        let stored = raygun_db::local_value(self.db(), RECENT_CONTEXTS)
            .await
            .map_err(to_message)?;
        Ok(stored
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default())
    }

    /// Remembers that something was played from `context`: first in the list, once.
    pub async fn add_recent_context(
        &self,
        mut context: raygun_model::PlayContext,
    ) -> Result<(), String> {
        if context.name.trim().is_empty() || !context.to.starts_with('/') {
            return Err("A play context needs a name and a page".into());
        }
        let keep = crate::settings::load(self.db())
            .await
            .map(|settings| settings.privacy.recently_played)
            .unwrap_or(true);
        if !keep || crate::privacy::incognito(&self.app) {
            return Ok(());
        }
        context.played_at = now_ms() as f64;
        // Kept by the source's address: a link to the cover cache lasts only while this run
        // knows it (a playlist's cover made of its songs' is one).
        let images = self.app.state::<raygun_net::ImageLinks>();
        context.artwork_url = context.artwork_url.map(|url| images.original(&url));
        let mut list = self.stored_contexts().await?;
        list.retain(|other| other.to != context.to || other.search != context.search);
        list.insert(0, context);
        list.truncate(RECENT_CONTEXTS_KEPT);
        let json = serde_json::to_string(&list).map_err(to_message)?;
        raygun_db::set_local_value(self.db(), RECENT_CONTEXTS, &json)
            .await
            .map_err(to_message)
    }

    /// Writes a play to history in the background; failures only log. Nothing is written while
    /// listening history is off (M46.41) or incognito is on (M47); with history off the song is
    /// still stamped as played on this device, for what's kept of it (`song_memory`).
    pub fn record_play(&self, item: QueueItem) {
        if crate::privacy::incognito(&self.app) {
            return;
        }
        let app = self.app.clone();
        tauri::async_runtime::spawn(async move {
            let service = app.state::<CollectionsService>();
            let explicit = item.explicit;
            let track = fields(TrackInput {
                explicit: item.explicit,
                title: item.title,
                artist: item.artist,
                album: item.album,
                duration_ms: item.duration_ms,
                artwork_url: item.artwork_url,
                source: Some(item.source),
            });
            crate::song_memory::played(&app, &track.track_key).await;
            let keep = crate::settings::load(service.db())
                .await
                .map(|settings| settings.privacy.history)
                .unwrap_or(true);
            if !keep {
                return;
            }
            if explicit {
                service
                    .remember_explicit(vec![track.track_key.clone()])
                    .await;
            }
            tracing::info!(track = %track.track_key, "play counted");
            if let Err(error) = collections::record_play(service.db(), &track, now_ms()).await {
                tracing::warn!(%error, "failed to record a play");
            }
        });
    }

    // ---- Playing ----

    pub async fn play(&self, request: CollectionPlayRequest) -> Result<(), String> {
        let tracks = match &request.collection {
            Collection::Favorites => self.favorites().await?,
            Collection::Playlist { id } => self
                .playlist(id)
                .await?
                .items
                .into_iter()
                .map(|item| item.track)
                .collect(),
            Collection::History => self
                .history(HISTORY_PLAY_LIMIT)
                .await?
                .into_iter()
                .map(|entry| entry.track)
                .collect(),
            Collection::Downloaded => self.downloaded().await?,
        };
        // A sorted or filtered table plays in the order it shows (M46.8).
        let tracks = match &request.order {
            Some(order) => in_order(tracks, order),
            None => tracks,
        };
        if tracks.is_empty() {
            return Err("Nothing to play here yet".into());
        }
        let keys: Vec<String> = tracks.iter().map(|track| track.track_key.clone()).collect();
        let mut local = self.local_matches(&keys).await?;
        let library = self.app.state::<LibraryService>();
        let items = tracks
            .into_iter()
            .map(|track| match local.remove(&track.track_key) {
                Some(row) => library_item(library.queue_item(row), &track),
                None => queue_item(track),
            })
            .collect();
        self.app.state::<PlaybackService>().replace(
            items,
            request.start_index.map(|index| index as usize),
            request.shuffle,
        );
        Ok(())
    }

    /// A song to play or queue: the library's file when it has the song, else a stream the
    /// track came with, else a lookup for the resolver.
    pub async fn queue_item_for(&self, track: TrackInput) -> Result<QueueItemInput, String> {
        // A song the user renamed is found in the library by the names its file has (M46.48).
        let original = self
            .app
            .state::<Arc<DetailService>>()
            .original_song_key(&track.title, track.artist.as_deref());
        let explicit = track.explicit;
        let saved = fields(track);
        let mut keys = vec![saved.track_key.clone()];
        if !saved.track_key.starts_with("station:") {
            keys.extend(original);
        }
        let mut local = self.local_matches(&keys).await?;
        let found = keys.iter().find_map(|key| local.remove(key));
        let mut tracks = self.saved(vec![saved]).await?;
        if let Some(row) = found {
            let mut item = library_item(
                self.app.state::<LibraryService>().queue_item(row),
                &tracks[0],
            );
            item.explicit = explicit;
            return Ok(item);
        }
        let mut item = queue_item(tracks.remove(0));
        item.explicit |= explicit;
        Ok(item)
    }

    // ---- Helpers ----

    /// The song keys remembered as explicit.
    async fn explicit_keys(&self) -> HashSet<String> {
        raygun_db::local_value(self.db(), EXPLICIT_SONGS)
            .await
            .ok()
            .flatten()
            .and_then(|json| serde_json::from_str::<Vec<String>>(&json).ok())
            .unwrap_or_default()
            .into_iter()
            .collect()
    }

    /// Remembers the explicit ones among songs being saved, so saved lists mark them too.
    pub async fn note_explicit(&self, tracks: &[TrackInput]) {
        let keys: Vec<String> = tracks
            .iter()
            .filter(|track| track.explicit)
            .map(|track| shown_key_of(&track.title, track.artist.as_deref()))
            .collect();
        self.remember_explicit(keys).await;
    }

    async fn remember_explicit(&self, keys: Vec<String>) {
        if keys.is_empty() {
            return;
        }
        let stored: Vec<String> = raygun_db::local_value(self.db(), EXPLICIT_SONGS)
            .await
            .ok()
            .flatten()
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default();
        let list = with_explicit(stored, keys);
        let Ok(json) = serde_json::to_string(&list) else {
            return;
        };
        if let Err(error) = raygun_db::set_local_value(self.db(), EXPLICIT_SONGS, &json).await {
            tracing::warn!(%error, "failed to remember explicit songs");
        }
    }

    async fn local_matches(&self, keys: &[String]) -> Result<HashMap<String, TrackRow>, String> {
        self.app.state::<LibraryService>().matches(keys).await
    }

    /// Stored rows as saved tracks, with local artwork where the song is in the library.
    async fn saved(&self, rows: Vec<TrackFields>) -> Result<Vec<SavedTrack>, String> {
        let keys: Vec<String> = rows.iter().map(|row| row.track_key.clone()).collect();
        let local = self.local_matches(&keys).await?;
        let library = self.app.state::<LibraryService>();
        let details = self.app.state::<Arc<DetailService>>();
        let mut tracks: Vec<SavedTrack> = rows
            .into_iter()
            .map(|row| {
                let found = local.get(&row.track_key);
                let local_art = found.and_then(|track| library.artwork_url(track.art.clone()));
                let mut track = SavedTrack {
                    explicit: false,
                    local: found.is_some(),
                    play_count: 0,
                    added_at: None,
                    artwork_url: local_art.or(row.artwork_url),
                    track_key: row.track_key,
                    title: row.title,
                    artist: row.artist,
                    album: row.album,
                    duration_ms: row.duration_ms.map(|duration| duration as u32),
                    source: row
                        .source
                        .and_then(|json| serde_json::from_str(&json).ok())
                        .and_then(saved_source),
                };
                // The user's own details (M46.30).
                details.apply_saved(&mut track);
                track
            })
            .collect();
        self.fill_found_covers(&mut tracks).await;
        self.fill_lengths(&mut tracks).await;
        let explicit = self.explicit_keys().await;
        for track in &mut tracks {
            track.explicit = explicit.contains(&track.track_key);
        }
        // Plays count under the song's key and under the names it shows: the player records a
        // renamed song by its new names (M46.48).
        let shown: Vec<String> = tracks.iter().map(shown_key).collect();
        let mut asked = keys;
        asked.extend(shown.iter().cloned());
        asked.sort_unstable();
        asked.dedup();
        let plays = collections::play_counts(self.db(), &asked)
            .await
            .map_err(to_message)?;
        for (track, shown) in tracks.iter_mut().zip(&shown) {
            let own = plays.get(&track.track_key).copied().unwrap_or(0);
            let renamed = if *shown == track.track_key {
                0
            } else {
                plays.get(shown).copied().unwrap_or(0)
            };
            track.play_count = (own + renamed) as u32;
        }
        Ok(tracks)
    }

    /// Covers found at other sources for songs without their own (M46.40), read with the list in
    /// one go: rows show them with the list, and a song played from it carries the cover its row
    /// showed, rather than each row asking for its own after it's drawn.
    async fn fill_found_covers(&self, tracks: &mut [SavedTrack]) {
        let keys: Vec<String> = tracks
            .iter()
            .filter(|track| track.artwork_url.is_none())
            .flat_map(|track| [track.track_key.clone(), shown_key(track)])
            .collect();
        if keys.is_empty() {
            return;
        }
        let found = self
            .app
            .state::<Arc<crate::cover_fallback::CoverFallbacks>>()
            .remembered_songs(&keys)
            .await;
        let images = self.app.state::<raygun_net::ImageLinks>();
        with_found_covers(tracks, &found, |url| {
            images.kept_cover(url, &Default::default())
        });
    }

    /// Lengths saved copies lack, from the ones Raygun learned from sources, lookups and playback
    /// (M46.26), under the song's key or the names it shows: lists show them without asking.
    async fn fill_lengths(&self, tracks: &mut [SavedTrack]) {
        let wanted: Vec<String> = tracks
            .iter()
            .filter(|track| track.duration_ms.is_none())
            .flat_map(|track| [track.track_key.clone(), shown_key(track)])
            .collect();
        if wanted.is_empty() {
            return;
        }
        let known = match raygun_db::track_durations::lengths(self.db(), &wanted).await {
            Ok(known) => known,
            Err(error) => {
                tracing::debug!(%error, "couldn't read the songs' lengths");
                return;
            }
        };
        for track in tracks
            .iter_mut()
            .filter(|track| track.duration_ms.is_none())
        {
            track.duration_ms = known
                .get(&track.track_key)
                .or_else(|| known.get(&shown_key(track)))
                .and_then(|ms| u32::try_from(*ms).ok());
        }
    }

    async fn summary(&self, row: collections::PlaylistRow) -> Result<PlaylistSummary, String> {
        self.summaries(vec![row])
            .await?
            .pop()
            .ok_or_else(|| "The playlist went missing".to_owned())
    }

    /// Playlists as listed: covers from their first items' artwork (the library's where it has
    /// the song, the user's own covers, else the cover found for it at another source), found for
    /// every playlist at once. The pictures go through the cover cache and stay there (saved
    /// songs' covers are kept, M46.46), so a cover made of them shows without its playlist being
    /// opened, offline too.
    async fn summaries(
        &self,
        rows: Vec<collections::PlaylistRow>,
    ) -> Result<Vec<PlaylistSummary>, String> {
        let keys: Vec<String> = rows
            .iter()
            .flat_map(|row| row.first_items.iter().map(|item| item.track_key.clone()))
            .collect();
        let local = self.local_matches(&keys).await?;
        let library = self.app.state::<LibraryService>();
        let details = self.app.state::<Arc<DetailService>>();
        let images = self.app.state::<raygun_net::ImageLinks>();
        let found = self
            .app
            .state::<Arc<crate::cover_fallback::CoverFallbacks>>()
            .remembered_songs(&keys)
            .await;
        Ok(rows
            .into_iter()
            .map(|row| {
                let candidates = row
                    .first_items
                    .into_iter()
                    .map(|item| {
                        let mut artwork = local
                            .get(&item.track_key)
                            .and_then(|track| library.artwork_url(track.art.clone()))
                            .or(item.artwork_url);
                        let (mut title, mut artist, mut album) =
                            (item.title, item.artist, item.album);
                        details.apply(
                            &item.track_key,
                            &mut title,
                            &mut artist,
                            &mut album,
                            &mut artwork,
                        );
                        CoverCandidate {
                            own: artwork,
                            found: found.get(&item.track_key).cloned(),
                            song: TrackQuery {
                                title,
                                artist,
                                album,
                                duration_ms: item.duration_ms.and_then(|ms| u32::try_from(ms).ok()),
                            },
                        }
                    })
                    .collect();
                let (artwork_urls, songs) = mosaic(candidates);
                let artwork_urls = artwork_urls
                    .into_iter()
                    .map(|url| crate::quick_access::shown_cover(&images, &url))
                    .collect();
                // The user's own cover (M46.45).
                let cover_url = details
                    .get(&DetailTarget::Playlist { id: row.id.clone() })
                    .artwork_url;
                PlaylistSummary {
                    id: row.id,
                    name: row.name,
                    item_count: row.item_count as u32,
                    artwork_urls,
                    artwork_songs: Some(songs),
                    cover_url,
                    length: Some(CollectionLength {
                        known_secs: u32::try_from(row.known_ms / 1000).unwrap_or(u32::MAX),
                        known_count: row.known_count as u32,
                    }),
                }
            })
            .collect())
    }
}

/// One of a playlist's first songs as its cover sees it: its own artwork (`None` without), the
/// cover found for it at another source, and the song.
struct CoverCandidate {
    own: Option<String>,
    found: Option<String>,
    song: TrackQuery,
}

/// A playlist's cover made of its first songs: up to [`COVER_ARTWORKS`] distinct pictures, each
/// a song's own artwork or else the one found for it elsewhere (M46.40), with the songs they're
/// of, in the same order. A song with neither gives way to the next.
fn mosaic(candidates: Vec<CoverCandidate>) -> (Vec<String>, Vec<TrackQuery>) {
    let mut urls: Vec<String> = Vec::new();
    let mut songs = Vec::new();
    for candidate in candidates {
        if urls.len() == COVER_ARTWORKS {
            break;
        }
        let Some(url) = candidate.own.or(candidate.found) else {
            continue;
        };
        if !urls.contains(&url) {
            urls.push(url);
            songs.push(candidate.song);
        }
    }
    (urls, songs)
}

/// The resolver's key of the names a saved track shows.
/// Gives songs without a cover the one found for them elsewhere (`found`, by track key: the
/// song's stored key, else the names it shows), linked by `link`.
fn with_found_covers(
    tracks: &mut [SavedTrack],
    found: &HashMap<String, String>,
    link: impl Fn(&str) -> String,
) {
    for track in tracks
        .iter_mut()
        .filter(|track| track.artwork_url.is_none())
    {
        let url = found
            .get(&track.track_key)
            .or_else(|| found.get(&shown_key(track)));
        if let Some(url) = url {
            track.artwork_url = Some(link(url));
        }
    }
}

/// A song from a list as the queue plays it: the library's file when it has the song, with the
/// cover the list showed for it (the file's, else a saved copy's, the user's or one found
/// elsewhere), not only the file's own.
fn library_item(item: QueueItemInput, track: &SavedTrack) -> QueueItemInput {
    QueueItemInput {
        explicit: track.explicit,
        artwork_url: track.artwork_url.clone().or(item.artwork_url),
        ..item
    }
}

fn shown_key(track: &SavedTrack) -> String {
    if let Some(key) = identity::station_key(track.source.as_ref()) {
        return key;
    }
    raygun_resolver::track_key(&TrackQuery {
        title: track.title.clone(),
        artist: track.artist.clone(),
        album: None,
        duration_ms: None,
    })
}

/// The stored side of a pick (M46.48): every saved copy of the song takes the picked stream (see
/// [`picked_source`]), its unavailable marks go, and the resolver forgets what failed for it and
/// plays the pick first under each of its keys: the stream itself, or what played under the
/// source's names (its preview). Returns what the song plays from now.
pub async fn assign_stream(
    db: &raygun_db::Db,
    copies: &[SavedRef],
    song: &TrackInput,
    chosen: &OnlineTrack,
    source_name: Option<&str>,
) -> Result<MediaSource, String> {
    let source = picked_source(chosen);
    let json = serde_json::to_string(&source).map_err(to_message)?;
    let mut keys: Vec<String> = copies.iter().map(|row| row.track_key.clone()).collect();
    keys.push(shown_key_of(&song.title, song.artist.as_deref()));
    keys.sort_unstable();
    keys.dedup();
    let found = TrackFields {
        track_key: String::new(),
        title: song.title.clone(),
        artist: song.artist.clone(),
        album: chosen.album.clone(),
        duration_ms: chosen.duration_ms.map(i64::from),
        artwork_url: chosen.artwork_url.clone().filter(|url| portable_url(url)),
        source: Some(json.clone()),
    };
    let (favorites, items): (Vec<&SavedRef>, Vec<&SavedRef>) =
        copies.iter().partition(|row| row.is_favorite());
    let ids = |rows: Vec<&SavedRef>| -> Vec<String> {
        rows.into_iter().map(|row| row.id.clone()).collect()
    };
    collections::set_track_source_of(db, &ids(favorites), &ids(items), &found, true)
        .await
        .map_err(to_message)?;
    for key in &keys {
        collections::clear_unavailable(db, key)
            .await
            .map_err(to_message)?;
    }
    let now = now_ms();
    let chosen_key = shown_key_of(&chosen.title, chosen.artist.as_deref());
    let mut forget = keys.clone();
    forget.push(chosen_key.clone());
    raygun_db::streams::clear_failures(db, &forget)
        .await
        .map_err(to_message)?;
    for key in &keys {
        match &source {
            MediaSource::Lookup { .. } => {
                raygun_db::streams::copy_picks(db, &chosen_key, key, now).await
            }
            _ => {
                raygun_db::streams::remember_pick(
                    db,
                    raygun_db::streams::Played {
                        track_key: key,
                        provider_id: source_name.unwrap_or(PICKED),
                        candidate_id: chosen.external_id.as_deref().unwrap_or(&json),
                        title: &chosen.title,
                        artist: chosen.artist.as_deref(),
                        source_json: &json,
                        expires_at: None,
                        bitrate_kbps: None,
                    },
                    now,
                )
                .await
            }
        }
        .map_err(to_message)?;
    }
    Ok(source)
}

/// Merges what saving songs under several names left, once per device (M46.48): later copies of
/// a song in Favorites and in each playlist go (the first one added stays), and rows get the key
/// their names make. Migration 0031 already merged copies saved under the same key.
pub async fn repair(app: &AppHandle) {
    let db = &app.state::<AppDb>().inner().0;
    match raygun_db::local_value(db, REPAIRED).await {
        Ok(None) => {}
        Ok(Some(_)) => return,
        Err(error) => {
            tracing::warn!(%error, "couldn't check the saved songs' repair");
            return;
        }
    }
    let result = async {
        let plan = app.state::<CollectionsService>().index().await?.repair();
        if !plan.is_empty() {
            tracing::info!(
                favorites = plan.drop_favorites.len(),
                items = plan.drop_items.len(),
                rekeyed = plan.rekey_favorites.len() + plan.rekey_items.len(),
                "merging saved songs' copies"
            );
            collections::remove_saved(db, &plan.drop_favorites, &plan.drop_items)
                .await
                .map_err(to_message)?;
            collections::set_keys(db, &plan.rekey_favorites, &plan.rekey_items)
                .await
                .map_err(to_message)?;
        }
        raygun_db::set_local_value(db, REPAIRED, "1")
            .await
            .map_err(to_message)
    }
    .await;
    if let Err(error) = result {
        tracing::warn!(%error, "couldn't repair the saved songs");
    }
}

/// Plays from history take this many recent tracks.
const HISTORY_PLAY_LIMIT: u32 = 200;
/// The stream cache's provider for a picked stream whose source has no name.
const PICKED: &str = "picked";

/// What gets stored for a track: its key, and only sources and artwork that work elsewhere.
pub fn fields(track: TrackInput) -> TrackFields {
    let track_key = identity::station_key(track.source.as_ref())
        .unwrap_or_else(|| shown_key_of(&track.title, track.artist.as_deref()));
    let source = track
        .source
        .and_then(|source| stored_source(source, &track.title, track.artist.as_deref()))
        .and_then(|source| serde_json::to_string(&source).ok());
    TrackFields {
        track_key,
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration_ms: track.duration_ms.map(i64::from),
        artwork_url: track.artwork_url.filter(|url| portable_url(url)),
        source,
    }
}

/// A source that means the same on another device.
pub fn portable(source: MediaSource) -> Option<MediaSource> {
    match &source {
        MediaSource::Url { url, .. } | MediaSource::Station { url, .. } if portable_url(url) => {
            Some(source)
        }
        MediaSource::YouTube { .. } => Some(source),
        _ => None,
    }
}

/// A source worth saving with a song: one that plays on any device, or a lookup under other
/// names than the song's own (the names of a source the user picked, M46.48).
pub fn stored_source(
    source: MediaSource,
    title: &str,
    artist: Option<&str>,
) -> Option<MediaSource> {
    match &source {
        MediaSource::Lookup {
            title: by_title,
            artist: by_artist,
            ..
        } => (by_title != title || by_artist.as_deref() != artist).then_some(source),
        _ => portable(source),
    }
}

/// A saved row's source as it plays: portable streams, and lookups (M46.48).
fn saved_source(source: MediaSource) -> Option<MediaSource> {
    match source {
        MediaSource::Lookup { .. } => Some(source),
        other => portable(other),
    }
}

/// What a picked source plays from (M46.48): its own stream when it has one that works on any
/// device, else a lookup under its names, which finds what its preview played.
pub fn picked_source(chosen: &OnlineTrack) -> MediaSource {
    chosen
        .source
        .clone()
        .and_then(portable)
        .unwrap_or_else(|| MediaSource::Lookup {
            title: chosen.title.clone(),
            artist: chosen.artist.clone(),
            album: chosen.album.clone(),
            duration_ms: chosen.duration_ms,
        })
}

fn media_kind(source: &MediaSource) -> MediaKind {
    match source {
        MediaSource::YouTube { .. } => MediaKind::Video,
        _ => MediaKind::Audio,
    }
}

/// The streams that played a song under the names it showed go on with the names `details` give
/// it, so taking a source's names doesn't send the song searching again.
async fn carry_picks(
    db: &raygun_db::Db,
    song: &TrackInput,
    copies: &[SavedRef],
    details: &SourceDetails,
) {
    let title = details.title.as_deref().unwrap_or(&song.title);
    let artist = details.artist.as_deref().or(song.artist.as_deref());
    let to = shown_key_of(title, artist);
    let mut from: Vec<String> = copies.iter().map(|row| row.track_key.clone()).collect();
    from.push(shown_key_of(&song.title, song.artist.as_deref()));
    from.sort_unstable();
    from.dedup();
    let now = now_ms();
    for key in from.iter().filter(|key| **key != to) {
        if let Err(error) = raygun_db::streams::copy_picks(db, key, &to, now).await {
            tracing::warn!(%error, "couldn't carry a song's streams over to its new names");
        }
    }
}

/// A song as the stream source Raygun found for it names it, with what that source's catalogue
/// has for the same song (album, cover, length), if anything. The stream source's own names win;
/// its stream isn't kept (it's the resolver's, and expires).
fn found_track(
    title: String,
    artist: Option<String>,
    catalogue: Option<OnlineTrack>,
) -> OnlineTrack {
    let catalogue = catalogue.unwrap_or_else(|| OnlineTrack {
        external_id: None,
        title: String::new(),
        artist: None,
        album: None,
        duration_ms: None,
        artwork_url: None,
        source: None,
        explicit: false,
    });
    OnlineTrack {
        external_id: catalogue.external_id,
        artist: artist.or(catalogue.artist),
        title,
        album: catalogue.album,
        duration_ms: catalogue.duration_ms,
        artwork_url: catalogue.artwork_url,
        source: None,
        explicit: catalogue.explicit,
    }
}

/// The resolver's key of a title and artist.
fn shown_key_of(title: &str, artist: Option<&str>) -> String {
    raygun_resolver::track_key(&TrackQuery {
        title: title.to_owned(),
        artist: artist.map(str::to_owned),
        album: None,
        duration_ms: None,
    })
}

/// The details a pick takes from its source (M46.48), each only when ticked and known.
#[derive(Debug, Default, Clone, PartialEq)]
struct SourceDetails {
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    artwork: Option<String>,
}

impl SourceDetails {
    fn of(chosen: &OnlineTrack, choice: &SourceChoice) -> Self {
        let known = |text: Option<&String>| {
            text.map(|text| text.trim().to_owned())
                .filter(|text| !text.is_empty())
        };
        Self {
            title: choice.title.then(|| known(Some(&chosen.title))).flatten(),
            artist: choice
                .artist
                .then(|| known(chosen.artist.as_ref()))
                .flatten(),
            album: choice.album.then(|| known(chosen.album.as_ref())).flatten(),
            artwork: choice
                .cover
                .then(|| chosen.artwork_url.clone())
                .flatten()
                .filter(|url| portable_url(url)),
        }
    }

    fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.artist.is_none()
            && self.album.is_none()
            && self.artwork.is_none()
    }

    /// Over an edit the user made before: what's ticked replaces, the rest stays.
    fn merge_into(&self, edit: &mut raygun_model::DetailEdit) {
        if let Some(title) = &self.title {
            edit.title = Some(title.clone());
        }
        if let Some(artist) = &self.artist {
            edit.artist = Some(artist.clone());
        }
        if let Some(album) = &self.album {
            edit.album = Some(album.clone());
        }
        if let Some(artwork) = &self.artwork {
            edit.artwork_url = Some(artwork.clone());
        }
    }

    /// A queued copy shows them at once; `artwork` is the cover as the webview loads it.
    fn apply_to(&self, item: &mut QueueItem, artwork: Option<String>) {
        if let Some(title) = &self.title {
            item.title = title.clone();
        }
        if let Some(artist) = &self.artist {
            item.artist = Some(artist.clone());
        }
        if let Some(album) = &self.album {
            item.album = Some(album.clone());
        }
        if artwork.is_some() {
            item.artwork_url = artwork;
        }
    }
}

/// An http(s) URL that isn't served by this device (the stream proxy, artwork server).
pub fn portable_url(url: &str) -> bool {
    let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
    else {
        return false;
    };
    let host = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default()
        .rsplit('@')
        .next()
        .unwrap_or_default();
    let host = host
        .strip_prefix('[')
        .and_then(|bracketed| bracketed.split(']').next())
        .unwrap_or_else(|| host.split(':').next().unwrap_or_default())
        .to_ascii_lowercase();
    !host.is_empty() && host != "localhost" && !host.starts_with("127.") && host != "::1"
}

/// A saved track not in the local library, as a queue item.
fn queue_item(track: SavedTrack) -> QueueItemInput {
    let source = track.source.unwrap_or_else(|| MediaSource::Lookup {
        title: track.title.clone(),
        artist: track.artist.clone(),
        album: track.album.clone(),
        duration_ms: track.duration_ms,
    });
    QueueItemInput {
        explicit: track.explicit,
        media_kind: match source {
            MediaSource::YouTube { .. } => MediaKind::Video,
            _ => MediaKind::Audio,
        },
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration_ms: track.duration_ms,
        artwork_url: track.artwork_url,
        source,
    }
}

fn playlist_name(name: &str) -> Result<String, String> {
    let name: String = name.trim().chars().take(MAX_NAME_CHARS).collect();
    if name.is_empty() {
        Err("A playlist needs a name".into())
    } else {
        Ok(name)
    }
}

/// `stored` with `keys` last (newest), each once, keeping the newest [`EXPLICIT_SONGS_KEPT`].
fn with_explicit(mut stored: Vec<String>, keys: Vec<String>) -> Vec<String> {
    stored.retain(|key| !keys.contains(key));
    for key in keys {
        if !stored.contains(&key) {
            stored.push(key);
        }
    }
    let over = stored.len().saturating_sub(EXPLICIT_SONGS_KEPT);
    stored.drain(..over);
    stored
}

/// `tracks` with the dates they were saved, in the same order.
fn with_dates(tracks: Vec<SavedTrack>, added: Vec<i64>) -> Vec<SavedTrack> {
    tracks
        .into_iter()
        .zip(added)
        .map(|(track, added_at)| SavedTrack {
            added_at: Some(added_at as f64),
            ..track
        })
        .collect()
}

/// `tracks` in the order of `keys`; keys not among them are skipped, and a key listed twice
/// takes the next track with it (a playlist can hold a song twice).
fn in_order(tracks: Vec<SavedTrack>, keys: &[String]) -> Vec<SavedTrack> {
    let mut left: Vec<Option<SavedTrack>> = tracks.into_iter().map(Some).collect();
    keys.iter()
        .filter_map(|key| {
            left.iter_mut()
                .find(|slot| slot.as_ref().is_some_and(|track| &track.track_key == key))
                .and_then(Option::take)
        })
        .collect()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

fn to_message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    fn input(source: Option<MediaSource>, artwork: Option<&str>) -> TrackInput {
        TrackInput {
            explicit: false,
            title: "Feeling Good (Remastered)".into(),
            artist: Some("Nina Simone".into()),
            album: Some("I Put a Spell on You".into()),
            duration_ms: Some(170_000),
            artwork_url: artwork.map(String::from),
            source,
        }
    }

    fn url(url: &str) -> MediaSource {
        MediaSource::Url {
            url: url.into(),
            headers: BTreeMap::from([("Referer".into(), "https://archive.org".into())]),
        }
    }

    fn saved_track(key: &str, title: &str, artwork: Option<&str>) -> SavedTrack {
        SavedTrack {
            track_key: key.into(),
            title: title.into(),
            artist: Some("Nina Simone".into()),
            album: Some("Pastel Blues".into()),
            duration_ms: None,
            artwork_url: artwork.map(String::from),
            source: None,
            local: false,
            added_at: None,
            play_count: 0,
            explicit: false,
        }
    }

    #[test]
    fn songs_without_a_cover_show_the_one_found_elsewhere_with_the_list() {
        let mut tracks = vec![
            saved_track("nina simone|sinnerman", "Sinnerman", Some("own.jpg")),
            saved_track("nina simone|be my husband", "Be My Husband", None),
            // Renamed: found under the names it shows.
            saved_track("nina simone|old name", "Images", None),
            saved_track("nina simone|tell me more", "Tell Me More", None),
        ];
        let found = HashMap::from([
            ("nina simone|sinnerman".to_owned(), "other.jpg".to_owned()),
            (
                "nina simone|be my husband".to_owned(),
                "found.jpg".to_owned(),
            ),
            ("nina simone|images".to_owned(), "live.jpg".to_owned()),
        ]);
        with_found_covers(&mut tracks, &found, |url| format!("/cover/{url}"));
        let covers: Vec<Option<&str>> = tracks
            .iter()
            .map(|track| track.artwork_url.as_deref())
            .collect();
        assert_eq!(
            covers,
            [
                Some("own.jpg"),
                Some("/cover/found.jpg"),
                Some("/cover/live.jpg"),
                None
            ]
        );
    }

    #[test]
    fn a_library_song_plays_with_the_cover_its_row_showed() {
        let file = QueueItemInput {
            explicit: false,
            title: "Sinnerman".into(),
            artist: Some("Nina Simone".into()),
            album: Some("Pastel Blues".into()),
            duration_ms: None,
            artwork_url: None,
            media_kind: MediaKind::Audio,
            source: MediaSource::LocalFile {
                path: "/sdcard/Music/sinnerman.flac".into(),
            },
        };
        // The file has no picture; the row showed the saved copy's (or one found elsewhere).
        let row = saved_track("nina simone|sinnerman", "Sinnerman", Some("/cover/album"));
        let item = library_item(file.clone(), &row);
        assert_eq!(item.artwork_url.as_deref(), Some("/cover/album"));
        assert!(matches!(item.source, MediaSource::LocalFile { .. }));
        // Nothing anywhere: the file's own stays.
        let bare = saved_track("nina simone|sinnerman", "Sinnerman", None);
        let file_art = QueueItemInput {
            artwork_url: Some("/art/file.jpg".into()),
            ..file
        };
        assert_eq!(
            library_item(file_art, &bare).artwork_url.as_deref(),
            Some("/art/file.jpg")
        );
    }

    #[test]
    fn only_portable_sources_and_artwork_are_kept() {
        let kept = fields(input(
            Some(url("https://archive.org/x.mp3")),
            Some("https://coverartarchive.org/a.jpg"),
        ));
        assert_eq!(kept.track_key, "nina simone|feeling good");
        assert!(kept.source.unwrap().contains("archive.org/x.mp3"));
        assert_eq!(
            kept.artwork_url.as_deref(),
            Some("https://coverartarchive.org/a.jpg")
        );

        let youtube = fields(input(
            Some(MediaSource::YouTube {
                video_id: "abc".into(),
            }),
            None,
        ));
        assert!(youtube.source.unwrap().contains("abc"));

        // A lookup under other names is a source the user picked (M46.48); kept.
        let picked = MediaSource::Lookup {
            title: "Feeling Good".into(),
            artist: Some("Nina Simone".into()),
            album: None,
            duration_ms: None,
        };
        let kept = fields(input(Some(picked), None)).source.unwrap();
        assert!(kept.contains("lookup") && kept.contains("Feeling Good"));
        for source in [
            MediaSource::LocalFile {
                path: "/sdcard/Music/a.flac".into(),
            },
            // A lookup under the song's own names says nothing.
            MediaSource::Lookup {
                title: "Feeling Good (Remastered)".into(),
                artist: Some("Nina Simone".into()),
                album: None,
                duration_ms: None,
            },
            url("http://127.0.0.1:41000/stream/1"),
            url("file:///sdcard/a.mp3"),
        ] {
            assert_eq!(
                fields(input(Some(source.clone()), None)).source,
                None,
                "{source:?}"
            );
        }
        for artwork in [
            "http://127.0.0.1:40371/art/cover.png",
            "http://localhost:1/a.png",
            "http://[::1]:8/a.png",
            "data:image/png;base64,xx",
        ] {
            assert_eq!(
                fields(input(None, Some(artwork))).artwork_url,
                None,
                "{artwork}"
            );
        }
    }

    #[test]
    fn tables_play_in_the_order_they_show() {
        let song = |key: &str| SavedTrack {
            explicit: false,
            track_key: key.into(),
            title: key.into(),
            artist: None,
            album: None,
            duration_ms: None,
            artwork_url: None,
            source: None,
            local: false,
            added_at: None,
            play_count: 0,
        };
        let tracks = vec![song("a"), song("b"), song("a"), song("c")];
        let keys = |tracks: Vec<SavedTrack>| -> Vec<String> {
            tracks.into_iter().map(|track| track.track_key).collect()
        };
        // A key twice takes both copies; unknown keys are skipped; unlisted tracks are left out.
        assert_eq!(
            keys(in_order(
                tracks.clone(),
                &["c".into(), "a".into(), "x".into(), "a".into()]
            )),
            ["c", "a", "a"]
        );
        let dated = with_dates(tracks, vec![10, 20, 30, 40]);
        assert_eq!(dated[1].added_at, Some(20.0));
    }

    #[test]
    fn a_playlist_cover_takes_found_covers_for_songs_without_their_own() {
        let candidate = |title: &str, own: Option<&str>, found: Option<&str>| CoverCandidate {
            own: own.map(str::to_owned),
            found: found.map(str::to_owned),
            song: TrackQuery {
                title: title.to_owned(),
                artist: Some("Artist".into()),
                album: None,
                duration_ms: None,
            },
        };
        let (urls, songs) = mosaic(vec![
            candidate("one", Some("https://img/1"), None),
            // Without its own: the one found elsewhere.
            candidate("two", None, Some("https://found/2")),
            // Neither: the next song's.
            candidate("three", None, None),
            // The same picture once.
            candidate("four", Some("https://img/1"), None),
            // Its own first.
            candidate("five", Some("https://img/5"), Some("https://found/5")),
            candidate("six", Some("https://img/6"), None),
            candidate("seven", Some("https://img/7"), None),
        ]);
        assert_eq!(
            urls,
            [
                "https://img/1",
                "https://found/2",
                "https://img/5",
                "https://img/6"
            ]
        );
        let titles: Vec<&str> = songs.iter().map(|song| song.title.as_str()).collect();
        assert_eq!(titles, ["one", "two", "five", "six"]);
    }

    #[test]
    fn saved_tracks_without_a_source_play_through_the_resolver() {
        let track = SavedTrack {
            explicit: false,
            track_key: "a|b".into(),
            title: "B".into(),
            artist: Some("A".into()),
            album: None,
            duration_ms: Some(1000),
            artwork_url: None,
            source: None,
            local: false,
            added_at: None,
            play_count: 0,
        };
        let item = queue_item(track.clone());
        assert!(matches!(item.source, MediaSource::Lookup { ref title, .. } if title == "B"));

        let video = queue_item(SavedTrack {
            explicit: false,
            source: Some(MediaSource::YouTube {
                video_id: "v".into(),
            }),
            ..track
        });
        assert_eq!(video.media_kind, MediaKind::Video);
    }

    fn pick(source: Option<MediaSource>) -> OnlineTrack {
        OnlineTrack {
            external_id: Some("2".into()),
            title: "Song".into(),
            artist: Some("Artist".into()),
            album: Some("Album".into()),
            duration_ms: Some(200_000),
            artwork_url: Some("https://img.example/a.jpg".into()),
            source,
            explicit: false,
        }
    }

    /// A saved row as `play` queues it, reading its source the same way.
    #[test]
    fn explicit_keys_stay_once_and_newest_last() {
        let stored = vec!["a".to_owned(), "b".to_owned()];
        let list = with_explicit(stored, vec!["a".to_owned(), "c".to_owned(), "c".to_owned()]);
        assert_eq!(list, ["b", "a", "c"]);
        let many: Vec<String> = (0..EXPLICIT_SONGS_KEPT).map(|n| n.to_string()).collect();
        let list = with_explicit(many, vec!["new".to_owned()]);
        assert_eq!(list.len(), EXPLICIT_SONGS_KEPT);
        assert_eq!(list.first().map(String::as_str), Some("1"));
        assert_eq!(list.last().map(String::as_str), Some("new"));
    }

    fn played(row: &TrackFields) -> QueueItem {
        let input = queue_item(SavedTrack {
            explicit: false,
            track_key: row.track_key.clone(),
            title: row.title.clone(),
            artist: row.artist.clone(),
            album: row.album.clone(),
            duration_ms: row.duration_ms.map(|duration| duration as u32),
            artwork_url: row.artwork_url.clone(),
            source: row
                .source
                .as_deref()
                .and_then(|json| serde_json::from_str(json).ok())
                .and_then(saved_source),
            local: false,
            added_at: None,
            play_count: 0,
        });
        QueueItem {
            explicit: false,
            id: "q1".into(),
            title: input.title,
            artist: input.artist,
            album: input.album,
            duration_ms: input.duration_ms,
            artwork_url: input.artwork_url,
            media_kind: input.media_kind,
            source: input.source,
        }
    }

    #[tokio::test]
    async fn a_picked_source_is_what_the_song_plays() {
        use raygun_db::streams;

        let temp = tempfile::TempDir::new().unwrap();
        let db = raygun_db::Db::open(&temp.path().join("raygun.db"))
            .await
            .unwrap();
        // Imported from a screenshot with its names misread, and no source had it.
        let song = TrackInput {
            explicit: false,
            title: "Sogn".into(),
            artist: Some("Artst".into()),
            album: None,
            duration_ms: None,
            artwork_url: None,
            source: None,
        };
        let id = collections::create_playlist(&db, "Imported", 1)
            .await
            .unwrap();
        collections::add_to_playlist(&db, &id, &[fields(song.clone())], 2)
            .await
            .unwrap();
        collections::mark_unavailable(&db, &["artst|sogn".to_owned()], 3)
            .await
            .unwrap();
        // Played once: every match failed, and failures are kept out for a day.
        streams::mark_failed(&db, "artst|sogn", "dev.a/stream", "1", "Sogn", "404", 4)
            .await
            .unwrap();
        // Find a source: the preview played the pick under its own names.
        let previewed = r#"{"kind":"url","url":"https://b.example/2.mp3","headers":{}}"#;
        streams::mark_verified(
            &db,
            streams::Played {
                track_key: "artist|song",
                provider_id: "dev.b/stream",
                candidate_id: "2",
                title: "Song",
                artist: None,
                source_json: previewed,
                expires_at: None,
                bitrate_kbps: None,
            },
            5,
        )
        .await
        .unwrap();

        // Use this, for a source with no stream of its own (a catalogue's answer).
        let copies = collections::saved_refs(&db).await.unwrap();
        let source = assign_stream(&db, &copies, &song, &pick(None), Some("Tunes"))
            .await
            .unwrap();
        assert!(matches!(source, MediaSource::Lookup { ref title, .. } if title == "Song"));

        // Played again: it looks the pick's names up, and the resolver's first remembered
        // stream for them is what the preview played.
        let items = collections::playlist_items(&db, &id).await.unwrap();
        assert_eq!(items[0].track.album.as_deref(), Some("Album"));
        let item = played(&items[0].track);
        assert_eq!(
            item.title, "Sogn",
            "the names stay unless the details are taken"
        );
        let query = TrackQuery::for_item(&item);
        assert_eq!(query.title, "Song");
        let remembered = streams::candidates(&db, &raygun_resolver::track_key(&query))
            .await
            .unwrap();
        assert_eq!(remembered[0].source.as_deref(), Some(previewed));
        // Not unavailable any more; the old names' failures are forgotten, and their first
        // remembered stream is the preview's too.
        assert!(
            collections::unavailable(&db, &["artst|sogn".to_owned()])
                .await
                .unwrap()
                .is_empty()
        );
        let old = streams::candidates(&db, "artst|sogn").await.unwrap();
        assert_eq!(old[0].source.as_deref(), Some(previewed));
        assert!(old.iter().all(|row| row.failed_at.is_none()));

        // A source with a stream of its own: the song plays it directly, and the resolver
        // remembers it for the song's names.
        let stream = url("https://c.example/3.mp3");
        let source = assign_stream(
            &db,
            &copies,
            &song,
            &pick(Some(stream.clone())),
            Some("Indie Tracks"),
        )
        .await
        .unwrap();
        assert_eq!(source, stream);
        let item = played(&collections::playlist_items(&db, &id).await.unwrap()[0].track);
        assert_eq!(item.source, stream);
        assert_eq!(
            crate::resolution::Tracker::default().begin(
                1,
                &item,
                0.0,
                crate::resolution::Cause::Chosen
            ),
            crate::resolution::LoadPlan::Direct
        );
        let remembered = streams::candidates(&db, "artst|sogn").await.unwrap();
        assert!(remembered.iter().any(|row| {
            row.provider_id == "Indie Tracks" && row.verified_at == remembered[0].verified_at
        }));
    }

    #[tokio::test]
    async fn taking_a_found_sources_names_keeps_its_stream() {
        use raygun_db::streams;

        let temp = tempfile::TempDir::new().unwrap();
        let db = raygun_db::Db::open(&temp.path().join("raygun.db"))
            .await
            .unwrap();
        let song = TrackInput {
            explicit: false,
            title: "Feelin Good".into(),
            artist: Some("Nina".into()),
            album: None,
            duration_ms: None,
            artwork_url: None,
            source: None,
        };
        let id = collections::create_playlist(&db, "Mix", 1).await.unwrap();
        collections::add_to_playlist(&db, &id, &[fields(song.clone())], 2)
            .await
            .unwrap();
        // Raygun found the song on a stream source by itself.
        streams::mark_verified(
            &db,
            streams::Played {
                track_key: "nina|feelin good",
                provider_id: "dev.a/stream",
                candidate_id: "7",
                title: "Feeling Good",
                artist: Some("Nina Simone"),
                source_json: r#"{"kind":"url","url":"https://a.example/7.mp3","headers":{}}"#,
                expires_at: Some(99),
                bitrate_kbps: None,
            },
            3,
        )
        .await
        .unwrap();
        let copies = collections::saved_refs(&db).await.unwrap();
        // The song takes the source's title and artist: it's looked up by them from now on,
        // and what played it plays it under them.
        let details = SourceDetails {
            title: Some("Feeling Good".into()),
            artist: Some("Nina Simone".into()),
            ..SourceDetails::default()
        };
        carry_picks(&db, &song, &copies, &details).await;
        let found = streams::found_pick(&db, &["nina simone|feeling good".to_owned()])
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (found.provider_id.as_str(), found.candidate_id.as_str()),
            ("dev.a/stream", "7")
        );
        // Only the album or cover: the names, and so the picks, stay where they were.
        let before = streams::candidates(&db, "nina|feelin good").await.unwrap();
        carry_picks(
            &db,
            &song,
            &copies,
            &SourceDetails {
                album: Some("Pastel Blues".into()),
                ..SourceDetails::default()
            },
        )
        .await;
        assert_eq!(
            streams::candidates(&db, "nina|feelin good").await.unwrap(),
            before
        );
    }

    #[test]
    fn a_found_source_names_the_song_and_its_catalogue_adds_the_rest() {
        let catalogue = OnlineTrack {
            external_id: Some("ia:42".into()),
            title: "Feeling Good - 2006 Remaster".into(),
            artist: Some("Nina Simone & Orchestra".into()),
            album: Some("I Put a Spell on You".into()),
            duration_ms: Some(177_000),
            artwork_url: Some("https://archive.org/cover.jpg".into()),
            source: Some(url("https://archive.org/1.mp3")),
            explicit: false,
        };
        // The stream source's names win; album, cover and length come from its catalogue, and
        // its stream isn't taken (the resolver keeps that).
        let found = found_track(
            "Feeling Good".into(),
            Some("Nina Simone".into()),
            Some(catalogue.clone()),
        );
        assert_eq!(found.title, "Feeling Good");
        assert_eq!(found.artist.as_deref(), Some("Nina Simone"));
        assert_eq!(found.album.as_deref(), Some("I Put a Spell on You"));
        assert_eq!(found.duration_ms, Some(177_000));
        assert_eq!(found.artwork_url, catalogue.artwork_url);
        assert_eq!(found.source, None);
        // A stream source that named no artist: the catalogue's; no catalogue answer: names only.
        assert_eq!(
            found_track("Feeling Good".into(), None, Some(catalogue))
                .artist
                .as_deref(),
            Some("Nina Simone & Orchestra")
        );
        let bare = found_track("Feeling Good".into(), Some("Nina Simone".into()), None);
        assert_eq!((bare.album, bare.artwork_url), (None, None));
    }

    #[test]
    fn playlist_names_are_trimmed_and_required() {
        assert_eq!(playlist_name("  Mix  ").unwrap(), "Mix");
        assert!(playlist_name("   ").is_err());
        assert_eq!(
            playlist_name(&"x".repeat(300)).unwrap().len(),
            MAX_NAME_CHARS
        );
    }
}
