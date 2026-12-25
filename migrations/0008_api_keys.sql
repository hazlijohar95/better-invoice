-- Keys that let a program use an account's API without a browser. SQLite runs this file too, in the tests.
CREATE TABLE api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Of the whole key, which is shown once and stored nowhere.
    hash TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    access TEXT NOT NULL,
    -- Its last characters, to tell it from others.
    hint TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    used_at BIGINT
);
CREATE INDEX api_keys_by_user ON api_keys(user_id, created_at);
