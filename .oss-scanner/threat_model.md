# Session Desktop threat model

## What this project does

Session is an end-to-end encrypted messenger with no phone number or email sign-up. Messages travel
over onion requests and wait in a swarm of service nodes until the recipient's devices collect them.
This is the desktop app for Windows, macOS and Linux, written in TypeScript on Electron. Its
cryptography, config sync and protocol decoding come from libsession, a C++ library reached through
the `libsession_util_nodejs` native addon; the app makes its own network requests.

Session's promise to users is that message content, contact lists and account data are readable
only by the user's own devices and the intended recipients, and that the network learns as little
metadata as possible. A bug matters in proportion to how much of that promise it breaks.

## Where untrusted input enters

Treat every byte that arrives from outside the app as attacker-controlled. In particular:

- **Messages from other users**, one-to-one, closed-group and community: `ts/receiver/` and
  `ts/session/apis/snode_api/swarmPolling.ts`.
- **Config messages** from the user's other devices and from other members of a closed group:
  `ts/receiver/configMessage.ts`, `ts/receiver/libsession/` and `ts/receiver/groupv2/`.
- **Service-node, seed-node, file server, community server and Pro backend responses**:
  `ts/session/apis/` and `ts/session/onions/`.
- **Attachments and media**: download and decryption (`ts/session/utils/AttachmentsDownload.ts`,
  `ts/receiver/attachments.ts`), image processing with sharp
  (`ts/webworker/workers/node/image_processor/`), and what Chromium then displays or plays,
  including avatars.
- **Link previews and GIF search**: HTML, metadata and images from a website
  (`ts/util/linkPreviewFetch.ts`), and Giphy's answers.
- **Text a user is given by someone else**: message bodies, display names, quotes and file names as
  rendered by the React components, links opened in the browser, community URLs and Session IDs.
- **Update metadata and downloads**: `ts/updater/`.
- **Calls**: signalling messages (`ts/receiver/callMessage.ts`) and the peer connection
  (`ts/session/utils/calling/`).

## Adversaries

In scope:

- **Any other Session user**, including strangers who send a message request, members of a group or
  community the victim is in, and call partners.
- **A malicious service node**, including one in the victim's swarm or on an onion path. It can
  drop, delay, replay, reorder and re-date stored messages, and return arbitrary responses, but it
  cannot sign as a user.
- **A malicious community, file or Pro server**, or anything able to answer in its place, and **a
  malicious website** that a link preview is made for.
- **A passive network observer.**

Out of scope:

- A fully compromised machine: another process running as the same user, or an attacker using the
  unlocked computer. Such a process can read the app's files and memory. (Secrets the app leaves where
  they do not belong, such as logs or temporary files, are in scope.)
- Development builds, the debug menu, and settings that need environment variables or edited
  configuration files.

Accepted by design, so not findings on their own:

- Anything the holder of an account's recovery password can do. One-to-one messages are encrypted to
  the account's long-term key, without forward secrecy, so the recovery password decrypts past and
  future messages.
- A community server, and everyone in the community, reading what is posted there. Community messages
  are not end-to-end encrypted. Direct messages sent through a community server are.
- Requests that skip onion routing once the user has turned the feature on, which the app warns about:
  link previews contact the linked site, GIF search contacts Giphy, and voice and video calls show
  the user's IP address to the call partner and to a Session Foundation server. The same request
  happening while the feature is off, or before the user accepts a call, is a finding.
- Denial of service that the protocol cannot prevent: a swarm withholding all messages, a server
  refusing to answer, flooding with valid traffic.

## Components that matter most / least

Most:
- Anything that turns received data into markup, a URL, a file path or a process argument. The
  renderer runs with Node integration, so script that runs in it can run code on the machine: treat
  script injection in the main window as code execution.
- The boundary between renderer and main process: IPC handlers, navigation and window opening
  (`ts/mains/main_node.ts`) and the file protocol handler (`ts/node/protocol_filter.ts`).
- Receiving: sender and permission checks, and what each message type is allowed to change.
- Attachment handling: names, types, saving to disk and opening.
- Storage of keys and the database password (`ts/node/database_key.ts`, `ts/node/sql.ts`).

Least:
- Tests (`ts/test/`), build scripts and CI configuration.
- Generated strings (`ts/localization/generated/`).
- Electron, Chromium and other third-party packages: report a bug there to its own project. It is in
  scope here only when the defect is in how the app uses the package.
- libsession's own code, bundled in `node_modules/libsession_util_nodejs`. It is enrolled separately
  as `libsession-1x`. The addon's C++ wrapper around it is in scope here; report a defect in
  libsession itself only when reaching it depends on the app or on the wrapper.

## How to exercise it

- The app is built in `/src`: `pnpm build` rebuilds it, and `app/` holds the compiled output.
- `pnpm test` runs the Mocha suite (about 1,400 cases, a few seconds); `pnpm test-mocha --grep 'name'`
  runs part of it. The tests stub the network.
- The native addon is compiled from source. After changing it, run
  `cmake --build node_modules/libsession_util_nodejs/build -j2`.
- `xvfb-run -a pnpm start-prod` starts the app without a display. With no network it reaches the
  registration screen, which is enough to test the main process and the renderer locally.
- `ARCHITECTURE.md` describes the process model, message pipeline and storage.

## How we rate severity

<!-- PROPOSAL: the scale agreed for libsession, extended with app-level cases. Not yet approved. -->

Rate by what an in-scope adversary achieves, not by bug class alone.

- **Critical**
  - Code execution, or a memory-corruption bug with a credible path to it, reachable remotely
    without user interaction (a received message, config, image, swarm or server response).
  - Disclosure of message plaintext, or of private key material (recovery password, account keys,
    group keys), to a party not entitled to it.
  - Forging a message or config that the victim accepts as authentic from someone else; joining a
    closed group without being admitted.
- **High**
  - Code execution that needs one ordinary action from the user, such as opening a conversation, an
    attachment or a link.
  - Memory-safety bugs (out-of-bounds read or write, use-after-free, double free, uninitialised
    read) reachable from untrusted input, without a demonstrated exploit.
  - Changing closed-group membership or keys without the rights the design requires.
  - Persistent denial of service: input that crashes or wedges the app on every start, or permanently
    breaks a conversation or group.
- **Medium**
  - Transient remote denial of service: a crash, hang or excessive memory or CPU use that a restart
    clears.
  - Metadata disclosure beyond the accepted cases above: who a user talks to, group membership, or an
    IP address leak around onion routing, such as a message that makes the app contact a server of
    the sender's choosing.
  - State a malicious service node can corrupt by replaying or re-dating messages, when the app
    recovers on its own.
  - Misleading the user about who sent something or where a link leads, when the user could still
    notice.
- **Low**
  - Bugs that need an unlocked device in the attacker's hands; leaks of non-secret data to logs;
    hardening gaps with no demonstrated impact.
