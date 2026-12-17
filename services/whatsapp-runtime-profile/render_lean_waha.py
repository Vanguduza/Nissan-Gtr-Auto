#!/usr/bin/env python3
"""Render a production-dependency-only comparison recipe from pinned WAHA source."""
import argparse
from pathlib import Path


def lean_recipe(upstream: str) -> str:
    release = "FROM node:${NODE_IMAGE_TAG} AS release"
    original = "COPY --from=build /git/node_modules ./node_modules"
    if upstream.count(release) != 1 or upstream.count(original) != 1:
        raise ValueError("The pinned WAHA recipe structure changed")
    stage = """FROM build AS production-dependencies
RUN sha256sum yarn.lock > /tmp/waha-yarn-lock.sha256 && \\
    yarn workspaces focus --all --production && \\
    sha256sum --check /tmp/waha-yarn-lock.sha256

"""
    return upstream.replace(release, stage + release).replace(
        original, "COPY --from=production-dependencies /git/node_modules ./node_modules",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    args = parser.parse_args()
    try:
        print(lean_recipe(args.upstream.read_text()), end="")
    except ValueError as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
