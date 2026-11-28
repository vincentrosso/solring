#!/usr/bin/python3
"""Forward matching texts from this Mac's Messages store to Beatrix.

Reads ~/Library/Messages/chat.db read-only every few seconds and posts each NEW incoming
message whose text contains one of the configured words. Config (address, words) lives in
~/.config/beatrix/textfwd.json; the last row handled is in textfwd.state beside it.
Run by launchd agent us.ndex.beatrix.textfwd. Needs Full Disk Access for the Python that runs it.
"""
import json, os, re, sqlite3, subprocess, sys, time, urllib.request

HOME = os.path.expanduser("~")
CONF = os.path.join(HOME, ".config/beatrix/textfwd.json")
STATE = os.path.join(HOME, ".config/beatrix/textfwd.state")
DB = os.path.join(HOME, "Library/Messages/chat.db")


def log(msg):
    print(time.strftime("[%Y-%m-%d %H:%M:%S]"), msg, flush=True)


def query(sql, args=()):
    con = sqlite3.connect("file:" + DB + "?mode=ro", uri=True, timeout=5)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


def rows(after):
    return query(
        "SELECT m.ROWID, COALESCE(m.text,''), COALESCE(h.id,'') FROM message m "
        "LEFT JOIN handle h ON h.ROWID = m.handle_id "
        "WHERE m.ROWID > ? AND m.is_from_me = 0 ORDER BY m.ROWID", (after,))


def post(url, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), method="POST",
                                 headers={"content-type": "application/json", "user-agent": "beatrix-textfwd/1"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.status


def announce(text):
    """Put the code on the clipboard and show a banner, so it can be pasted at once."""
    m = re.search(r"\b\d{4,8}\b", text)
    if not m:
        return
    try:
        subprocess.run(["/usr/bin/pbcopy"], input=m.group(0).encode(), timeout=5)
        subprocess.run(["/usr/bin/osascript", "-e",
                        f'display notification "Copied. Paste it." with title "Code {m.group(0)}" sound name "Glass"'], timeout=5)
    except Exception as e:
        log(f"announce failed: {e}")


def main():
    conf = json.load(open(CONF))
    words = [w.lower() for w in conf["match"]]
    try:
        last = int(open(STATE).read().strip())
    except Exception:
        last = query("SELECT COALESCE(MAX(ROWID),0) FROM message")[0][0]   # first run: start from now, no backlog
        open(STATE, "w").write(str(last))
    log(f"start: after row {last}, words {words}")
    while True:
        try:
            for rowid, text, who in rows(last):
                if any(w in text.lower() for w in words):
                    status = post(conf["url"], {"text": text, "sender": f"{conf.get('sender', 'Mac')} ({who})"})
                    log(f"row {rowid} from {who}: forwarded, http {status}")
                    announce(text)
                last = rowid
                open(STATE, "w").write(str(last))
        except Exception as e:            # a locked file or a network blip: say so and try again
            log(f"error: {type(e).__name__}: {e}")
            if "authorization denied" in str(e):   # no Full Disk Access yet: exit so launchd restarts us with fresh rights
                log("this Python needs Full Disk Access (System Settings > Privacy & Security)")
                time.sleep(15)
                return 1
            time.sleep(20)
        time.sleep(1.5)


if __name__ == "__main__":
    sys.exit(main())
