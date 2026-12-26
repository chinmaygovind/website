#!/usr/bin/env python3
"""Tell Chinmay the database backup failed: an email, and a site chat DM.

Run by backup-db-alert.service (OnFailure= of backup-db.service) with the
website's .env, for SMTP, and /etc/default/backup-db, for ALERT_EMAIL. The two
are independent: a full disk stops the DM and must not stop the email.

The DM is a plain insert, so it shows as unread on the next page load rather
than popping up live. Email is the prompt one.
"""
import datetime
import os
import sqlite3
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

DB = os.environ.get("BACKUP_DB", "/home/ubuntu/data/cgovind.db")
OWNER, BOT = "chinmay", "bot:chin_bot"


def dm(db, text):
    c = sqlite3.connect(f"file:{db}?mode=rw", uri=True, timeout=15)
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")
    with c:
        ids = dict(c.execute("SELECT username, id FROM users WHERE username IN (?,?)", (OWNER, BOT)))
        me, bot = ids[OWNER], ids[BOT]
        key = "%d:%d" % (min(me, bot), max(me, bot))
        c.execute("INSERT OR IGNORE INTO chat_conversations"
                  " (is_group, dm_key, created_by, created_at, last_message_at)"
                  " VALUES (0,?,?,?,?)", (key, bot, now, now))
        cid = c.execute("SELECT id FROM chat_conversations WHERE dm_key=?", (key,)).fetchone()[0]
        c.executemany("INSERT OR IGNORE INTO chat_members"
                      " (conversation_id, user_id, joined_at, last_read_id) VALUES (?,?,?,0)",
                      [(cid, me, now), (cid, bot, now)])
        mid = c.execute("INSERT INTO chat_messages (conversation_id, sender_id, kind, body, created_at)"
                        " VALUES (?,?,'text',?,?)", (cid, bot, text, now)).lastrowid
        c.execute("UPDATE chat_conversations SET last_message_at=? WHERE id=?", (now, cid))
        c.execute("UPDATE chat_members SET last_read_id=? WHERE conversation_id=? AND user_id=?",
                  (mid, cid, bot))
    c.close()


def email(text):
    from accounts import mail
    if not os.environ.get("SMTP_HOST"):
        raise RuntimeError("no SMTP_HOST, nothing was sent")
    log = subprocess.run(["journalctl", "-u", "backup-db", "-n", "25", "--no-pager", "-o", "cat"],
                         capture_output=True, text=True).stdout
    if not mail.send(os.environ["ALERT_EMAIL"], "cgovind.com: " + text.split(".")[0],
                     f"{text}\n\nThe end of its log:\n\n{log}"):
        raise RuntimeError("the mail server refused it")


def main():
    text = ("TEST, ignore this. This is what a failed backup looks like." if "--test" in sys.argv
            else "Database backup failed. The last good copy is still in S3.")
    failed = 0
    for name, send in (("email", lambda: email(text)), ("chat", lambda: dm(DB, text))):
        try:
            send()
            print(name, "sent")
        except Exception as exc:                         # noqa: BLE001
            failed = 1
            print(name, "FAILED:", repr(exc), file=sys.stderr)
    return failed


if __name__ == "__main__":
    sys.exit(main())
