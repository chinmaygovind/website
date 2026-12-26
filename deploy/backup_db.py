#!/usr/bin/env python3
"""Stream a consistent copy of the live database, without staging it on disk.

    backup_db.py --stdout             a .tar.zst on stdout
    backup_db.py --bucket NAME        upload it to s3://NAME/db/cgovind-<UTC time>.tar.zst

The box has less free disk than the database is big, so nothing is written
locally. What makes a plain file copy safe is the read transaction held open for
the length of it: while it is open the WAL cannot be reset, so every page a
checkpoint might write into the main file mid-copy is also in the WAL. tar reads
the main file first and the WAL second, and opening the pair replays the WAL.

Restore: tar --zstd -xf FILE, then open cgovind.db with sqlite (keep the -wal
file beside it). Old copies are expired by the bucket's lifecycle rule.
"""
import argparse
import datetime
import os
import sqlite3
import subprocess
import sys

DB = os.environ.get("BACKUP_DB", "/home/ubuntu/data/cgovind.db")


def stream(out):
    """Write the .tar.zst to the file object `out`, raising if any part fails."""
    # Nothing else in this process may open DB: closing a second descriptor on
    # it would drop the POSIX lock this connection is holding.
    hold = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, isolation_level=None)
    hold.execute("BEGIN")
    if hold.execute("PRAGMA journal_mode").fetchone()[0] != "wal":
        raise SystemExit("not in WAL mode, a file copy would not be consistent")
    hold.execute("SELECT count(*) FROM sqlite_master").fetchone()
    folder, name = os.path.split(DB)
    tar = subprocess.Popen(["tar", "-C", folder, "-cf", "-", name, name + "-wal"],
                           stdout=subprocess.PIPE)
    zst = subprocess.Popen(["zstd", "-3", "-T1", "-q", "-c"],
                           stdin=tar.stdout, stdout=subprocess.PIPE)
    tar.stdout.close()
    try:
        out(zst.stdout)
        # tar exits 1 for "file changed as we read it", which is expected here.
        if zst.wait() != 0 or tar.wait() not in (0, 1):
            raise SystemExit(f"stream failed: tar {tar.returncode}, zstd {zst.returncode}")
    finally:
        zst.stdout.close()
        hold.close()


def to_stdout(src):
    while chunk := src.read(1 << 20):
        sys.stdout.buffer.write(chunk)
    sys.stdout.buffer.flush()


def main():
    p = argparse.ArgumentParser()
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--stdout", action="store_true")
    g.add_argument("--bucket")
    a = p.parse_args()
    if a.stdout:
        return stream(to_stdout)

    import boto3
    from boto3.s3.transfer import TransferConfig
    s3 = boto3.client("s3", region_name="us-east-1")
    key = f"db/cgovind-{datetime.datetime.now(datetime.timezone.utc):%Y%m%dT%H%M%SZ}.tar.zst"
    cfg = TransferConfig(multipart_chunksize=16 << 20, max_concurrency=1, use_threads=False)
    # A failed stream must not replace a good copy, so it lands on a temporary
    # key and is only copied to its dated name once tar and zstd exited cleanly.
    tmp = "partial/latest"
    stream(lambda src: s3.upload_fileobj(src, a.bucket, tmp, Config=cfg))
    s3.copy({"Bucket": a.bucket, "Key": tmp}, a.bucket, key)
    size = s3.head_object(Bucket=a.bucket, Key=key)["ContentLength"]
    print(f"s3://{a.bucket}/{key} {size} bytes")


if __name__ == "__main__":
    main()
