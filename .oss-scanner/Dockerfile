# Build image for Anthropic's OSS Scanner (https://github.com/anthropics/oss-scanner).
#
# The scanner builds this with network access, then audits the finished image with none. Everything
# the build or the test suite needs has to be fetched here: submodules, packages, Electron, and the
# sources that libsession's build would otherwise download.

FROM debian:trixie@sha256:4c25275446ca371766b8b093c696782eabce06263fccacb8d5d813b3dc44b308

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8

# The compilers build the libsession addon. The rest is Electron's runtime and a virtual display, so
# that a reproducer can open a window.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl git xz-utils python3 \
        cmake make m4 pkg-config g++ \
        libgtk-3-0t64 libnss3 libasound2t64 libgbm1 libnotify4 libxss1 libxtst6 xvfb xauth \
    && rm -rf /var/lib/apt/lists/*

COPY . /src
WORKDIR /src

# The scanner clones without submodules. The localised strings and the bundled assets are both
# imported by the app, which does not compile without them.
RUN git submodule update --init --recursive --depth 1

# Node and pnpm at the versions the repository names. Both change often, so they are read from the
# checkout rather than repeated here.
RUN version="$(tr -d 'v[:space:]' <.nvmrc)" \
    && arch="$(dpkg --print-architecture | sed 's/amd64/x64/')" \
    && tarball="node-v${version}-linux-${arch}.tar.xz" \
    && cd /tmp \
    && curl --proto '=https' --tlsv1.2 -fsSLO "https://nodejs.org/dist/v${version}/${tarball}" \
    && curl --proto '=https' --tlsv1.2 -fsSL "https://nodejs.org/dist/v${version}/SHASUMS256.txt" \
        | grep " ${tarball}\$" | sha256sum -c - \
    && tar -xJf "${tarball}" -C /usr/local --strip-components=1 --no-same-owner \
    && rm "${tarball}" \
    && cd /src \
    && npm install --global "$(node -p 'require("./package.json").packageManager.split("+")[0]')"

# This also compiles libsession: the libsession_util_nodejs package carries its C++ source, and its
# install script builds the addon from it. The addon is Desktop's only use of libsession, so this is
# the exact libsession code that the app runs.
RUN pnpm install --frozen-lockfile

RUN pnpm build && pnpm test-copy

# pnpm would otherwise retry the registry before failing during the audit, and Chromium refuses to
# start as root with its sandbox on.
ENV npm_config_offline=true \
    ELECTRON_DISABLE_SANDBOX=1

# A smoke test, not a gate: a failing test should reach the maintainers as a report, not as a build
# failure that stops the scan.
RUN timeout 900 pnpm test-mocha || echo "WARNING: the unit tests reported failures"
