/*
  pages — a whole table from Supabase's REST API. It hands out at most 1,000 rows at a time and says nothing about the
  rest, so past 1,000 shows a plain read quietly loses some (2026-12-24: 942 shows, and a new year rolls in about 400).
  board.mjs and lib/board-api.mjs read every table through this.
*/
export const PAGE = 1000;

/**
 * Every row of `table`, in id order. Each page starts after the last id of the one before (not "skip 1,000"), so a show
 * added or removed while it reads never hides another one. The server says how many rows are left with every page; the
 * read ends when a page holds all of them, and throws when it has fewer than the most the server ever said there were.
 * get(pathAndQuery, headers) makes one GET and answers { data, range }, range being the Content-Range header.
 */
export async function readAll(get, table, query = 'select=id,data') {
  const rows = [];
  let total = 0;
  for (let after = ''; ;) {
    const { data, range } = await get(`${table}?${query}&order=id&limit=${PAGE}${after}`, { Prefer: 'count=exact' });
    const said = /\/(\d+)$/.exec(range || ''), left = said ? +said[1] : -1;
    if (left < 0) throw new Error(`${table}: the board did not say how many rows it has, so a list cut short could not be told from a whole one. Nothing was used`);
    total = Math.max(total, rows.length + left);
    rows.push(...data);
    if (data.length && data.length < left) { after = `&id=gt.${encodeURIComponent(data[data.length - 1].id)}`; continue; }
    if (rows.length < total) throw new Error(`${table}: the board has ${total} rows and only ${rows.length} came back. Nothing was used`);
    return rows;
  }
}
