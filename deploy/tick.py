#!/usr/bin/python3
"""
launchd entry point for the RSD Show Shift Board's daily tick on the Mac mini.

    /usr/bin/python3 deploy/tick.py            # the real run (what launchd calls)
    /usr/bin/python3 deploy/tick.py --dry      # decide and print; send nothing, pull nothing
    /usr/bin/python3 deploy/tick.py --status   # is it paused, configured, loaded; last run
    ... --date 2027-01-08                      # pretend today is that day (with --dry, for testing)

WHAT IT DOES (stage 1: decide and notify, nothing else)
-------------------------------------------------------
  1. PAUSED file in the repo root -> log one line, exit 0. That file is the kill switch.
  2. git pull --ff-only when the tree is clean (the mini holds no unique code). A dirty tree or a
     failed pull -> Slack alert naming the repo and the reason, then carry on: stale, not fatal.
  2b. The roster (Alan, 2026-10-21: "make that automatic"): pull ~/automations/rsd-rep-master-list (ff-only, never over
     local edits), then node scripts/board.mjs roster sync --apply. Someone who left moves from settings.roster to
     settings.former, someone new is added; one FYI line in #rsd-board when it changed. A refusal or a failure is an
     alert in #rsd-alerts and the tick carries on: loud, not fatal (scripts/lib/roster-sync.mjs). ROSTER-PAUSED in the
     repo root stops this step alone.
  3. node scripts/board.mjs tick --json   -> which routines are due today. Deterministic.
  4. Nothing due -> one log line, exit 0. No Claude, no messages.
  5. Something due -> one notice to Alan naming the routine and the sentence to say in the Claude
     desktop app. Since 2026-10-07 (Alan: channels, not texts to him) that is one message in
     #rsd-board that names him (slackroom route rsd.board). Until that route is live, and whenever
     Slack cannot take it, it is what it always was: one post in the alert channel and one iMessage
     to Alan, so a due routine is never left unseen. It does NOT run the routine: the routines lean on account
     skills (event-check, vectorconnect-booking-request, vectorconnect-event-export, humanizer)
     that a headless `claude -p` on this mini cannot see (verified 2026-09-19). Unattended runs
     are stage 2 in docs/ROADMAP.md, after those skills are vendored into this repo.
     A routine the tick marks "auto" runs itself somewhere else and is only logged here: the
     booking sweep (rsd-shift-picking com.rsd.bookingsweep, 07:30 two days after a meeting, since
     2026-09-23) texts Alan its own preview, so a second "go run it" notice would be wrong. The show
     research's first pass (35-21 days before a meeting) and final check (10-1 days before) are logged
     in words ("first pass", "final check") since 2026-12-08: the research drop starts them.
  6. Any failure -> Slack alert with the reason and the log path, exit 1. Never silent. That includes
     an exception nobody planned for: main() catches it, names the function and line, alerts the same.
     Alerts go to #rsd-alerts through slackroom (route rsd.alerts), which itself falls back to the
     mini's shared alert webhook; without slackroom, to that webhook directly, as before.

WHY PYTHON
----------
On this mini the only identity allowed to control Messages.app is /usr/bin/python3
(~/ai-system/claude/shared/messages-tcc.md). This process sends the one iMessage itself (the
fallback notice since 2026-10-07), with the account resolved inline. It never texts a rep: the only recipient it knows is
BOARD_ALAN_IMESSAGE from ~/.rsd/board.env. No business logic lives here.

Python 3.9 (Xcode Command Line Tools) is enough. No dependencies.
"""
import json
import os
import socket
import subprocess
import sys
import time
import traceback
import urllib.request

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
LOG = os.path.join(REPO, "logs", "tick.log")
ENV_FILE = os.path.expanduser("~/.rsd/board.env")
NODE = "/usr/local/bin/node"            # the node identity every launchd job on the mini uses
LABEL = "com.allinalan.rsd-board-tick"
BOARD_URL = "https://allinalan.github.io/rsd-show-shift-board/"
MINI = "Alans-Mac-mini"
SLACKROOM = os.path.join(os.path.expanduser("~"), "ai-system", "lib", "slackroom")
MASTER = os.environ.get("BOARD_MASTER_REPO") or os.path.join(os.path.expanduser("~"), "automations", "rsd-rep-master-list")

# what Alan says in the Claude desktop app (opened on this repo) to run each routine by hand
SAY = {
    "booking-sweep": "run the board booking sweep",
    "event-check": "run the board event check",
    "handover-preview": "preview the Jan-May handover for the board",
}
# the show research's two runs (2026-12-08), in words for the log. The research drop starts them (rsd-shift-picking);
# the tick only shows they are due, so they are "auto": logged, never a notice
RESEARCH = {
    "first-pass": "first pass",
    "final-check": "final check",
}
# routines whose notice is not "open Claude on this repo and say ..."
LINE = {
    "freshmen-roster": "New freshmen: send Claude this season's training sign-in sheet link (any session), so they get added to the roster",
}

DRY = "--dry" in sys.argv


def log(msg):
    line = time.strftime("[%Y-%m-%d %H:%M:%S] ") + msg
    if DRY or "--status" in sys.argv:
        print(line)
        return
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, "a") as f:
        f.write(line + "\n")


def read_env():
    """~/.rsd/board.env as a dict. Values are never logged."""
    env = {}
    try:
        with open(ENV_FILE) as f:
            for raw in f:
                if "=" in raw and not raw.lstrip().startswith("#"):
                    k, v = raw.split("=", 1)
                    env[k.strip()] = v.strip().strip("\"'")
    except FileNotFoundError:
        pass
    return env


def room():
    """slackroom, the mini's one way to post to Slack by route (~/ai-system/lib/slackroom), or None
    when it is not there: then everything goes the way it went before 2026-10-07."""
    try:
        if not os.path.isfile(os.path.join(SLACKROOM, "slackroom.py")):
            return None
        if SLACKROOM not in sys.path:
            sys.path.insert(0, SLACKROOM)
        import slackroom
        return slackroom
    except Exception as e:  # noqa: BLE001  (a broken slackroom must never take the tick down)
        log("slackroom could not be loaded (%s); using the shared webhook" % str(e)[:120])
        return None


def board_notice(text):
    """The due list in #rsd-board, naming Alan so his phone buzzes (slackroom route rsd.board).
    True only when it was posted THERE. False = the route is not live yet, slackroom is missing, or
    Slack refused it: the caller then notifies the old way (the alert channel and an iMessage)."""
    r = room()
    try:
        if not r or not r.live("rsd.board"):
            return False
        if DRY:
            print("WOULD POST IN #rsd-board:\n  " + text.replace("\n", "\n  "))
            return True
        res = r.post("rsd.board", text, mention=True, fallback=False)
        if res.get("ok"):
            log("due list posted in #rsd-board")
            return True
        log("SLACK FAILED (#rsd-board: %s); notifying the old way" % str(res.get("error"))[:160])
    except Exception as e:  # noqa: BLE001
        log("SLACK FAILED (#rsd-board: %s); notifying the old way" % str(e)[:160])
    return False


def slack(text):
    """One alert: #rsd-alerts through slackroom (route rsd.alerts), which itself falls back to the
    mini's shared alert webhook while that route is not live or Slack refuses it. Without slackroom,
    that webhook directly, as before 2026-10-07. Returns True only when Slack took it."""
    if DRY:
        print("WOULD POST TO SLACK:\n  " + text.replace("\n", "\n  "))
        return True
    r = room()
    if r:
        try:
            res = r.post("rsd.alerts", text)
            if res.get("ok"):
                log("slack sent%s: %s" % (" (shared webhook)" if res.get("via") == "fallback" else "", text[:160].replace("\n", " | ")))
                return True
            log("SLACK: slackroom could not deliver (%s); trying the webhook directly" % str(res.get("error"))[:160])
        except Exception as e:  # noqa: BLE001
            log("SLACK: slackroom failed (%s); trying the webhook directly" % str(e)[:160])
    try:
        hook = subprocess.run(["/usr/bin/security", "find-generic-password", "-s", "csp-slack-webhook",
                               "-a", "csp-autopilot", "-w"], capture_output=True, text=True, timeout=15).stdout.strip()
        if not hook:
            log("SLACK NOT SENT (no csp-slack-webhook in Keychain): " + text[:200])
            return False
        req = urllib.request.Request(hook, data=json.dumps({"text": text}).encode(),
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=20) as r:
            ok = r.status == 200
        log(("slack sent: " if ok else "SLACK FAILED: ") + text[:160].replace("\n", " | "))
        return ok
    except Exception as e:  # noqa: BLE001
        log("SLACK FAILED (%s): %s" % (e, text[:160].replace("\n", " | ")))
        return False


PING = 'tell application "Messages" to get id of (1st account whose service type = iMessage)'


def messages_ready():
    """Wake Messages with a cheap read before sending. A Messages that is not running yet needs far longer
    than a normal send to answer its first Apple Event: the Mini rebooted at 23:26 on 2026-09-22, Messages
    was not reopened, and the 07:00 tick's send timed out at 45 s while Messages started up (it answered in
    0.2 s by 09:00). Give it 90 s, then one more try after a pause, then say so."""
    for timeout, pause in ((90, 0), (45, 20)):
        if pause:
            time.sleep(pause)
        try:
            r = subprocess.run(["/usr/bin/osascript", "-e", PING], capture_output=True, text=True, timeout=timeout)
            if r.returncode == 0:
                return True
        except subprocess.TimeoutExpired:
            pass
    return False


def imessage_alan(text, env):
    """One iMessage to Alan, and only to Alan. Returns (sent, reason)."""
    to = env.get("BOARD_ALAN_IMESSAGE", "")
    if not to:
        return False, "BOARD_ALAN_IMESSAGE is not set in ~/.rsd/board.env"
    if DRY:
        print("WOULD iMESSAGE ALAN:\n  " + text.replace("\n", "\n  "))
        return True, "dry"
    if not messages_ready():
        return False, "Messages did not answer a wake-up read (90 s, then 45 s); it may need: killall Messages; open -a Messages"
    esc = lambda s: s.replace("\\", "\\\\").replace('"', '\\"')  # noqa: E731
    script = ('tell application "Messages" to send "%s" to participant "%s" of '
              '(1st account whose service type = iMessage)' % (esc(text), esc(to)))
    try:
        r = subprocess.run(["/usr/bin/osascript", "-e", script], capture_output=True, text=True, timeout=45)
        if r.returncode == 0:
            log("imessage to Alan accepted by Messages")
            return True, "ok"
        return False, "osascript exit %s: %s" % (r.returncode, r.stderr.strip()[:200])
    except subprocess.TimeoutExpired:
        return False, "osascript timed out after 45s (Messages may need: killall Messages; open -a Messages)"
    except Exception as e:  # noqa: BLE001
        return False, str(e)[:200]


def fail(reason):
    log("FAILED: " + reason)
    slack("MAC MINI AUTOMATION FAILURE — rsd-show-shift-board tick: %s\nLog: %s" % (reason, LOG))
    return 1


def git_pull(repo=REPO):
    """The mini pulls before every run, but never over local edits."""
    if not os.path.isdir(os.path.join(repo, ".git")):
        return "not a git checkout, pull skipped"
    g = lambda *a: subprocess.run(["/usr/bin/git", "-C", repo] + list(a), capture_output=True, text=True, timeout=90)  # noqa: E731
    try:
        if g("remote").stdout.strip() == "":
            return "no remote yet, pull skipped"
        dirty = g("status", "--porcelain").stdout.strip().splitlines()
        if dirty:
            return "tree is dirty, pull skipped: " + ", ".join(d.strip() for d in dirty[:5]) + (" and %d more" % (len(dirty) - 5) if len(dirty) > 5 else "")
        r = g("pull", "--ff-only")
    except Exception as e:  # noqa: BLE001  (a hung pull times out here; it must not take the tick down with it)
        return "PULL FAILED: %s: %s" % (type(e).__name__, str(e)[:200])
    return "pulled: " + (r.stdout.strip().splitlines() or ["ok"])[-1] if r.returncode == 0 else "PULL FAILED: " + r.stderr.strip()[:200]


def stale_alert(pulled):
    """The mini holds no unique code, so a skipped or failed pull means stale code until someone looks.
    Loud, not fatal: the tick still decides and notifies on the code it has. Once a run, so once a day."""
    if not pulled.startswith(("tree is dirty", "PULL FAILED")):
        return
    slack("MAC MINI AUTOMATION FAILURE — rsd-show-shift-board tick could not update its code: %s\n"
          "%s keeps running the copy it has, which goes stale until this is fixed. Today's tick still ran.\n"
          "Look: cd %s && git status && git pull --ff-only\nLog: %s" % (pulled, REPO, REPO, LOG))


def roster_sync():
    """settings.roster follows the rep master list (2026-10-21). Loud, not fatal: the tick still decides its routines.
    ROSTER-PAUSED in the repo root stops this step alone (the roster stays as it is; the tick runs as before)."""
    if os.path.exists(os.path.join(REPO, "ROSTER-PAUSED")):
        log("ROSTER-PAUSED present: roster not synced")
        return
    src = os.path.join(MASTER, "data", "roster.json")
    if not os.path.isfile(src):
        log("ROSTER: no rep master list at %s" % src)
        slack("rsd-show-shift-board tick: the roster was not synced: no rep master list at %s. "
              "git clone https://github.com/allinalan/rsd-rep-master-list.git %s\nLog: %s" % (src, MASTER, LOG))
        return
    if not DRY:
        pulled = git_pull(MASTER)
        log("roster: master list %s" % pulled)
        if pulled.startswith(("tree is dirty", "PULL FAILED")):
            slack("rsd-show-shift-board tick: could not update the rep master list (%s); the roster is synced from the copy on the mini, "
                  "which goes stale until this is fixed.\nLook: cd %s && git status && git pull --ff-only\nLog: %s" % (pulled, MASTER, LOG))
    cmd = [NODE, os.path.join(REPO, "scripts", "board.mjs"), "roster", "sync", "--json", "--from", src] + ([] if DRY else ["--apply"])
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=120, cwd=REPO)
    except Exception as e:  # noqa: BLE001
        log("ROSTER FAILED: %s" % str(e)[:200])
        slack("rsd-show-shift-board tick: the roster sync could not run (%s). Log: %s" % (str(e)[:200], LOG))
        return
    try:
        res = json.loads(r.stdout)
    except Exception:  # noqa: BLE001
        res = None
    if r.returncode == 3 and res:
        log("ROSTER REFUSED: " + "; ".join(res.get("problems") or []))
        slack("rsd-show-shift-board tick: the roster sync changed nothing: %s\nLog: %s" % ("; ".join(res.get("problems") or [])[:400], LOG))
        return
    if r.returncode != 0 or not res:
        why = (r.stderr.strip() or r.stdout.strip())[:300]
        log("ROSTER FAILED (exit %s): %s" % (r.returncode, why))
        slack("rsd-show-shift-board tick: the roster sync FAILED (exit %s): %s\nLog: %s" % (r.returncode, why, LOG))
        return
    if not res.get("changed"):
        log("roster: matches the master list (%d names)" % len(res.get("roster") or []))
        return
    off = ", ".join("%s (%s)" % (x["name"], x["rep"]) for x in res.get("removed") or [])
    on = ", ".join("%s (%s)" % (x["name"], x["rep"]) for x in (res.get("added") or []) + (res.get("back") or []))
    text = "Show Shift Board roster, from the rep master list:%s%s" % (
        ("\nOff (left the team): " + off) if off else "", ("\nOn: " + on) if on else "")
    if DRY:
        print("WOULD UPDATE THE ROSTER:\n  " + text.replace("\n", "\n  "))
        return
    if not res.get("applied"):
        log("ROSTER FAILED: changed but not applied")
        slack("rsd-show-shift-board tick: the roster sync planned a change but did not write it. Log: %s" % LOG)
        return
    log("roster updated: " + text.replace("\n", " | "))
    rm = room()
    try:
        if rm and rm.live("rsd.board"):
            rm.post("rsd.board", text, mention=False, fallback=False)
    except Exception as e:  # noqa: BLE001  (an FYI that Slack refuses is a log line, never a failure)
        log("roster note not posted in #rsd-board (%s)" % str(e)[:160])


def status():
    env = read_env()
    loaded = LABEL in subprocess.run(["/bin/launchctl", "list"], capture_output=True, text=True).stdout
    print("repo:        " + REPO)
    print("host:        %s%s" % (socket.gethostname(), "" if socket.gethostname().startswith(MINI) else "   (NOT the mini: never arm here)"))
    print("kill switch: " + ("PAUSED file present, job does nothing" if os.path.exists(os.path.join(REPO, "PAUSED")) else "not paused"))
    print("launchd:     " + ("loaded (armed) as " + LABEL if loaded else "NOT loaded (disarmed)"))
    for k in ("BOARD_SUPABASE_URL", "BOARD_SERVICE_KEY", "BOARD_ALAN_IMESSAGE"):
        print("env %-20s %s" % (k + ":", "set" if env.get(k) else "MISSING in ~/.rsd/board.env"))
    try:
        mode = oct(os.stat(ENV_FILE).st_mode & 0o777)
        print("env file mode: %s%s" % (mode, "" if mode == "0o600" else "   (must be 0o600: chmod 600 ~/.rsd/board.env)"))
    except FileNotFoundError:
        print("env file:    ~/.rsd/board.env does not exist yet")
    r = room()
    try:
        w = r.resolve("rsd.board") if r else None
        print("due notices: " + ("#rsd-board, naming Alan (no iMessage)" if w and w.get("live")
                                 else "the alert channel and an iMessage to Alan (#rsd-board is not live: %s)"
                                 % (w.get("why") if w else "slackroom is not installed")))
    except Exception as e:  # noqa: BLE001
        print("due notices: the alert channel and an iMessage to Alan (slackroom could not say: %s)" % str(e)[:100])
    try:
        with open(LOG) as f:
            print("last log:    " + (f.read().strip().splitlines() or ["(empty)"])[-1])
    except FileNotFoundError:
        print("last log:    (no runs yet)")
    return 0


def main():
    """Nothing leaves here silently: an exception nobody planned for is a failure like any other."""
    if "--status" in sys.argv:  # outside the net on purpose: --status is not --dry, and it must never post
        return status()
    try:
        return run()
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()  # the whole trace, to stderr: logs/launchd.log under launchd
        at = [f for f in traceback.extract_tb(e.__traceback__) if os.path.basename(f.filename) == "tick.py"][-1]
        reason = "unexpected %s in %s(), tick.py line %d: %s" % (type(e).__name__, at.name, at.lineno, str(e)[:200])
        alert = "MAC MINI AUTOMATION FAILURE — rsd-show-shift-board tick: %s\nLog: %s\nTrace: %s" % (
            reason, LOG, os.path.join(os.path.dirname(LOG), "launchd.log"))
        for tell, what in ((log, "FAILED: " + reason), (slack, alert)):
            try:
                tell(what)
            except Exception:  # noqa: BLE001  (when the log is what broke, it must not cost the Slack post)
                traceback.print_exc()
        return 1


def auto_line(d):
    """One due "auto" routine for the log: the research runs in words, the rest by name."""
    name = d.get("routine", "?")
    if name in RESEARCH:
        n = d.get("daysBefore")
        return "%s (meeting %s, %s day%s before; the research drop starts it)" % (RESEARCH[name], d.get("meeting"), n, "" if n == 1 else "s")
    return name


def run():
    if os.path.exists(os.path.join(REPO, "PAUSED")):
        log("PAUSED file present: doing nothing")
        return 0
    if not DRY:
        pulled = git_pull()
        log("tick start (pid %d) — %s" % (os.getpid(), pulled))
        stale_alert(pulled)
    env = read_env()
    if not env.get("BOARD_SUPABASE_URL") or not env.get("BOARD_SERVICE_KEY"):
        return fail("~/.rsd/board.env is missing BOARD_SUPABASE_URL or BOARD_SERVICE_KEY")
    try:
        roster_sync()
    except Exception as e:  # noqa: BLE001  (the roster must never cost the due list)
        log("ROSTER FAILED: unexpected %s: %s" % (type(e).__name__, str(e)[:200]))
        slack("rsd-show-shift-board tick: the roster sync broke (%s: %s). The due list still runs. Log: %s" % (type(e).__name__, str(e)[:200], LOG))

    cmd = [NODE, os.path.join(REPO, "scripts", "board.mjs"), "tick", "--json"]
    if "--date" in sys.argv:
        cmd += ["--date", sys.argv[sys.argv.index("--date") + 1]]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=120, cwd=REPO)
    except Exception as e:  # noqa: BLE001
        return fail("could not run board tick: %s" % str(e)[:200])
    if r.returncode != 0:
        return fail("board tick exited %s: %s" % (r.returncode, r.stderr.strip()[:300]))
    try:
        tick = json.loads(r.stdout)
        due = tick["due"]
    except Exception:  # noqa: BLE001
        return fail("board tick printed something that is not the expected JSON: %s" % r.stdout.strip()[:200])

    auto = [d for d in due if d.get("auto")]
    due = [d for d in due if not d.get("auto")]
    if auto:
        log("due, runs itself: " + ", ".join(auto_line(d) for d in auto))
    if not due:
        if not auto:
            log("nothing due on %s" % tick.get("date"))
        return 0

    lines = []
    for d in due:
        name = d.get("routine", "?")
        when = " (meeting %s)" % d["meeting"] if d.get("meeting") else ""
        if name in LINE:
            lines.append(LINE[name] + when)
        else:
            lines.append('%s%s: open Claude on rsd-show-shift-board and say "%s"' % (name, when, SAY.get(name, "run the board " + name)))
    text = "Show Shift Board, %s. Due today, waiting on you:\n%s\n%s" % (tick.get("date"), "\n".join(lines), BOARD_URL)
    log("due: " + ", ".join(d.get("routine", "?") for d in due))

    if board_notice(text):
        return 0
    posted = slack(text)
    sent, why = imessage_alan(text, env)
    if not sent:
        log("IMESSAGE NOT SENT: " + why)
        slack("rsd-show-shift-board tick: the iMessage to Alan did not go out (%s). The due list above is the only notice." % why)
    if not posted and not sent:
        log("FAILED: neither Slack nor iMessage delivered the due list")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
