-- Agents that ask to be let in with a code, until the account's owner answers. SQLite runs this file
-- too, in the tests. One that's let in becomes a connection, whose tokens have two more kinds: 'claim' is
-- traded once for the others, and 'assertion' gets a new 'access' each time.
CREATE TABLE claims (
    -- Of the token that the agent keeps. Only hashes are stored.
    hash TEXT PRIMARY KEY,
    id TEXT NOT NULL,
    -- Who it asks. Nobody else can let it in.
    email TEXT NOT NULL,
    -- Of the token in the link for its owner, and of the code they type there.
    link_hash TEXT NOT NULL UNIQUE,
    code_hash TEXT NOT NULL,
    code_ends_at BIGINT NOT NULL,
    -- How often a code was typed.
    tries BIGINT NOT NULL DEFAULT 0,
    -- When the agent last asked whether it's in.
    polled_at BIGINT NOT NULL DEFAULT 0,
    ends_at BIGINT NOT NULL
);
CREATE INDEX claims_by_end ON claims(ends_at);
