-- Apps that people connected to their account, such as an AI. SQLite runs this file too, in the tests.
CREATE TABLE connections (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Its OAuth client id.
    client TEXT NOT NULL,
    name TEXT NOT NULL,
    -- The site that has the access, or '' for a program on the person's own computer.
    site TEXT NOT NULL,
    access TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    used_at BIGINT
);
CREATE INDEX connections_by_user ON connections(user_id, created_at);
-- What an app shows for a connection. Only hashes are stored.
CREATE TABLE connection_tokens (
    hash TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    -- 'code' is traded once for the other two, 'access' is shown with each request, and 'refresh' is
    -- traded for new ones.
    kind TEXT NOT NULL,
    ends_at BIGINT NOT NULL,
    -- When it was traded. It's kept a while after, to notice when a copy is used.
    spent_at BIGINT,
    -- Of a code: where it was sent, and the hash of the secret that only the app knows.
    redirect TEXT NOT NULL DEFAULT '',
    challenge TEXT NOT NULL DEFAULT ''
);
CREATE INDEX connection_tokens_by_connection ON connection_tokens(connection_id);
CREATE INDEX connection_tokens_by_end ON connection_tokens(ends_at);
