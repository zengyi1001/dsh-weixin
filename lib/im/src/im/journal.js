import { DatabaseSync } from 'node:sqlite';
import { closeSync, mkdirSync, openSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
const retained = 2048;
function classify(m) {
    const items = m.item_list ?? [];
    const text = items.length === 1 && items[0]?.type === 1 && !items[0].ref_msg ? items[0].text_item?.text?.trim() : '';
    if (text && /^\/[A-Za-z0-9][A-Za-z0-9_.-]*(?=$|\s)/.test(text))
        return 'command';
    if (items.some((i) => i.type === 3))
        return 'voice';
    if (items.some((i) => i.type === 2 || i.type === 4 || i.type === 5))
        return 'attachment';
    return 'normal';
}
/** One owner per database. Freeze membership before I/O so retries use the same IM event key. */
export class Journal {
    owner;
    retentionMs;
    db;
    constructor(path, owner, bot, cursor = '', retentionMs = 30 * 86400000, legacyReplies = []) {
        this.owner = owner;
        this.retentionMs = retentionMs;
        if (path !== ':memory:') {
            mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
            closeSync(openSync(path, 'a', 0o600));
            chmodSync(path, 0o600);
        }
        this.db = new DatabaseSync(path);
        try {
            this.db.exec(`
        PRAGMA synchronous=FULL;
        PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS checkpoint (singleton INTEGER PRIMARY KEY CHECK(singleton=1), owner TEXT, bot TEXT, cursor TEXT, burst INTEGER);
        CREATE TABLE IF NOT EXISTS inbox (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, payload TEXT, kind TEXT, arrived INTEGER, groupId TEXT, burst INTEGER, state TEXT);
        CREATE TABLE IF NOT EXISTS resources (id TEXT PRIMARY KEY, size INTEGER, mime TEXT, expiresAt INTEGER, digest TEXT);
        CREATE TABLE IF NOT EXISTS replies (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, token TEXT);
        CREATE INDEX IF NOT EXISTS queued ON inbox(state,seq);
      `);
            this.db.prepare('INSERT OR IGNORE INTO checkpoint VALUES(1,?,?,?,0)').run(owner, bot, cursor);
            if (!this.db.prepare('SELECT 1 FROM checkpoint WHERE owner=? AND bot=?').get(owner, bot))
                throw new Error('微信收件记录与账号不匹配');
            if (!this.db
                .prepare('PRAGMA table_info(replies)')
                .all()
                .some((col) => col.name === 'expiresAt')) {
                this.transaction(() => {
                    this.db.exec('ALTER TABLE replies ADD COLUMN expiresAt INTEGER');
                    const expiry = Date.now() + this.retentionMs;
                    this.db.prepare('UPDATE replies SET expiresAt=?').run(expiry);
                    const legacy = this.db.prepare('INSERT OR IGNORE INTO replies(seq,id,token,expiresAt) VALUES(?,?,?,?)');
                    legacyReplies.forEach(([id, token], index) => legacy.run(index - legacyReplies.length, id, token, expiry));
                });
            }
            this.db.exec('CREATE INDEX IF NOT EXISTS reply_expiry ON replies(expiresAt)');
            this.db.prepare('DELETE FROM replies WHERE expiresAt<=?').run(Date.now());
            // Legacy waiting events were already handed off to DSH.
            this.db.exec("UPDATE inbox SET state='done', payload=NULL WHERE state IN ('waiting','interrupted'); UPDATE inbox SET kind='command' WHERE kind='control';");
        }
        catch (err) {
            this.db.close();
            throw err;
        }
    }
    close() {
        this.db.close();
    }
    transaction(action) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const result = action();
            this.db.exec('COMMIT');
            return result;
        }
        catch (err) {
            this.db.exec('ROLLBACK');
            throw err;
        }
    }
    resources() {
        return this.db.prepare('SELECT * FROM resources').all();
    }
    storeResource(entry) {
        this.db
            .prepare('INSERT INTO resources VALUES(?,?,?,?,?)')
            .run(entry.id, entry.size, entry.mime, entry.expiresAt, entry.digest);
    }
    removeResource(id) {
        this.db.prepare('DELETE FROM resources WHERE id=?').run(id);
    }
    replyToken(id) {
        const row = id === undefined
            ? this.db
                .prepare('SELECT token FROM replies WHERE expiresAt>? ORDER BY seq DESC LIMIT 1')
                .get(Date.now())
            : this.db.prepare('SELECT token FROM replies WHERE id=? AND expiresAt>?').get(id, Date.now());
        return row?.token;
    }
    get cursor() {
        return this.db.prepare('SELECT cursor FROM checkpoint').get().cursor;
    }
    get count() {
        return Number(this.db.prepare("SELECT count(*) AS n FROM inbox WHERE state='queued'").get().n);
    }
    /** Messages that can be downloaded before delivery freezes a batch. */
    pending(limit = 9) {
        return this.db
            .prepare("SELECT payload FROM inbox WHERE state='queued' AND groupId IS NULL ORDER BY seq LIMIT ?")
            .all(Math.max(0, limit)).map((r) => JSON.parse(r.payload));
    }
    accept(messages, cursor, now = Date.now()) {
        const inserted = [];
        if (!messages.length && (cursor === undefined || cursor === this.cursor))
            return inserted;
        this.transaction(() => {
            const insert = this.db.prepare("INSERT OR IGNORE INTO inbox(id,payload,kind,arrived,burst,state) VALUES(?,?,?,?,?,'queued')");
            for (const m of messages) {
                if (m.group_id ||
                    m.from_user_id !== this.owner ||
                    (m.message_type !== undefined && m.message_type !== 1) ||
                    !m.context_token)
                    continue;
                const id = String(m.message_id || m.client_id || '');
                if (!id || id.includes('|'))
                    continue;
                const kind = classify(m);
                const data = JSON.stringify({ ...m, message_id: id, create_time_ms: m.create_time_ms || now });
                if (!insert.run(id, data, kind, now, 0).changes)
                    continue;
                inserted.push(JSON.parse(data));
            }
            this.db.prepare('UPDATE checkpoint SET cursor=?').run(cursor ?? this.cursor);
        });
        return inserted;
    }
    /** Return the remaining quiet period or propose a FIFO prefix for size checking. */
    take(windowMs, now = Date.now(), options = {}) {
        const attachmentDebounceMs = options.attachmentDebounceMs ?? 6000;
        const voiceDebounceMs = options.voiceDebounceMs ?? 3000;
        const maxDebounceMs = options.maxDebounceMs ?? 15000;
        const quietMs = (kind) => {
            if (!windowMs || kind === 'command')
                return 0;
            if (kind === 'voice')
                return voiceDebounceMs;
            if (kind === 'attachment' || kind === 'image')
                return attachmentDebounceMs;
            return windowMs;
        };
        const rows = this.db
            .prepare("SELECT * FROM inbox WHERE state='queued' ORDER BY seq LIMIT 32")
            .all();
        const first = rows[0];
        if (!first)
            return;
        const selected = [];
        let standalone = false, media = 0;
        for (const row of rows) {
            if (first.groupId) {
                if (row.groupId !== first.groupId)
                    break;
            }
            else {
                if (row.groupId || (selected.length && (!windowMs || first.kind === 'command')))
                    break;
                if (selected.length && row.kind === 'command')
                    break;
                if (selected.length) {
                    const prev = selected.at(-1);
                    // Keep legacy batch boundaries for messages queued before the FIFO migration.
                    if (row.burst !== first.burst || row.arrived - first.arrived >= maxDebounceMs)
                        break;
                    if (row.arrived - prev.arrived >= quietMs(prev.kind))
                        break;
                }
                const items = JSON.parse(row.payload).item_list ?? [];
                // Inspect payloads as well as kind so pending rows from older releases are covered.
                standalone = items.some((item) => !!item.ref_msg);
                if (standalone && selected.length)
                    break;
                media += items.filter((i) => i.type !== 1 || (i.ref_msg?.message_item?.type && i.ref_msg.message_item.type !== 1)).length;
                if (selected.length && media > 9)
                    break;
            }
            selected.push(row);
            if (standalone)
                break;
        }
        const last = selected.at(-1);
        const debounce = quietMs(last.kind);
        if (!standalone &&
            !first.groupId &&
            debounce > 0 &&
            selected.length === rows.length &&
            selected.length < 32 &&
            media < 9) {
            const delay = Math.min(last.arrived + debounce, first.arrived + maxDebounceMs) - now;
            if (delay > 0)
                return delay;
        }
        return {
            id: last.id,
            originals: selected.map((r) => JSON.parse(r.payload)),
            frozen: !!first.groupId,
        };
    }
    /** Persist the exact prefix before the first receive call. Never resize a replay. */
    freeze(batch) {
        if (batch.frozen) {
            // A stalled replay can outlive the original reply retention window.
            if (!this.replyToken(batch.id))
                this.db
                    .prepare('INSERT OR REPLACE INTO replies(id,token,expiresAt) VALUES(?,?,?)')
                    .run(batch.id, batch.originals.at(-1).context_token, Date.now() + this.retentionMs);
            return;
        }
        this.transaction(() => {
            const freeze = this.db.prepare("UPDATE inbox SET groupId=? WHERE id=? AND state='queued' AND groupId IS NULL");
            for (const row of batch.originals) {
                if (!freeze.run(batch.id, row.message_id).changes)
                    throw new Error('微信消息批次已变更');
            }
            const now = Date.now();
            this.db.prepare('DELETE FROM replies WHERE expiresAt<=?').run(now);
            this.db
                .prepare('INSERT OR REPLACE INTO replies(id,token,expiresAt) VALUES(?,?,?)')
                .run(batch.id, batch.originals.at(-1).context_token, now + this.retentionMs);
        });
    }
    /** DSH owns the durable event now. Never replay admitted work, even if the host restarts mid-turn. */
    admitted(id) {
        this.transaction(() => {
            this.db.prepare("UPDATE inbox SET payload=NULL,state='done' WHERE groupId=?").run(id);
            this.db.exec(`DELETE FROM inbox WHERE state IN ('done','interrupted') AND seq <= (SELECT seq FROM inbox ORDER BY seq DESC LIMIT 1 OFFSET ${retained})`);
        });
    }
}
