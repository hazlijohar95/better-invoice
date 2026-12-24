-- What a document says, and which invoice it goes with. SQLite runs this file too, in the tests.
ALTER TABLE documents ADD COLUMN day TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN party TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN amount TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN currency TEXT NOT NULL DEFAULT '';
-- The invoice's id. It may be one that's only in a browser, so it isn't a reference.
ALTER TABLE documents ADD COLUMN invoice TEXT NOT NULL DEFAULT '';
-- 1 once the document's text has been stored below, even if there was none in it.
ALTER TABLE documents ADD COLUMN read BIGINT NOT NULL DEFAULT 0;

-- The words in a document, to find it by. Apart from the rest, so that the list stays small.
CREATE TABLE document_texts (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (user_id, id),
    FOREIGN KEY (user_id, id) REFERENCES documents(user_id, id) ON DELETE CASCADE
);
