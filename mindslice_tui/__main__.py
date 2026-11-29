"""Browse a MindSlice workspace in the terminal; review staged changes and bake slices."""

from __future__ import annotations

import argparse
import os
import sys

from mindslice import MindSliceError

from . import i18n
from .app import MindSliceApp
from .store import Store


def main() -> None:
    parser = argparse.ArgumentParser(prog="mindslice-tui", description=__doc__)
    parser.add_argument("-w", "--workspace", default=os.environ.get("MINDSLICE_WORKSPACE"),
                        help="workspace root (default: $MINDSLICE_WORKSPACE or nearest dir with mounts.toml)")
    parser.add_argument("--lang", choices=i18n.LANGUAGES, default=i18n.LANGUAGES[0],
                        help="language of the interface at start (the L key switches it)")
    parser.add_argument("--web", action="store_true",
                        help="serve a read-only graph of the cards in the browser instead of the terminal UI")
    parser.add_argument("--port", type=int, default=8765, help="port of --web (default: 8765, 0 picks one)")
    parser.add_argument("--host", default="127.0.0.1",
                        help="address --web listens on (default: 127.0.0.1; 0.0.0.0 opens it to the local network)")
    parser.add_argument("--no-browser", action="store_true", help="with --web, do not open a browser")
    args = parser.parse_args()
    i18n.use(args.lang)
    try:
        store = Store(args.workspace)
        if args.web:
            store.load()  # fail here, not in the browser, on a broken workspace
        else:
            app = MindSliceApp(store)  # loads the workspace
    except MindSliceError as error:
        sys.exit(f"mindslice-tui: {error}")
    try:
        if args.web:
            from .web import serve
            serve(store, args.port, args.lang, open_browser=not args.no_browser, host=args.host)
        else:
            app.run()
    finally:
        store.close()


if __name__ == "__main__":
    main()
