import os
from supabase import create_client

_client = None


def sb():
    global _client
    if _client is None:
        _client = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_KEY"])
    return _client


def all_rows(table, cols, apply=None, page=1000):
    """Fetch every row (Supabase returns max 1000 per request)."""
    out, start = [], 0
    while True:
        q = sb().table(table).select(cols)
        if apply:
            q = apply(q)
        rows = q.order("id").range(start, start + page - 1).execute().data
        out += rows
        if len(rows) < page:
            return out
        start += page


def by_ids(table, cols, ids, chunk=100):
    out = []
    for i in range(0, len(ids), chunk):
        out += sb().table(table).select(cols).in_("id", ids[i : i + chunk]).execute().data
    return out
