# Saving media from a website

In **Settings → Browse → Websites**, enable **Save videos, images and GIFs from pages**. Reopen the site after changing the setting.

| Platform | Choose a video | Choose an image or GIF |
| --- | --- | --- |
| Windows | Open **Videos** or **Videos and images**, or right-click the player and choose **Download video…**. | Choose **Images and GIFs** from the media menu or right-click the picture. Shift + right-click opens the site's menu. |
| Android | Open **Downloads** in the site toolbar and tap **Download** beside the video, or hold the player and slide to the download circle. | Open **Downloads → Images and GIFs** or **More → Download images and GIFs**, then tap **Download** beside the picture. |

On Android, hold one finger still on a video. A translucent download circle appears diagonally away from your finger. Slide onto it and lift to see the download choices. Lift elsewhere to dismiss the circle. You can also use **Downloads** when the player handles its own gestures.

In the Android browser, open **⋮ → Browser settings** to switch **Slide to download videos** on or off for all sites. The same controls are in **Settings → Browse → Websites**. On Windows, choose **Page → Show Download video on right-click** in a site window or use **Settings → Browse → Websites**. Turning off a shortcut leaves the toolbar's media list available.

Start playback first if the page loads a video only when it plays. The current video is listed first. The menu follows visible images as you scroll. It can show up to 24 pictures at once and skips small icons and duplicates.

## Choosing how to save a video

- **Quality and format** saves a direct file or a supported HLS or DASH stream. Raygun can also copy a whole file held by the page and join verified picture and sound tracks. A direct save generally gives the best quality.
- **Download from YouTube** on Windows uses the current single-video link, including Shorts. **Find video by page link** tries another public site's player page. The folder prompt shows the page address. These options use [yt-dlp](https://github.com/yt-dlp/yt-dlp#video-selection), which Raygun obtains on first use if necessary. The helper receives no browser cookies. A page with multiple videos may yield its first video. An embedded player may have its own page address.
- **Record playback** saves the selected player's output in real time when the browser supports it. Choose **From start** or **From here** and a destination. Keep the site open and avoid seeking or switching clips. Live players can only record from the current position. Recording uses the player alone, without microphone or screen capture. On Android, muted playback defaults to **Video only**. **Turn on player sound** temporarily unmutes the player. Tap Play on the video if prompted.

For a loop, Raygun tries to capture one pass. To finish early, use **Recording → Stop and save** on Windows or **Downloads → Stop and save** inside the Android browser. **Discard recording** removes the unfinished copy. The browser chooses MP4 or WebM. Recording may lose quality, and audio timing can vary by device. Files supplied directly by the player, including recordings, are limited to 8 GiB on Windows and 4 GiB on Android.

Some sites prevent saving, require sign-in, or use players the browser cannot capture. Protected playback is excluded. Save only media you're allowed to keep.

## Pictures and saved files

Raygun saves the encoded resource selected by the page, including responsive images, Blob URLs, inline images and single background pictures used in galleries. GIF animation and transparency are preserved. A looping video stays a video. The saved file extension follows the detected image format.

**Downloads → Files** shows saved files. **Redownload** makes another copy of an available link. For a temporary file or recording, use **Go to page** and choose the media again. **Clear all** removes completed, failed and cancelled entries and keeps active downloads and files on disk.

## Clear data for one website

In **Browse** or **Library**, open **⋮** beside a saved website and choose **Clear site data**. Select any combination, then choose **Clear selected**. Raygun closes that site and keeps it on your list.

- **Cookies, site data and cache** signs you out and clears site storage. A saved download that used a login may require opening the page and signing in again before downloading another copy.
- **Browsing history and tabs** forgets the last page and open and recently closed tabs.
- **Bookmarks** removes the bookmarks saved under this site.
- **Site preferences** resets ad blocking, script switches, tab retention and download preferences.

**Remove** clears all four categories and removes the site from your list and Quick access. Both actions preserve downloads and their history.

Sites saved in older versions can share browser data across pages on the same domain. On shared profiles Raygun clears the data the browser associates with the site. Some third-party or browser-wide cache entries can remain. Older Android devices may need an Android System WebView update for per-site clearing.
