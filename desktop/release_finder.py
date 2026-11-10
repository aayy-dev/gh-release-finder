"""Release Finder for GitHub, desktop edition.

Requires Python 3.10+ with Tk, customtkinter, and the GitHub CLI (`gh`) signed in.
"""

import json
import os
import queue
import subprocess
import tempfile
import threading
import time
import webbrowser
from datetime import datetime
from pathlib import Path
from tkinter import font as tkfont, ttk

import customtkinter as ctk

from release_filters import apply_filter, parse_query, parse_repo

ctk.set_appearance_mode("System")
ctk.set_default_color_theme("blue")

SETTINGS_PATH = Path.home() / ".config" / "gh-release-finder.json"
MAX_RECENT = 10
MAX_RENDERED = 5000
# Stop a scan if gh produces no output for this long.
INACTIVITY_TIMEOUT_S = 60
# While loading, redraw the results at most this often.
PROGRESS_RENDER_MS = 400

# One compact JSON object per release, already in the shape release_filters expects.
RELEASE_JQ = (
    ".[] | {id, name: (.name // .tag_name), tag: .tag_name, url: .html_url, prerelease, draft,"
    " published: (.published_at // .created_at),"
    " assets: [.assets[] | {name, size, downloads: .download_count, url: .browser_download_url}]} | tojson"
)


def gh_env():
    """Keeps gh's output plain and non-interactive regardless of the user's environment."""
    env = {k: v for k, v in os.environ.items() if k not in ("GH_FORCE_TTY", "CLICOLOR_FORCE", "GH_PAGER", "PAGER")}
    return {**env, "NO_COLOR": "1", "GH_PROMPT_DISABLED": "1"}


SYNTAX_HELP = (
    "ipa  \"two words\"   filename contains (all terms)      .ipa,.apk   any of these\n"
    "-debug   exclude      /^app-v\\d+/i   regex      ext:ipa,apk   -ext:zip\n"
    "tag:v2.*   -tag:*beta*      size:>50MB   size:<1GB   size:10MB..1GB   (inclusive; plain numbers are MB)\n"
    "after:2025-01-01   before:2025-07   (UTC)      prerelease:exclude   draft:only\n"
    "latest:3   (newest 3 releases with a match)      "
    "sort:newest|oldest|largest|smallest|downloads|name"
)


class GitHubError(Exception):
    pass


class Stopped(Exception):
    pass


def describe_gh_error(stderr):
    """Turns gh's stderr into an actionable message."""
    text = stderr.strip()
    if "HTTP 404" in text:
        return "Repository not found, or your gh account cannot access it."
    if "rate limit" in text.lower():
        return "GitHub rate limit reached. Try again later."
    if "HTTP 401" in text or "gh auth login" in text:
        return "gh is not signed in. Run `gh auth login` in a terminal."
    return f"GitHub error: {text or 'gh api failed.'}"


class ReleaseFetch:
    """Streams a repository's releases from `gh api --paginate`, which requests
    pages one at a time as GitHub's API guidelines ask."""

    def __init__(self, repo):
        self.repo = repo
        self.proc = None
        self.stopped = False
        self.timed_out = False
        self.last_output = time.monotonic()

    def stop(self):
        self.stopped = True
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()

    def _watchdog(self):
        while self.proc.poll() is None:
            if time.monotonic() - self.last_output > INACTIVITY_TIMEOUT_S:
                self.timed_out = True
                self.proc.kill()
                return
            time.sleep(1)

    def run(self, on_progress):
        """Returns the list of releases; calls on_progress(releases) as they arrive."""
        cmd = ["gh", "api", "--paginate", f"repos/{self.repo}/releases?per_page=100", "--jq", RELEASE_JQ]
        releases = {}
        with tempfile.TemporaryFile() as stderr:
            try:
                self.proc = subprocess.Popen(
                    cmd, stdout=subprocess.PIPE, stderr=stderr, stdin=subprocess.DEVNULL,
                    text=True, encoding="utf-8", env=gh_env())
            except FileNotFoundError:
                raise GitHubError("GitHub CLI (gh) is not installed. Get it from https://cli.github.com.") from None
            if self.stopped:
                self.proc.terminate()
            threading.Thread(target=self._watchdog, daemon=True).start()

            for line in self.proc.stdout:
                self.last_output = time.monotonic()
                try:
                    release = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(release, dict) or "id" not in release:
                    continue  # e.g. GitHub's error body, which gh prints before failing
                # A release published mid-scan can shift page boundaries.
                releases[release["id"]] = release
                if len(releases) % 100 == 0:
                    on_progress(list(releases.values()))
            self.proc.wait()

            if self.stopped:
                raise Stopped(list(releases.values()))
            if self.timed_out:
                raise GitHubError(f"GitHub did not respond for {INACTIVITY_TIMEOUT_S} seconds.")
            if self.proc.returncode != 0:
                stderr.seek(0)
                raise GitHubError(describe_gh_error(stderr.read().decode("utf-8", "replace")))
        return list(releases.values())


def format_size(n):
    units = ["B", "KB", "MB", "GB", "TB"]
    value, i = float(n), 0
    while value >= 1024 and i < len(units) - 1:
        value /= 1024
        i += 1
    if i == 0:
        return f"{n} B"
    text = f"{value:.0f}" if value >= 100 else f"{value:.1f}"
    # 1,048,575 bytes would otherwise round up to "1024 KB".
    if float(text) >= 1024 and i < len(units) - 1:
        value /= 1024
        i += 1
        text = f"{value:.1f}"
    return f"{text} {units[i]}"


def format_date(iso):
    """UTC, matching the after:/before: filters."""
    if not iso:
        return ""
    d = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    return f"{d:%b} {d.day}, {d.year}"


def safe_url(url):
    """Links come from GitHub's API; only ever open github.com HTTPS links."""
    return url if isinstance(url, str) and url.startswith("https://github.com/") else None


def load_settings():
    settings = {"recent": [], "last_repo": "", "last_query": "", "view": "List"}
    try:
        saved = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return settings
    if not isinstance(saved, dict):
        return settings
    if isinstance(saved.get("recent"), list):
        settings["recent"] = [r for r in saved["recent"] if isinstance(r, str)][:MAX_RECENT]
    for key in ("last_repo", "last_query"):
        if isinstance(saved.get(key), str):
            settings[key] = saved[key]
    if saved.get("view") in ("List", "By release"):
        settings["view"] = saved["view"]
    return settings


def save_settings(settings):
    """Writes atomically, readable only by the current user."""
    try:
        SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=SETTINGS_PATH.parent, prefix=".gh-release-finder-")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(settings, f, indent=2)
        os.chmod(tmp, 0o600)
        os.replace(tmp, SETTINGS_PATH)
    except OSError:
        pass


def themed(color, dark):
    """customtkinter theme colours are either a single value or [light, dark]."""
    return color[1 if dark else 0] if isinstance(color, (list, tuple)) else color


class ReleaseFinderApp(ctk.CTk):

    def __init__(self):
        super().__init__()

        self.title("Release Finder for GitHub")
        self.geometry("980x780")
        self.minsize(720, 560)
        self.grid_columnconfigure(0, weight=1)
        self.grid_rowconfigure(7, weight=1)

        self.settings = load_settings()
        self.cache = {}           # repo key -> releases, for this session
        self.repo = None          # repo whose releases are shown
        self.releases = []
        self.loading = False
        self.message = None       # (text, colour) describing how the last load ended
        self.fetch = None
        self.generation = 0       # ignores results from superseded fetches
        self.filter_job = None
        self.progress_job = None
        self.rows = {}            # treeview item id -> (release, asset or None)
        # Worker threads must not touch Tk; they queue callbacks for the main thread.
        self.ui_queue = queue.Queue()

        # 1. Repository input (with recent repos) and actions
        ctk.CTkLabel(self, text="Repository (owner/repo or GitHub URL):", anchor="w").grid(
            row=0, column=0, padx=20, pady=(20, 0), sticky="ew")

        repo_row = ctk.CTkFrame(self, fg_color="transparent")
        repo_row.grid(row=1, column=0, padx=20, pady=5, sticky="ew")
        repo_row.grid_columnconfigure(0, weight=1)
        self.repo_entry = ctk.CTkComboBox(repo_row, values=self.settings["recent"])
        self.repo_entry.set(self.settings["last_repo"])
        self.repo_entry.grid(row=0, column=0, sticky="ew")
        self.repo_entry.bind("<Return>", lambda _e: self.start_search())
        self.search_button = ctk.CTkButton(repo_row, text="Scan All Releases", width=140, command=self.start_search)
        self.search_button.grid(row=0, column=1, padx=(8, 0))
        self.refresh_button = ctk.CTkButton(
            repo_row, text="Refresh", width=80, fg_color="gray40", hover_color="gray30",
            command=lambda: self.start_search(force=True))
        self.refresh_button.grid(row=0, column=2, padx=(8, 0))
        self.stop_button = ctk.CTkButton(
            repo_row, text="Stop", width=80, fg_color="gray40", hover_color="gray30", command=self.stop_search)

        # 2. Filter query (applies live to the loaded releases)
        filter_label_row = ctk.CTkFrame(self, fg_color="transparent")
        filter_label_row.grid(row=2, column=0, padx=20, pady=(10, 0), sticky="ew")
        filter_label_row.grid_columnconfigure(0, weight=1)
        ctk.CTkLabel(filter_label_row, text="Filter (updates as you type):", anchor="w").grid(
            row=0, column=0, sticky="w")
        ctk.CTkButton(
            filter_label_row, text="Syntax help", width=90, height=24, fg_color="transparent",
            border_width=1, command=self.toggle_help,
        ).grid(row=0, column=1, sticky="e")

        self.query_entry = ctk.CTkEntry(
            self, placeholder_text="e.g., .ipa -debug size:>50MB", font=ctk.CTkFont(family="Menlo", size=13))
        if self.settings["last_query"]:
            self.query_entry.insert(0, self.settings["last_query"])
        self.query_entry.grid(row=3, column=0, padx=20, pady=5, sticky="ew")
        self.query_entry.bind("<Return>", lambda _e: self.start_search())
        for event in ("<KeyRelease>", "<<Paste>>", "<<Cut>>"):
            self.query_entry.bind(event, lambda _e: self.schedule_filter(), add="+")

        self.help_label = ctk.CTkLabel(
            self, text=SYNTAX_HELP, justify="left", anchor="w", text_color="gray60",
            font=ctk.CTkFont(family="Menlo", size=11))
        self.query_error_label = ctk.CTkLabel(self, text="", text_color="orange", anchor="w", justify="left")
        self.query_error_label.grid(row=5, column=0, padx=20, sticky="ew")

        # 3. Status, view switch and actions on the selected row
        status_row = ctk.CTkFrame(self, fg_color="transparent")
        status_row.grid(row=6, column=0, padx=20, pady=(5, 0), sticky="ew")
        status_row.grid_columnconfigure(0, weight=1)
        self.status_label = ctk.CTkLabel(status_row, text="", text_color="gray", anchor="w", justify="left",
                                         wraplength=520)
        self.status_label.grid(row=0, column=0, sticky="ew")
        self.notes_button = ctk.CTkButton(status_row, text="Release Notes", width=110, fg_color="gray40",
                                          hover_color="gray30", command=self.open_notes, state="disabled")
        self.notes_button.grid(row=0, column=1, padx=(8, 0))
        self.download_button = ctk.CTkButton(status_row, text="Download", width=100, command=self.open_download,
                                             state="disabled")
        self.download_button.grid(row=0, column=2, padx=(8, 0))
        self.view_switch = ctk.CTkSegmentedButton(
            status_row, values=["List", "By release"], command=self.on_view_changed)
        self.view_switch.set(self.settings["view"])
        self.view_switch.grid(row=0, column=3, padx=(8, 0))

        # 4. Results table
        results = ctk.CTkFrame(self)
        results.grid(row=7, column=0, padx=20, pady=(10, 20), sticky="nsew")
        results.grid_columnconfigure(0, weight=1)
        results.grid_rowconfigure(0, weight=1)
        self.style_tree()
        columns = ("size", "published", "downloads")
        self.tree = ttk.Treeview(results, columns=columns, selectmode="browse", style="Results.Treeview")
        self.tree.heading("#0", text="Release / File", anchor="w")
        self.tree.heading("size", text="Size", anchor="e")
        self.tree.heading("published", text="Published", anchor="w")
        self.tree.heading("downloads", text="Downloads", anchor="e")
        self.tree.column("#0", width=480, stretch=True)
        self.tree.column("size", width=90, anchor="e", stretch=False)
        self.tree.column("published", width=120, anchor="w", stretch=False)
        self.tree.column("downloads", width=100, anchor="e", stretch=False)
        scrollbar = ctk.CTkScrollbar(results, command=self.tree.yview)
        self.tree.configure(yscrollcommand=scrollbar.set)
        self.tree.grid(row=0, column=0, sticky="nsew", padx=(8, 0), pady=8)
        scrollbar.grid(row=0, column=1, sticky="ns", padx=(0, 4), pady=8)
        self.tree.bind("<<TreeviewSelect>>", lambda _e: self.update_actions())
        self.tree.bind("<Double-1>", lambda _e: self.open_selected())
        self.tree.bind("<Return>", lambda _e: self.open_selected())

        self.protocol("WM_DELETE_WINDOW", self.on_close)
        self.render()
        self.drain_ui_queue()

    def style_tree(self):
        dark = ctk.get_appearance_mode() == "Dark"
        theme = ctk.ThemeManager.theme
        bg = themed(theme["CTkFrame"]["fg_color"], dark)
        fg = themed(theme["CTkLabel"]["text_color"], dark)
        accent = themed(theme["CTkButton"]["fg_color"], dark)
        heading = themed(theme["CTkFrame"].get("top_fg_color", theme["CTkFrame"]["fg_color"]), dark)
        self.heading_font = tkfont.nametofont("TkDefaultFont").copy()
        self.heading_font.configure(weight="bold")
        style = ttk.Style(self)
        style.theme_use("clam")
        style.configure("Results.Treeview", background=bg, fieldbackground=bg, foreground=fg, rowheight=26,
                        borderwidth=0)
        style.map("Results.Treeview", background=[("selected", accent)], foreground=[("selected", "white")])
        style.configure("Results.Treeview.Heading", background=heading, foreground=fg, relief="flat",
                        font=self.heading_font)
        style.map("Results.Treeview.Heading", background=[("active", heading)])

    # ---------- callbacks from worker threads ----------

    def drain_ui_queue(self):
        try:
            while True:
                try:
                    callback = self.ui_queue.get_nowait()
                except queue.Empty:
                    break
                try:
                    callback()
                except Exception as e:  # noqa: BLE001 - one failing callback must not stop the queue
                    self.report_callback_exception(type(e), e, e.__traceback__)
        finally:
            self.after(50, self.drain_ui_queue)

    # ---------- actions ----------

    def toggle_help(self):
        if self.help_label.winfo_ismapped():
            self.help_label.grid_forget()
        else:
            self.help_label.grid(row=4, column=0, padx=20, pady=(0, 5), sticky="ew")

    def on_view_changed(self, value):
        self.settings["view"] = value
        self.render()

    def on_close(self):
        try:
            if self.fetch:
                self.fetch.stop()
            self.settings["last_query"] = self.query_entry.get()
            save_settings(self.settings)
        finally:
            self.destroy()

    def schedule_filter(self, delay=150):
        if self.filter_job:
            self.after_cancel(self.filter_job)
        self.filter_job = self.after(delay, self.render)

    def remember_repo(self, repo):
        recent = [repo] + [r for r in self.settings["recent"] if r.lower() != repo.lower()]
        self.settings["recent"] = recent[:MAX_RECENT]
        self.settings["last_repo"] = repo
        self.repo_entry.configure(values=self.settings["recent"])
        save_settings(self.settings)

    def start_search(self, force=False):
        """Loads releases for the repo (from the session cache unless forced)."""
        repo = parse_repo(self.repo_entry.get())
        if not repo:
            self.status_label.configure(text="Enter a repository as owner/repo, or paste a GitHub URL.",
                                        text_color="red")
            return
        self.repo_entry.set(repo)
        same_repo = self.repo is not None and self.repo.lower() == repo.lower()
        if not force and same_repo and (self.loading or self.releases):
            self.render()
            return

        self.generation += 1
        if self.fetch:
            self.fetch.stop()
            self.fetch = None
        if not force and repo.lower() in self.cache:
            self.repo, self.releases = repo, self.cache[repo.lower()]
            self.loading, self.message = False, None
            self.remember_repo(repo)
            self.set_busy(False)
            self.render()
            return

        generation = self.generation
        previous = (self.repo, self.releases) if same_repo and self.releases else None
        self.repo, self.releases = repo, []
        self.loading, self.message = True, None
        self.fetch = ReleaseFetch(repo)
        self.set_busy(True)
        self.render()
        threading.Thread(target=self.fetch_worker, args=(self.fetch, generation, previous), daemon=True).start()

    def stop_search(self):
        if self.fetch:
            self.fetch.stop()

    def fetch_worker(self, fetch, generation, previous):
        def on_progress(releases):
            self.ui_queue.put(lambda: self.on_progress(generation, releases))

        releases, error, partial = None, None, []
        try:
            releases = fetch.run(on_progress)
        except Stopped as e:
            partial = e.args[0]
            error = "stopped"
        except GitHubError as e:
            error = str(e)
        except Exception as e:  # noqa: BLE001 - surface anything unexpected in the UI
            error = f"Unexpected error: {e}"
        self.ui_queue.put(lambda: self.on_fetched(generation, fetch.repo, releases, error, partial, previous))

    def on_progress(self, generation, releases):
        if generation != self.generation:
            return
        self.releases = releases
        if not self.progress_job:
            self.progress_job = self.after(PROGRESS_RENDER_MS, self.render_progress)

    def render_progress(self):
        self.progress_job = None
        self.render()

    def on_fetched(self, generation, repo, releases, error, partial, previous):
        if generation != self.generation:
            return
        if self.progress_job:
            self.after_cancel(self.progress_job)
            self.progress_job = None
        self.loading = False
        self.fetch = None
        if releases is not None:
            self.releases = releases
            self.cache[repo.lower()] = releases
            self.remember_repo(repo)
        elif previous:
            # A failed or stopped refresh falls back to what was on screen.
            self.repo, self.releases = previous
            what = "Refresh stopped." if error == "stopped" else f"Refresh failed: {error}"
            self.message = (f"{what} Showing the previously loaded results.", "orange" if error == "stopped" else "red")
        elif error == "stopped":
            self.releases = partial
            self.message = (f"Stopped after loading {len(partial)} releases.", "orange")
        else:
            loaded = f" Showing the {len(self.releases)} releases loaded before the error." if self.releases else ""
            self.message = (error + loaded, "red")
        self.set_busy(False)
        self.render()

    def selected(self):
        selection = self.tree.selection()
        return self.rows.get(selection[0]) if selection else None

    def update_actions(self):
        row = self.selected()
        self.notes_button.configure(state="normal" if row and safe_url(row[0]["url"]) else "disabled")
        self.download_button.configure(state="normal" if row and row[1] and safe_url(row[1]["url"]) else "disabled")

    def open_notes(self):
        row = self.selected()
        if row and (url := safe_url(row[0]["url"])):
            webbrowser.open(url)

    def open_download(self):
        row = self.selected()
        if row and row[1] and (url := safe_url(row[1]["url"])):
            webbrowser.open(url)

    def open_selected(self):
        row = self.selected()
        if row and row[1]:
            self.open_download()
        elif row:
            self.open_notes()

    # ---------- rendering ----------

    def set_busy(self, busy):
        if busy:
            self.refresh_button.grid_remove()
            self.stop_button.grid(row=0, column=2, padx=(8, 0))
        else:
            self.stop_button.grid_remove()
            self.refresh_button.grid(row=0, column=2, padx=(8, 0))

    def render(self):
        self.filter_job = None
        f, errors = parse_query(self.query_entry.get())
        self.query_error_label.configure(text=" ".join(errors))
        matches = apply_filter(self.releases, f)
        self.render_status(matches)
        self.render_rows(matches)

    def render_status(self, matches):
        count = len(self.releases)
        if self.loading:
            text, colour = f"Querying GitHub… {count} releases loaded · {len(matches)} match(es) so far", "cyan"
        elif self.message:
            text, colour = self.message
        elif not self.repo:
            text, colour = "", "gray"
        elif not count:
            text, colour = "This repository has no releases.", "orange"
        elif not matches:
            text, colour = f"No matching assets in {count} releases.", "orange"
        else:
            releases = len({r["id"] for r, _ in matches})
            text, colour = f"Found {len(matches)} matching asset(s) in {releases} release(s) · {count} scanned.", "green"
        self.status_label.configure(text=text, text_color=colour)

    @staticmethod
    def release_label(release):
        parts = [release["name"]]
        if release["tag"] != release["name"]:
            parts.append(f"({release['tag']})")
        if release["prerelease"]:
            parts.append("· Pre-release")
        if release["draft"]:
            parts.append("· Draft")
        return " ".join(parts)

    def render_rows(self, matches):
        self.tree.delete(*self.tree.get_children())
        self.rows.clear()
        shown = matches[:MAX_RENDERED]
        if self.settings["view"] == "By release":
            parents = {}
            for release, asset in shown:
                if release["id"] not in parents:
                    parent = self.tree.insert("", "end", text=self.release_label(release), open=True,
                                              values=("", format_date(release["published"]), ""))
                    parents[release["id"]] = parent
                    self.rows[parent] = (release, None)
                item = self.tree.insert(parents[release["id"]], "end", text=asset["name"],
                                        values=(format_size(asset["size"]), "", f"{asset['downloads']:,}"))
                self.rows[item] = (release, asset)
        else:
            for release, asset in shown:
                item = self.tree.insert("", "end", text=f"{asset['name']}  —  {self.release_label(release)}",
                                        values=(format_size(asset["size"]), format_date(release["published"]),
                                                f"{asset['downloads']:,}"))
                self.rows[item] = (release, asset)
        if len(matches) > MAX_RENDERED:
            self.tree.insert("", "end", text=f"Showing the first {MAX_RENDERED} of {len(matches)} matches. "
                                             "Narrow the filter to see the rest.")
        self.update_actions()


if __name__ == "__main__":
    app = ReleaseFinderApp()
    app.mainloop()
