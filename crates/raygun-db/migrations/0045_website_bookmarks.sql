-- Bookmarks of the built-in browser (M46.59), per site: the address and the name shown. Stamped
-- like `website`; one live row per site and address.
CREATE TABLE website_bookmark (
    id             TEXT PRIMARY KEY NOT NULL,
    site_id        TEXT NOT NULL,
    url            TEXT NOT NULL,
    title          TEXT NOT NULL,
    position       INTEGER NOT NULL,
    added_at       INTEGER NOT NULL,
    updated_at_hlc INTEGER NOT NULL,
    origin_device  TEXT NOT NULL,
    deleted        INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE UNIQUE INDEX website_bookmark_address ON website_bookmark (site_id, url) WHERE deleted = 0;
