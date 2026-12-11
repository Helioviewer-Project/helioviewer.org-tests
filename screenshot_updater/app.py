"""Screenshot updater web app.

Serves the failed-test viewer (index.html, failed_tests.json, data/*) and
provides the /copy_image endpoint that copies an "actual" screenshot over the
corresponding snapshot in ../tests and stages it with git.

Replaces the previous `python3 -m http.server --cgi` + cgi-bin/copy_image.sh setup.
"""

import argparse
import subprocess
from pathlib import Path

from flask import Flask, abort, request, send_from_directory

APP_DIR = Path(__file__).resolve().parent
DATA_DIR = APP_DIR / "data"
TESTS_DIR = (APP_DIR / ".." / "tests").resolve()

app = Flask(__name__)


@app.route("/")
def index():
    return send_from_directory(APP_DIR, "index.html")


@app.route("/failed_tests.json")
def failed_tests():
    return send_from_directory(APP_DIR, "failed_tests.json")


@app.route("/data/<path:filename>")
def data(filename):
    # send_from_directory rejects paths that escape DATA_DIR
    return send_from_directory(DATA_DIR, filename)


def text_error(message, status=400):
    return message + "\n", status, {"Content-Type": "text/plain"}


@app.route("/copy_image")
def copy_image():
    test = request.args.get("test", "")
    actual = request.args.get("actual", "")
    project_name = request.args.get("projectName", "")
    attachment_name = request.args.get("attachmentName", "")

    if not all([test, actual, project_name, attachment_name]):
        return text_error("Error: Missing parameters")

    # The actual image must be a file directly inside data/
    actual_path = Path(actual)
    if actual_path.parent != Path("data") or actual_path.name in ("", ".", ".."):
        return text_error("Error: Invalid actual file path")
    source = DATA_DIR / actual_path.name
    if not source.is_file():
        return text_error(f"Error: File not found: {actual}", 404)

    # e.g. "opacity-1-actual.png" -> "opacity-1-chromium-linux.png"
    snapshot_name = attachment_name.replace("actual", f"{project_name}-linux").replace(" ", "-")

    dest = (TESTS_DIR / f"{test}-snapshots" / snapshot_name).resolve()
    if not dest.is_relative_to(TESTS_DIR) or "/" in snapshot_name or "\\" in snapshot_name:
        return text_error("Error: Invalid input parameters")

    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(source.read_bytes())

    result = subprocess.run(
        ["git", "add", "-f", str(dest)],
        cwd=TESTS_DIR,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        return text_error(f"Copied to {dest} but git add failed:\n{result.stderr}", 500)

    return f"Copied {actual} -> {dest}\n", 200, {"Content-Type": "text/plain"}


@app.errorhandler(404)
def not_found(e):
    return text_error("Not found", 404)


def main():
    parser = argparse.ArgumentParser(description="Screenshot updater server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=9876)
    args = parser.parse_args()
    app.run(host=args.host, port=args.port)


if __name__ == "__main__":
    main()
