-- What's written about each document in the vault. The files are in R2, under the owner's id and the
-- document's, so an id only has to be unique to its owner.
CREATE TABLE documents (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    format TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '',
    size BIGINT NOT NULL,
    -- The SHA-256 of the file, in hex. One account keeps the same file once.
    hash TEXT NOT NULL,
    thumb BIGINT NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, hash)
);
