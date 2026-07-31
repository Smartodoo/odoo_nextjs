"""content_json -> draft_json/published_json.

Runs after the ORM created the new columns. Seeds BOTH copies from the
legacy column (an editor opening a legacy page must not face an empty
canvas), marks published rows as version 1, then drops the legacy column.
Idempotent: guarded by a column-exists check.
"""


def migrate(cr, version):
    cr.execute(
        "SELECT 1 FROM information_schema.columns"
        " WHERE table_name = 'website_api_block_page'"
        " AND column_name = 'content_json'")
    if not cr.fetchone():
        return
    cr.execute("""
        UPDATE website_api_block_page
           SET published_json = COALESCE(published_json, content_json),
               draft_json = COALESCE(draft_json, content_json)
         WHERE content_json IS NOT NULL
    """)
    # Only rows that actually carry published content get version 1. A
    # published-but-empty legacy row keeps version 0, so the number never
    # claims a publish that never happened.
    cr.execute("""
        UPDATE website_api_block_page
           SET published_version = 1
         WHERE is_published AND published_version = 0
           AND published_json IS NOT NULL
    """)
    cr.execute("ALTER TABLE website_api_block_page DROP COLUMN content_json")
